import fs from 'node:fs';
import { builtInThemeNames, defaultTheme, ensureBundledFile, settings, uiFontFile } from './settings.mjs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import opentype from '../vendor/opentype.cjs';
import { svgToPng } from '../vendor/rasterize.mjs';
import { coverSvg, panelDescriptors, validateCover } from './layout.mjs';
import { diagnosticPreviewSvg } from './preview.mjs';

const note = msg => console.error(msg);
function parseFont(fontFile) {
  const bytes = fs.readFileSync(fontFile);
  return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { lowMemory: true });
}
async function loadFont(style) {
  // Bundled (GitHub install): resolves to the shipped file, no I/O beyond the read.
  // SkillHub package: downloads the one font this theme needs, on first use only.
  const fontFile = await ensureBundledFile(style.fontFile, note);
  try {
    const font = parseFont(fontFile);
    if (font.tables.fvar) throw new Error('请选择指定字重的静态 TTF/OTF，不支持可变字体');
    const actual = font.tables.os2?.usWeightClass;
    if (actual !== style.fontWeight) throw new Error(`fontWeight 配置为 ${style.fontWeight}，文件字重为 ${actual ?? '未知'}`);
    return { font, fontFile };
  } catch (err) { throw new Error(`不能使用字体 ${fontFile}: ${err.message}`); }
}

async function loadUiFont() {
  return parseFont(await ensureBundledFile(uiFontFile, note));
}

async function renderFinal({ font, mode, layouts, root, style, leadLines, secondaryLines }) {
  const images = [];
  for (const layout of layouts) {
    const input = layout === 'sheet' ? { lead: leadLines, secondary: secondaryLines }
      : layout === 'lead' ? leadLines : secondaryLines;
    const lines = layout === 'sheet' ? [...leadLines, ...secondaryLines] : input;
    const svg = coverSvg(font, layout, input, style);
    images.push({ layout, lines, svg, png: await svgToPng(svg) });
  }
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'run-'));
  const files = images.map(image => {
    const { layout, lines } = image;
    const png = path.join(dir, `${layout}.png`), svg = path.join(dir, `${layout}.svg`);
    fs.writeFileSync(svg, image.svg);
    fs.writeFileSync(png, image.png);
    return { layout, lines, png, svg };
  });
  const wechat = mode === 'sheet' ? { cover_sheet: files[0].png }
    : mode === 'both' ? { cover: files[0].png, secondary_cover: files[1].png } : { cover: files[0].png };
  return { files, wechat };
}

async function main() {
  const { values } = parseArgs({ options: {
    mode: { type: 'string' }, theme: { type: 'string' }, 'output-dir': { type: 'string' },
    lead: { type: 'string', multiple: true }, line: { type: 'string', multiple: true },
    resolve: { type: 'boolean' }, check: { type: 'boolean' }, 'preview-on-fail': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log(`node render.mjs [--mode sheet|lead|secondary|both|single] [--theme NAME] [--output-dir DIR]
  [--resolve | --check | --preview-on-fail]
  --lead 'FDE交付'               头条一行；sheet、lead、both 需要
  --line 'FDE' --line '交付'     次条/单图两行（各传一次 --line）；sheet、secondary、single、both 需要
  --theme NAME                   内置主题：${builtInThemeNames.join('、')}（默认 ${defaultTheme}），也可使用自定义主题
  --resolve                      仅解析当前生效配置（模式、主题、所需槽位），不生成文件
  --check                        按排版规则检查文案并输出诊断 JSON，不生成文件
  --preview-on-fail              检查文案：合格直接渲染最终封面；不合格生成诊断预览图并输出问题说明
模式也支持：拼接（默认）、头条、次条、两张、单图。调用参数 > config.json > 内置默认。
成功时输出 JSON，files 列出 SVG、PNG 的绝对路径，wechat 给出发布副本要用的封面字段。`);
    return;
  }

  const actions = [values.resolve, values.check, values['preview-on-fail']].filter(Boolean);
  if (actions.length > 1) {
    throw new Error('--resolve、--check、--preview-on-fail 每次只能指定一个');
  }

  const { mode, root, previewRoot, configFile, configExists, theme, style } = settings(values);
  const layouts = mode === 'both' ? ['lead', 'secondary'] : [mode];

  if (values.resolve) {
    // No font needed: reporting the configuration must never trigger a download.
    const panels = panelDescriptors(mode);
    const needsLead = panels.some(p => p.panel === 'lead');
    const needsLine = panels.some(p => p.panel !== 'lead');
    console.log(JSON.stringify({
      mode,
      configFile,
      configExists,
      theme,
      outputDir: root,
      fontFile: style.fontFile,
      fontWeight: style.fontWeight,
      layouts,
      needsLead,
      needsLine,
      panels,
    }));
    return;
  }

  const leadLines = values.lead ?? [];
  const secondaryLines = values.line ?? [];
  const { font, fontFile } = await loadFont(style);

  if (values.check) {
    const { ok, checks, issues } = validateCover(font, mode, { leadLines, secondaryLines });
    console.log(JSON.stringify({
      ok,
      status: ok ? 'ok' : 'invalid',
      mode,
      theme,
      fontFile,
      fontWeight: style.fontWeight,
      checks,
      issues,
    }));
    return;
  }

  if (values['preview-on-fail']) {
    const { ok, checks, issues } = validateCover(font, mode, { leadLines, secondaryLines });
    if (ok) {
      const { files, wechat } = await renderFinal({ font, mode, layouts, root, style, leadLines, secondaryLines });
      console.log(JSON.stringify({
        ok: true,
        status: 'ok',
        mode,
        theme,
        fontFile,
        fontWeight: style.fontWeight,
        checks,
        issues: [],
        files,
        wechat,
        preview: null,
      }));
      return;
    }
    const uiFont = await loadUiFont();
    const svg = diagnosticPreviewSvg({ font, uiFont, mode, theme, colors: style, checks, issues });
    const pngBytes = await svgToPng(svg);
    fs.mkdirSync(previewRoot, { recursive: true });
    const dir = fs.mkdtempSync(path.join(previewRoot, 'preview-'));
    const previewSvgPath = path.join(dir, 'preview.svg');
    const previewPngPath = path.join(dir, 'preview.png');
    fs.writeFileSync(previewSvgPath, svg);
    fs.writeFileSync(previewPngPath, pngBytes);
    console.log(JSON.stringify({
      ok: false,
      status: 'invalid',
      mode,
      theme,
      fontFile,
      fontWeight: style.fontWeight,
      checks,
      issues,
      files: [],
      wechat: null,
      preview: { png: previewPngPath, svg: previewSvgPath },
    }));
    return;
  }

  const { files, wechat } = await renderFinal({ font, mode, layouts, root, style, leadLines, secondaryLines });
  console.log(JSON.stringify({ mode, theme, fontFile, fontWeight: style.fontWeight, files, wechat }));
}

main().catch(err => { console.error(`wxmp-cover: ${err.message}`); process.exitCode = 1; });
