import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const cli = fileURLToPath(new URL('../scripts/render.mjs', import.meta.url));
function environment(t, { standalone = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  // HOME isolates the config on POSIX; USERPROFILE does so on Windows, where TEMP/TMP replace TMPDIR.
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  let command = cli;
  if (standalone) {
    const installed = path.join(dir, 'installed');
    for (const subdir of ['scripts', 'assets', 'vendor']) {
      fs.cpSync(new URL(`../${subdir}/`, import.meta.url), path.join(installed, subdir), { recursive: true });
    }
    command = path.join(installed, 'scripts/render.mjs');
    const guard = path.join(dir, 'offline.cjs');
    fs.writeFileSync(guard, "globalThis.fetch = () => { throw Error('unexpected network request'); };\n");
    // NODE_OPTIONS drops backslashes inside quoted values, so hand it forward slashes on Windows too.
    env.NODE_OPTIONS = `--require="${guard.split(path.sep).join('/')}"`;
  }
  const run = (...args) => spawnSync(process.execPath, [command, ...args], { env, cwd: dir, encoding: 'utf8', timeout: 20000 });
  const render = (...args) => {
    const proc = run(...args);
    assert.equal(proc.status, 0, proc.error?.message ?? proc.stderr);
    return JSON.parse(proc.stdout);
  };
  const config = path.join(dir, '.config/skills/wxmp-cover/config.json');
  const configure = settings => {
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify(settings));
  };
  return { dir, tmp, run, render, config, configure };
}

// Inspect exported PNGs (not renderer internals or an SVG-only mock).
function inkBox(png, match) {
  let left = png.width, top = png.height, right = -1, bottom = -1, count = 0;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    const i = (y * png.width + x) * 4;
    if (!match(png.data[i], png.data[i+1], png.data[i+2])) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y); count++;
  }
  return { left, top, right, bottom, count };
}
test('help describes the rendering entry point even before config is valid', t => {
  const { configure, run } = environment(t);
  configure({ mode: 'invalid' });
  const result = run('--help');
  assert.equal(result.status, 0, result.stderr);
  for (const word of ['--mode', '--lead', '--line', '--theme', '--output-dir', '--resolve', '--check', '--preview-on-fail']) {
    assert.ok(result.stdout.includes(word), `help should mention ${word}`);
  }
});

test('configuration sets mode and outputDir; invocation overrides both for one run only', t => {
  const { dir, render, config, configure } = environment(t);
  configure({ mode: '单图', outputDir: '~/my covers' });
  const original = fs.readFileSync(config, 'utf8');
  const first = render(...titles), next = render(...titles);
  assert.deepEqual(first.files.map(f => f.layout), ['single']);
  assert.deepEqual(first.wechat, {cover: first.files[0].png});
  assert.equal(path.dirname(path.dirname(first.files[0].png)), path.join(dir, 'my covers'));
  assert.notEqual(first.files[0].png, next.files[0].png);
  assert.ok(fs.existsSync(first.files[0].png));
  const override = render('--mode', '两张', '--output-dir', 'one off', ...titles);
  assert.deepEqual(override.files.map(f => f.layout), ['lead', 'secondary']);
  assert.deepEqual(override.wechat, {cover: override.files[0].png, secondary_cover: override.files[1].png});
  // The child can see a canonical cwd even when the temp directory uses a symlink (macOS /var).
  assert.equal(
    fs.realpathSync(path.dirname(path.dirname(override.files[0].png))),
    fs.realpathSync(path.join(dir, 'one off')),
  );
  assert.equal(fs.readFileSync(config, 'utf8'), original);
});

test('outputDir may spell the home directory with a Windows separator', t => {
  const { dir, render, configure } = environment(t);
  configure({ mode: '单图', outputDir: '~\\my covers' });
  const { files } = render(...titles);
  assert.equal(path.dirname(path.dirname(files[0].png)), path.join(dir, 'my covers'));
});

test('a named theme changes the actual PNG palette and selects a weighted font file', t => {
  const { render, configure } = environment(t);
  const palette = { light: '#172842', base: '#172842', ink: '#FFF1DB', bar: '#B54B31' };
  const sansPath = fileURLToPath(new URL('../assets/SourceHanSansCN-Bold.otf', import.meta.url));
  configure({mode: 'lead', theme: 'custom', themes: {
    custom: { ...palette, fontFiles: {'700': sansPath}, fontWeight: 700 },
    serif: { ...palette, fontWeight: 900 },
  }});
  const [file] = render(...titles).files;
  const png = PNG.sync.read(fs.readFileSync(file.png));
  assert.deepEqual([...png.data.subarray(0, 4)], [23, 40, 66, 255]);
  const cream = (r,g,b) => r === 255 && g === 241 && b === 219;
  assert.ok(inkBox(png, cream).count > 1000);
  assert.ok(inkBox(png, (r,g,b) => r === 181 && g === 75 && b === 49).count > 500);
  const serif = render('--theme', 'serif', ...titles);
  assert.equal(serif.theme, 'serif');
  assert.equal(path.basename(serif.fontFile), 'SourceHanSerifCN-Heavy.otf');
  const other = PNG.sync.read(fs.readFileSync(serif.files[0].png));
  assert.notEqual(inkBox(png, cream).count, inkBox(other, cream).count, 'changing only the font must change the painted text');
});

function rgb(hex) {
  const [red, green, blue] = Buffer.from(hex, 'hex');
  return (r, g, b) => r === red && g === green && b === blue;
}

const inkColor = rgb('291217');
const barColor = rgb('FFD596');
const fontThemes = { sans: { fontWeight: 700 }, serif: { fontWeight: 900 } };

test('an offline install renders all five advertised palettes and defaults to coral-press', t => {
  const { render, run, config } = environment(t, { standalone: true });
  const help = run('--help').stdout;
  const defaults = render(...titles);
  assert.equal(defaults.theme, 'coral-press');
  assert.equal(render('--resolve').theme, 'coral-press');
  for (const [name, weight, light, base, ink, bar] of [
    ['apricot-ink', 900, 'FFF9EB', 'F8F1E0', '162D54', 'FFB348'],
    ['ultraviolet', 700, '38255F', '100C20', 'F9F7FF', '7745D3'],
    ['mint-lime', 700, 'E9F9E6', 'BFE9D8', '0D392E', 'A0DA4F'],
    ['coral-press', 700, 'FF694F', 'FF694F', '291217', 'FFD596'],
    ['bronze-ink', 900, '322C26', '141316', 'FFF1CF', '88571E'],
  ]) {
    assert.ok(help.includes(name), name);
    const result = render('--theme', name, ...titles);
    assert.equal(result.theme, name);
    assert.equal(result.fontWeight, weight);
    const bytes = fs.readFileSync(result.wechat.cover_sheet);
    if (name === 'coral-press') assert.deepEqual(bytes, fs.readFileSync(defaults.wechat.cover_sheet));
    const png = PNG.sync.read(bytes);
    const pixel = (x, y) => {
      const offset = 4 * (y * png.width + x);
      return png.data.toString('hex', offset, offset + 3).toUpperCase();
    };
    assert.equal(pixel(0, 399), base, name);
    assert.equal(pixel(470, 48), light, name);
    assert.ok(inkBox(png, rgb(ink)).count > 1000, name);
    assert.ok(inkBox(png, rgb(bar)).count > 500, name);
  }
  assert.equal(fs.existsSync(config), false);
});

test('explicit theme beats config; custom styles coexist with built-ins without changing the default', t => {
  const { render, configure, run } = environment(t);
  const example = JSON.parse(fs.readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  configure(example);
  assert.equal(render('--resolve').theme, 'coral-press');
  assert.equal(render('--check', '--theme', 'mint-lime', ...titles).theme, 'mint-lime');
  const demo = example.themes['my-coral'];
  const custom = render('--theme', 'my-coral', ...titles);
  assert.equal(custom.fontWeight, demo.fontWeight);
  const sheet = PNG.sync.read(fs.readFileSync(custom.wechat.cover_sheet));
  for (const field of ['light', 'base', 'ink', 'bar']) {
    assert.match(demo[field], /^#[0-9a-f]{6}$/i, field);
    assert.ok(inkBox(sheet, rgb(demo[field].slice(1))).count > 0, field);
  }

  configure({ theme: 'bronze-ink', themes: { 'bronze-ink': { bar: '#AA4411' } } });
  const chosen = render(...titles);
  assert.equal(chosen.theme, 'bronze-ink');
  assert.equal(chosen.fontWeight, 900);
  const png = PNG.sync.read(fs.readFileSync(chosen.wechat.cover_sheet));
  assert.ok(inkBox(png, rgb('AA4411')).count > 500);
  assert.ok(inkBox(png, rgb('FFF1CF')).count > 1000);
  assert.equal(render('--resolve', '--theme', 'ultraviolet').theme, 'ultraviolet');
  assert.equal(render('--resolve').theme, 'bronze-ink');
  const unknown = run('--resolve', '--theme', 'unknown');
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /unknown theme/);
});

test('resolve reports font settings without opening the font, check still validates it', t => {
  const { configure, render, run } = environment(t);
  configure({ theme: 'brand', themes: { brand: { fontWeight: 700, fontFiles: { 700: 'missing.ttf' } } } });
  assert.equal(path.basename(render('--resolve').fontFile), 'missing.ttf');
  const result = run('--check', ...titles);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing\.ttf/);
});

test('bad settings and unavailable fonts give actionable errors, never a silent fallback', t => {
  const { configure, config, run, tmp } = environment(t);
  const font = fileURLToPath(new URL('../assets/SourceHanSerifCN-Heavy.otf', import.meta.url));
  for (const [theme, why] of [
    [{fontWeight: 700, fontFiles: {700: './missing.ttf'}}, /missing\.ttf/],
    [{fontWeight: 700, fontFiles: {700: font}}, /fontWeight.*700.*900/],
    [{ink: 'white'}, /ink.*RRGGBB/],
    [{fontFile: 'misspelled.otf'}, /fontFile/],
    [{fontFiles: null}, /fontFiles/],
    [{preset: 'legacy'}, /preset/],
  ]) {
    configure({theme: 'brand', themes: {brand: theme}});
    const result = run(...titles);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, why);
  }
  fs.writeFileSync(config, '{');
  const invalid = run(...titles);
  assert.notEqual(invalid.status, 0);
  assert.ok(invalid.stderr.includes(config));
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('invalid copy is rejected with a remedy before emitting even a partial pair', t => {
  const { run, tmp } = environment(t);
  for (const [args, why] of [
    [['--lead', '项目复盘', '--line', '三天', '--line', '🦄'], /字形.*U\+1F984/u],
    [['--mode', 'single', '--line', '只有一行'], /两行/],
    [['--mode', 'secondary', '--line', '三天', '--line', '体验营', '--line', '多余'], /两行/],
    [['--mode', 'lead', '--lead', '第一行', '--lead', '第二行'], /一行/],
    [['--mode', 'lead'], /一行/],
    [['--mode', 'lead', '--lead', '项目\n复盘'], /换行/],
    [['--mode', 'lead', '--lead', '实际上这个句子长到不适合作为封面标题了'], /精简/],
    [['--mode', 'lead', '--lead', '一二三四五六七八九十一二三'], /精简/],
    [['--mode', 'secondary', '--line', 'Claude Code', '--line', '实战'], /精简|断行/],
    [['--mode', 'secondary', '--line', 'AI工作台实战', '--line', '全流程复盘'], /精简|断行/],
    [['--mode', 'secondary', '--line', '一二三四五六', '--line', '搭建指南'], /精简|断行/],
    [['--mode', 'lead', '--lead', ' '], /空/],
    [['--mode', '../other', ...titles], /mode/],
  ]) {
    const result = run(...args);
    assert.notEqual(result.status, 0, JSON.stringify(args));
    assert.match(result.stderr, why);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('headlines render as a local SVG and a 940 × 400 PNG with centered ink over an accent', t => {
  const { render, tmp } = environment(t);
  const { files } = render('--mode', '头条', '--lead', 'FDE交付');
  assert.deepEqual(files.map(f => f.layout), ['lead']);
  const [f] = files;
  assert.equal(path.dirname(path.dirname(f.png)), path.join(tmp, 'wxmp-cover'));
  assert.match(fs.readFileSync(f.svg, 'utf8'), /<svg\b/);
  const png = PNG.sync.read(fs.readFileSync(f.png));
  assert.deepEqual([png.width, png.height], [940, 400]);
  const ink = inkBox(png, inkColor), bar = inkBox(png, barColor);
  assert.ok(ink.count > 1000 && bar.count > 500);
  assert.ok(ink.left >= 75 && ink.right < 865 && ink.bottom - ink.top >= 84);
  const bottom = Math.max(ink.bottom, bar.bottom);
  assert.ok(Math.abs((ink.top + bottom) / 2 - 200) <= 2, `lead must be vertically centered at 50%H (${ink.top}..${bottom})`);
  assert.ok(bottom <= 263, `lead must leave bottom clear for WeChat 2-line title, got ${bottom}`);
  assert.ok(Math.abs((ink.left + ink.right) / 2 - 470) <= 2);
  assert.ok(ink.top < bar.top && bar.top < ink.bottom && ink.bottom < bar.bottom);
});

const titles = ['--lead', 'FDE交付', '--line', 'FDE', '--line', '交付'];
test('a standalone offline installation renders deterministic PNGs without network access', t => {
  const { render } = environment(t, { standalone: true });
  const hashOf = args => Object.fromEntries(
    render(...args).files.map(f => [f.layout, createHash('sha256').update(fs.readFileSync(f.png)).digest('hex')]),
  );
  for (const args of [['--mode', 'both', ...titles], ['--mode', 'single', ...titles], titles]) {
    assert.deepEqual(hashOf(args), hashOf(args), `repeated render must be byte-identical: ${args.join(' ')}`);
  }
});
test('single keeps both lines and the accent intact when center-cropped from 940 to 400', t => {
  const { render } = environment(t);
  for (const lineArgs of [
    ['--line', 'FDE', '--line', '交付'],
    ['--line', 'AI Agent', '--line', '实战复盘'],
    ['--line', '个人知识库', '--line', '搭建指南'],
  ]) {
    const { files } = render('--mode', '单图', ...lineArgs);
    assert.deepEqual(files.map(f => f.layout), ['single']);
    const png = PNG.sync.read(fs.readFileSync(files[0].png));
    assert.deepEqual([png.width, png.height], [940, 400]);
    const [square] = render('--mode', 'secondary', ...lineArgs).files;
    const crop = PNG.sync.read(fs.readFileSync(square.png));
    for (const match of [inkColor, barColor]) {
      const a = inkBox(png, match), b = inkBox(crop, match);
      assert.ok(a.count > 100);
      assert.deepEqual({...a, left: a.left - 270, right: a.right - 270}, b);
    }
  }
});
test('the default sheet hands off one PNG containing the complete lead and secondary panels', t => {
  const { render } = environment(t, { standalone: true });
  for (const args of [
    titles,
    ['--lead', 'Claude Code 实战指南', '--line', 'Claude', '--line', '实战指南'],
  ]) {
    const result = render(...args);
    assert.equal(result.mode, 'sheet');
    assert.deepEqual(result.files.map(f => f.layout), ['sheet']);
    assert.deepEqual(result.wechat, {cover_sheet: result.files[0].png});
    const sheet = PNG.sync.read(fs.readFileSync(result.wechat.cover_sheet));
    assert.deepEqual([sheet.width, sheet.height], [1340, 400]);
    const pair = render('--mode', 'both', ...args).files;
    for (const [i, left] of [0, 940].entries()) {
      const panel = PNG.sync.read(fs.readFileSync(pair[i].png));
      for (let y = 0; y < panel.height; y++) {
        const start = 4 * (sheet.width * y + left);
        // Rendering the same vector in a wider viewport can round a color channel by one.
        const row = panel.data.subarray(4*y*panel.width, 4*(y+1)*panel.width);
        assert.ok(row.every((v, k) => Math.abs(v - sheet.data[start + k]) <= 1), pair[i].layout + ' row ' + y);
      }
    }
  }
});

function rowInkCount(png, y, match) {
  const row = png.data.subarray(y * png.width * 4, (y + 1) * png.width * 4);
  let n = 0;
  for (let i = 0; i < row.length; i += 4) if (match(row[i], row[i + 1], row[i + 2])) n++;
  return n;
}

function inkBands(png, match) {
  const bands = [];
  let start = -1;
  for (let y = 0; y < png.height; y++) {
    if (rowInkCount(png, y, match) > 0) {
      if (start === -1) start = y;
    } else if (start !== -1) {
      bands.push({ top: start, bottom: y - 1, height: y - start });
      start = -1;
    }
  }
  if (start !== -1) bands.push({ top: start, bottom: png.height - 1, height: png.height - start });
  return bands;
}

test('an explicit pair and a standalone secondary use the same balanced multi-line square', t => {
  const { render } = environment(t);
  const pair = render('--mode', 'both', ...titles).files;
  assert.deepEqual(pair.map(f => f.layout), ['lead', 'secondary']);
  const [square] = render('--mode', '次条', ...titles.slice(2)).files;
  const bytes = fs.readFileSync(square.png);
  assert.deepEqual(bytes, fs.readFileSync(pair[1].png));
  const png = PNG.sync.read(bytes);
  assert.deepEqual([png.width, png.height], [400, 400]);
  const ink = inkBox(png, inkColor), bar = inkBox(png, barColor);
  assert.ok(ink.left >= 42 && ink.right < 358 && ink.top >= 60 && ink.bottom < 340);
  assert.ok(ink.top < bar.top && bar.bottom < ink.bottom - 60);
  // A clear (ink-free) gap separates the two lines below the first-line accent.
  assert.equal(rowInkCount(png, bar.bottom + 6, inkColor), 0);
  assert.ok(Array.from({length: 100}, (_,i) => rowInkCount(png, bar.bottom + 14 + i, inkColor)).some(n => n > 10));
});

test('wider single-line leads stay strictly centered with safe margins, proportional accent bars, and mixed CJK/English legibility', t => {
  const { render, configure } = environment(t);
  configure({ themes: fontThemes });
  const singleLineCases = [
    'MCP协议实战指南',
    'Claude Code 实战指南',
    'AI Agent 落地复盘',
    'AI时代个体创业复盘',
    'OpenClaw 深度评测',
    '从 0 到 1：AI 提效 10x',
    '一二三四五六七八九十一二',
  ];
  for (const theme of Object.keys(fontThemes)) {
    for (const copy of singleLineCases) {
      const [file] = render('--mode', 'lead', '--theme', theme, '--lead', copy).files;
      const png = PNG.sync.read(fs.readFileSync(file.png));
      assert.deepEqual([png.width, png.height], [940, 400]);
      const ink = inkBox(png, inkColor), bar = inkBox(png, barColor);
      const bottom = Math.max(ink.bottom, bar.bottom);
      assert.ok(ink.left >= 70 && ink.right <= 870, `${theme} ${copy}: horizontal safe area (${ink.left}..${ink.right})`);
      assert.ok(Math.abs((ink.top + bottom) / 2 - 200) <= 2, `${theme} ${copy}: vertically centered at 50%H (${ink.top}..${bottom})`);
      assert.ok(bottom <= 263, `${theme} ${copy}: stay clear of WeChat 2-line floating title (${ink.top}..${bottom})`);
      assert.ok(Math.abs((ink.left + ink.right) / 2 - 470) <= 3, `${theme} ${copy}: centered horizontally`);
      const inkW = ink.right - ink.left + 1;
      const barW = bar.right - bar.left + 1;
      assert.ok(barW >= Math.floor(inkW * 0.88), `${theme} ${copy}: bar (${barW}) should track wide headline (${inkW})`);
      const barH = bar.bottom - bar.top + 1;
      assert.ok(barH <= 46 && barH >= 16, `${theme} ${copy}: bar thickness (${barH}) stays proportional`);
    }
  }
});

test('mixed CJK/English two-line squares stay legible across both bundled fonts without penalizing Latin height or descenders', t => {
  const { render, configure } = environment(t);
  configure({ themes: fontThemes });
  const squareCases = [
    ['Claude', '实战指南'],
    ['AI', '实操指南'],
    ['MCP', '实操指南'],
    ['Cursor', '效率翻倍'],
    ['AI Agent', '实战复盘'],
    ['OpenClaw', '深度评测'],
    ['TypeScript', '工程化'],
    ['个人知识库', '搭建指南'],
    ['Agent 实操', '从 0 到 1'],
    ['用 AI 写', '10x 代码'],
    ['v2.0', '新特性'],
    ['AI+MCP', '全流程'],
    ['vue', '性能优化'],
    ['git', '工作流'],
  ];
  for (const theme of Object.keys(fontThemes)) {
    for (const lines of squareCases) {
      const args = ['--mode', 'secondary', '--theme', theme, ...lines.flatMap(l => ['--line', l])];
      const [file] = render(...args).files;
      assert.deepEqual(file.lines, lines);
      const png = PNG.sync.read(fs.readFileSync(file.png));
      assert.deepEqual([png.width, png.height], [400, 400]);
      const ink = inkBox(png, inkColor), bar = inkBox(png, barColor);
      assert.ok(ink.left >= 42 && ink.right < 358, `${theme} ${lines.join('/')}: horizontal margins (${ink.left}..${ink.right})`);
      assert.ok(bar.left >= 48 && bar.right < 352, `${theme} ${lines.join('/')}: bar horizontal margins (${bar.left}..${bar.right})`);
      assert.ok(ink.top >= 60 && ink.bottom < 340, `${theme} ${lines.join('/')}: vertical margins (${ink.top}..${ink.bottom})`);
      const bands = inkBands(png, inkColor);
      assert.equal(bands.length, 2, `${theme} ${lines.join('/')}: expected 2 distinct line bands, got ${bands.length}`);
      assert.ok(bar.top > bands[0].top && bar.bottom < bands[1].top - 6, `${theme} ${lines.join('/')}: accent bar stays behind line 1 and clear of line 2`);
    }
  }

  // Flat-stroke CJK lines (no vertical stems in "一二") render without false height rejection or oversizing.
  for (const theme of Object.keys(fontThemes)) {
    const [flatSq] = render('--mode', 'secondary', '--theme', theme, '--line', '一二', '--line', '三四').files;
    const sqPng = PNG.sync.read(fs.readFileSync(flatSq.png));
    const sqInk = inkBox(sqPng, inkColor), sqBar = inkBox(sqPng, barColor);
    assert.ok(sqInk.left >= 42 && sqInk.right < 358 && sqInk.top >= 44 && sqInk.bottom < 356);
    assert.equal(rowInkCount(sqPng, sqBar.bottom + 6, inkColor), 0);
    assert.ok(sqInk.top < sqBar.top && sqInk.bottom > sqBar.bottom + 40);
  }

  // Pure-Latin line 1 with descenders (OpenClaw, AI Agent) anchors the accent bar to the Latin baseline,
  // not sagging beneath the descender tail: the descender extends past or near the bar bottom, while bar top
  // overlaps the main letter body above the baseline.
  for (const [l1, l2] of [['OpenClaw', '深度评测'], ['AI Agent', '实战复盘']]) {
    const [file] = render('--mode', 'secondary', '--line', l1, '--line', l2).files;
    const png = PNG.sync.read(fs.readFileSync(file.png));
    const bands = inkBands(png, inkColor);
    const bar = inkBox(png, barColor);
    assert.ok(bar.bottom <= bands[0].bottom + 2, `${l1}: accent bar (${bar.bottom}) must anchor at baseline, not sag below descender (${bands[0].bottom})`);
  }

  // Short lowercase or flat-glyph lines must not blow up to absurd giant font sizes on lead.
  for (const [copy, maxW] of [['seo', 260], ['一', 160]]) {
    const [file] = render('--mode', 'lead', '--lead', copy).files;
    const ink = inkBox(PNG.sync.read(fs.readFileSync(file.png)), inkColor);
    assert.ok(ink.right - ink.left < maxW, `${copy}: short lead must stay optically proportional, got width ${ink.right - ink.left}`);
  }
});

function regionPixelCount(png, x0, y0, x1, y1, match) {
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * png.width + x) * 4;
      if (match(png.data[i], png.data[i + 1], png.data[i + 2])) count++;
    }
  }
  return count;
}

test('lead and sheet lead-panel stay centered for single-article pushes while clearing the WeChat 2-line floating title band', t => {
  const { render, configure } = environment(t);
  configure({ themes: fontThemes });
  // Real WeChat multi-article lead cards (Android 864×370: 68.9%H = 276 px; desktop 370×157: 69.4%H = 278 px)
  // float a 2-line article title over the bottom ~31%H. Single-line leads centered at 50%H stay strictly at
  // y <= 263 px (>=13 px clear above Android 276 px) while remaining perfectly centered for single-article pushes.
  const safeClearanceY = 264;
  const leadScenarios = [
    'FDE交付',
    '项目复盘',
    'AI Agent',
    'AI Agent 实战',
    'AI Agent 落地复盘',
    'OpenClaw 深度评测',
    'Claude Code 实战指南',
    '从 0 到 1：AI 提效 10x',
    'AI时代个体创业复盘',
    '一二三四五六七八九十一二',
    'git',
  ];

  for (const theme of Object.keys(fontThemes)) {
    for (const copy of leadScenarios) {
      const [file] = render('--mode', 'lead', '--theme', theme, '--lead', copy).files;
      const png = PNG.sync.read(fs.readFileSync(file.png));
      const ink = inkBox(png, inkColor), bar = inkBox(png, barColor);
      const top = Math.min(ink.top, bar.top), bottom = Math.max(ink.bottom, bar.bottom);
      assert.ok(Math.abs((top + bottom) / 2 - 200) <= 2, `${theme} ${copy}: must be vertically centered at 50%H (${top}..${bottom})`);
      const textInTitleZone = regionPixelCount(png, 0, safeClearanceY, 940, 400, inkColor);
      const barInTitleZone = regionPixelCount(png, 0, safeClearanceY, 940, 400, barColor);
      assert.equal(textInTitleZone, 0, `${theme} ${copy}: text intruded into WeChat title overlay zone (${textInTitleZone} px at y >= ${safeClearanceY})`);
      assert.equal(barInTitleZone, 0, `${theme} ${copy}: accent bar intruded into WeChat title overlay zone (${barInTitleZone} px at y >= ${safeClearanceY})`);
    }

    // Default sheet (1340×400): left lead panel clears the title band while right secondary square stays centered.
    const [sheetFile] = render(
      '--theme', theme,
      '--lead', 'Claude Code 实战指南',
      '--line', 'Claude', '--line', '实战指南',
    ).files;
    const sheet = PNG.sync.read(fs.readFileSync(sheetFile.png));
    assert.equal(regionPixelCount(sheet, 0, safeClearanceY, 940, 400, inkColor), 0, `${theme} sheet lead text must clear title zone`);
    assert.equal(regionPixelCount(sheet, 0, safeClearanceY, 940, 400, barColor), 0, `${theme} sheet lead bar must clear title zone`);
    assert.ok(regionPixelCount(sheet, 940, 260, 1340, 340, inkColor) > 100, `${theme} sheet secondary panel stays vertically balanced`);
  }
});

test('resolve reports effective mode and required slots from config without writing files', t => {
  const { configure, render, run, tmp } = environment(t);
  const def = render('--resolve');
  assert.equal(def.mode, 'sheet');
  assert.equal(def.configExists, false);
  assert.equal(def.needsLead, true);
  assert.equal(def.needsLine, true);
  assert.deepEqual(def.panels.map(p => p.panel), ['lead', 'secondary']);

  configure({ mode: '头条', theme: 'serif', themes: fontThemes });
  const leadOnly = render('--resolve');
  assert.equal(leadOnly.mode, 'lead');
  assert.equal(leadOnly.configExists, true);
  assert.equal(leadOnly.theme, 'serif');
  assert.equal(leadOnly.needsLead, true);
  assert.equal(leadOnly.needsLine, false);
  assert.deepEqual(leadOnly.panels.map(p => p.panel), ['lead']);

  configure({ mode: '次条' });
  const secOnly = render('--resolve');
  assert.equal(secOnly.mode, 'secondary');
  assert.equal(secOnly.needsLead, false);
  assert.equal(secOnly.needsLine, true);
  assert.deepEqual(secOnly.panels.map(p => p.panel), ['secondary']);

  const override = render('--resolve', '--mode', '单图');
  assert.equal(override.mode, 'single');
  assert.equal(override.needsLead, false);
  assert.equal(override.needsLine, true);
  assert.deepEqual(override.panels.map(p => p.panel), ['single']);

  // Conflicting action flags are rejected.
  const conflict = run('--resolve', '--check');
  assert.notEqual(conflict.status, 0);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('check validates titles against the configured mode without emitting files', t => {
  const { configure, render, tmp } = environment(t);
  configure({ mode: 'lead' });
  const okLead = render('--check', '--lead', 'Claude Code 实战指南');
  assert.equal(okLead.ok, true);
  assert.equal(okLead.status, 'ok');
  assert.deepEqual(okLead.issues, []);
  assert.equal(okLead.checks.length, 1);
  assert.equal(okLead.checks[0].panel, 'lead');
  assert.ok(okLead.checks[0].bodyPx >= 60);

  const badLead = render('--check', '--lead', '一二三四五六七八九十一二三');
  assert.equal(badLead.ok, false);
  assert.equal(badLead.status, 'invalid');
  assert.equal(badLead.issues[0].panel, 'lead');
  assert.equal(badLead.issues[0].code, 'too_small');
  assert.ok(badLead.issues[0].details.bodyPx < 60);
  assert.match(badLead.issues[0].message, /60\s*px/);

  configure({ mode: 'sheet' });
  const partialFail = render('--check', '--lead', 'Claude Code 实战指南', '--line', 'Claude Code', '--line', '实战指南');
  assert.equal(partialFail.ok, false);
  assert.equal(partialFail.checks.find(c => c.panel === 'lead').ok, true);
  assert.equal(partialFail.checks.find(c => c.panel === 'secondary').ok, false);
  assert.equal(partialFail.issues.length, 1);
  assert.equal(partialFail.issues[0].panel, 'secondary');
  assert.equal(partialFail.issues[0].code, 'too_small');
  assert.match(partialFail.issues[0].message, /Claude Code/);

  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('preview-on-fail renders final output directly when valid, identical to normal render', t => {
  const { configure, render } = environment(t, { standalone: true });
  configure({ mode: 'lead' });
  const direct = render('--lead', 'FDE交付');
  const checked = render('--preview-on-fail', '--lead', 'FDE交付');
  assert.equal(checked.ok, true);
  assert.equal(checked.status, 'ok');
  assert.equal(checked.preview, null);
  assert.deepEqual(checked.issues, []);
  assert.deepEqual(checked.files.map(f => f.layout), ['lead']);
  assert.ok(checked.wechat.cover);
  assert.deepEqual(
    fs.readFileSync(checked.files[0].png),
    fs.readFileSync(direct.files[0].png),
    'qualified preview-on-fail must emit byte-identical final PNG',
  );
});

test('preview-on-fail generates a diagnostic preview PNG and structured issues when unqualified', t => {
  const { dir, tmp, configure, render } = environment(t, { standalone: true });
  const finalOut = path.join(dir, 'final-covers');
  configure({ mode: 'sheet', outputDir: finalOut });

  // Case 1: sheet where lead passes but secondary line 1 is too wide
  const partial = render('--preview-on-fail', '--lead', 'Claude Code 实战指南', '--line', 'Claude Code', '--line', '实战指南');
  assert.equal(partial.ok, false);
  assert.equal(partial.status, 'invalid');
  assert.deepEqual(partial.files, []);
  assert.equal(partial.wechat, null);
  assert.ok(partial.preview?.png && fs.existsSync(partial.preview.png));
  assert.ok(partial.preview?.svg && fs.existsSync(partial.preview.svg));
  assert.equal(path.dirname(path.dirname(partial.preview.png)), path.join(tmp, 'wxmp-cover'));
  assert.equal(fs.existsSync(finalOut), false, 'rejected preview must not clutter configured final outputDir');
  const partialPng = PNG.sync.read(fs.readFileSync(partial.preview.png));
  assert.ok(partialPng.width >= 1340 && partialPng.height >= 600);
  assert.equal(partial.issues.length, 1);
  assert.equal(partial.issues[0].panel, 'secondary');
  assert.equal(partial.issues[0].code, 'too_small');

  // Case 2: lead with embedded newline / too many lines, and missing glyph (emoji)
  for (const args of [
    ['--preview-on-fail', '--mode', 'lead', '--lead', '第一行', '--lead', '第二行'],
    ['--preview-on-fail', '--mode', 'lead', '--lead', '第一行\n第二行'],
    ['--preview-on-fail', '--mode', 'lead', '--lead', '🚀 AI 工作流提效实战全流程'],
    ['--preview-on-fail', '--mode', 'secondary', '--line', '只有一行'],
    ['--preview-on-fail', '--mode', 'single', '--line', 'AI工作台实战', '--line', '全流程复盘'],
    ['--preview-on-fail', '--mode', 'lead', '--lead', ' '],
  ]) {
    const res = render(...args);
    assert.equal(res.ok, false, JSON.stringify(args));
    assert.equal(res.status, 'invalid', JSON.stringify(args));
    assert.ok(res.issues.length >= 1, JSON.stringify(args));
    assert.ok(res.preview?.png && fs.existsSync(res.preview.png), JSON.stringify(args));
    const png = PNG.sync.read(fs.readFileSync(res.preview.png));
    assert.ok(png.width >= 600 && png.height >= 450, JSON.stringify(args));
  }

  // Explicit --output-dir writes preview there
  const explicitDir = path.join(dir, 'custom-preview');
  const explicit = render('--preview-on-fail', '--mode', 'lead', '--output-dir', explicitDir, '--lead', '一二三四五六七八九十一二三');
  assert.equal(explicit.ok, false);
  assert.equal(
    fs.realpathSync(path.dirname(path.dirname(explicit.preview.png))),
    fs.realpathSync(explicitDir),
  );
});
