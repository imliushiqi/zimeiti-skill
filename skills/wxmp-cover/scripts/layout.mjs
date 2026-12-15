const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]/u;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const EMOJI_RE = /\p{Emoji_Presentation}/u;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const LEAD_SAFE_CLEARANCE_Y = 264;

const PANEL_SPECS = {
  lead: {
    panel: 'lead',
    label: '头条',
    flag: '--lead',
    lines: 1,
    canvas: [940, 400],
    artboard: [940, 400],
    maxWRatio: 0.84,
    maxHRatio: 0.31,
    maxBodyRatio: 0.28,
    gapRatio: 0,
    minBodyPx: 60,
    barHRatio: 0.36,
    stacked: false,
  },
  secondary: {
    panel: 'secondary',
    label: '次条',
    flag: '--line',
    lines: 2,
    canvas: [400, 400],
    artboard: [400, 400],
    maxWRatio: 0.78,
    maxHRatio: 0.68,
    maxBodyRatio: 0.30,
    gapRatio: 0.24,
    minBodyPx: 52,
    barHRatio: 0.28,
    stacked: true,
  },
  single: {
    panel: 'single',
    label: '单图',
    flag: '--line',
    lines: 2,
    canvas: [940, 400],
    artboard: [400, 400],
    maxWRatio: 0.78,
    maxHRatio: 0.68,
    maxBodyRatio: 0.30,
    gapRatio: 0.24,
    minBodyPx: 52,
    barHRatio: 0.28,
    stacked: true,
  },
};

export function panelDescriptors(mode) {
  const names = mode === 'sheet' || mode === 'both' ? ['lead', 'secondary'] : [mode];
  return names.map(name => {
    const spec = PANEL_SPECS[name];
    return {
      panel: spec.panel,
      label: spec.label,
      flag: spec.flag,
      lines: spec.lines,
      minBodyPx: spec.minBodyPx,
      canvas: [...spec.canvas],
      artboard: [...spec.artboard],
    };
  });
}

// Measure the loaded font's nominal body height and optical baselines at 1000 em
// so mixed CJK/Latin lines are scaled and checked on the same typographic scale.
function fontMetrics(font) {
  const box = ch => {
    if (!font.charToGlyphIndex(ch)) return null;
    const { y1, y2 } = font.getPath(ch, 0, 0, 1000).getBoundingBox();
    return y2 > y1 ? { y1, y2, h: y2 - y1 } : null;
  };
  const cjk = box('永') ?? box('国') ?? box('中');
  const cap = box('H') ?? box('M');
  const round = box('O') ?? cap;
  return {
    bodyH: cjk ? cjk.h : cap ? cap.h / 0.78 : 940,
    cjkBottom: cjk ? cjk.y2 : 95,
    latinBottom: round ? Math.max(0, round.y2) : 20,
  };
}

function codeHex(char) {
  return char.codePointAt(0).toString(16).toUpperCase();
}

// Work with visible outlines, not em boxes, so changing a font keeps the ink centered.
function outline(font, line) {
  if (typeof line !== 'string' || !line.trim()) throw new Error('封面短标题不能为空');
  if (CONTROL_RE.test(line)) {
    throw new Error('每段短词内不能有换行或控制符；次条两行请分传 --line');
  }
  if (line.length > 128) throw new Error('请精简封面短词');
  for (const char of line) {
    if (!font.charToGlyphIndex(char)) {
      throw new Error(`字体缺少字形 ${char} (U+${codeHex(char)})，请换字体或短词`);
    }
    if (EMOJI_RE.test(char)) {
      throw new Error(`封面不使用 emoji ${char} (U+${codeHex(char)})，请改用纯文字`);
    }
  }
  const path = font.getPath(line, 0, 0, 1000);
  const { x1, y1, x2, y2 } = path.getBoundingBox();
  const w = x2 - x1, h = y2 - y1;
  if (!(w > 0 && h > 0)) throw new Error('封面短标题不能为空');
  return { text: line, d: path.toPathData(2), x: x1, y: y1, y2, w, h, missingBoxes: [] };
}

// Tolerant outline builder for validation and diagnostic previews: substitutes missing glyphs
// with visible placeholder tofu boxes instead of throwing so the user can see the failure.
function tolerantOutline(font, rawLine) {
  const text = rawLine.length > 80 ? `${rawLine.slice(0, 80)}…` : rawLine;
  const parts = [];
  const missingBoxes = [];
  let cursorX = 0;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  let validRun = '';

  const flushRun = () => {
    if (!validRun) return;
    const p = font.getPath(validRun, cursorX, 0, 1000);
    const box = p.getBoundingBox();
    if (box.x2 > box.x1 && box.y2 > box.y1) {
      parts.push(p.toPathData(2));
      x1 = Math.min(x1, box.x1);
      y1 = Math.min(y1, box.y1);
      x2 = Math.max(x2, box.x2);
      y2 = Math.max(y2, box.y2);
    }
    cursorX += font.getAdvanceWidth(validRun, 1000);
    validRun = '';
  };

  for (const char of text) {
    if (CONTROL_RE.test(char)) continue;
    if (font.charToGlyphIndex(char) && !EMOJI_RE.test(char)) {
      validRun += char;
    } else {
      flushRun();
      const bx = cursorX + 70, by = -780, bw = 600, bh = 740;
      missingBoxes.push({ x: bx, y: by, w: bw, h: bh });
      x1 = Math.min(x1, bx);
      y1 = Math.min(y1, by);
      x2 = Math.max(x2, bx + bw);
      y2 = Math.max(y2, by + bh);
      cursorX += 740;
    }
  }
  flushRun();

  if (!(x2 > x1 && y2 > y1)) return null;
  return {
    text,
    d: parts.join(' '),
    x: x1,
    y: y1,
    y2,
    w: x2 - x1,
    h: y2 - y1,
    missingBoxes,
  };
}

function mix(light, base, t) {
  const n = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
  return '#' + [1, 3, 5].map(i => Math.round(n(light, i) * (1 - t) + n(base, i) * t).toString(16).padStart(2, '0')).join('');
}

function isLightHex(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55;
}

function measureScale(metrics, shapes, spec, stackedForMeasure = spec.stacked) {
  const [artWidth, H] = spec.artboard;
  const maxWidth = Math.max(...shapes.map(p => p.w));
  const sumHeight = shapes.reduce((sum, p) => sum + p.h, 0);
  const availW = spec.maxWRatio * artWidth;
  const availH = (stackedForMeasure ? 0.68 : spec.maxHRatio) * H;
  const gapRatio = stackedForMeasure ? 0.24 : 0;
  const effectiveSumH = sumHeight + (stackedForMeasure ? gapRatio * metrics.bodyH * Math.max(1, shapes.length - 1) : 0);
  const maxBodyRatio = stackedForMeasure ? 0.30 : spec.maxBodyRatio;
  const rawSize = 1000 * Math.min(
    availW / maxWidth,
    availH / effectiveSumH,
    (maxBodyRatio * H) / metrics.bodyH,
  );
  const size = Math.floor(rawSize);
  const scale = size / 1000;
  const bodyPx = metrics.bodyH * scale;
  let widestLineIndex = 0;
  for (let i = 1; i < shapes.length; i++) {
    if (shapes[i].w > shapes[widestLineIndex].w) widestLineIndex = i;
  }
  return { maxWidth, sumHeight, rawSize, size, scale, bodyPx, widestLineIndex };
}

export function validatePanel(font, layout, lines) {
  const spec = PANEL_SPECS[layout];
  if (!spec) throw new Error(`未知版式: ${layout}`);
  const list = Array.isArray(lines) ? lines : [];
  const issues = [];
  const push = (code, message, details = {}) => issues.push({ panel: layout, code, message, details });

  if (spec.stacked) {
    if (list.length !== 2) {
      push('line_count', `${layout} 需要两行短词（当前传入 ${list.length} 行），各传一次 --line`, {
        lineCount: list.length,
        expectedLines: 2,
      });
    }
  } else if (list.length !== 1) {
    push('line_count', `lead 仅支持一行短词（当前传入 ${list.length} 行），只传一次 --lead`, {
      lineCount: list.length,
      expectedLines: 1,
    });
  }

  const expandedPreviewLines = [];
  for (let i = 0; i < list.length; i++) {
    const line = list[i];
    if (typeof line !== 'string' || !line.trim()) {
      push('empty', list.length > 1 ? `第 ${i + 1} 行封面短标题不能为空` : '封面短标题不能为空', { lineIndex: i });
      continue;
    }
    if (CONTROL_RE.test(line)) {
      const splitLines = line.split(/\r?\n/).filter(s => s.trim().length > 0);
      push(
        'control_char',
        spec.stacked
          ? '每段短词内不能有换行或控制符；次条两行请分传 --line'
          : `每段短词内不能有换行或控制符（头条固定 1 行，当前包含 ${Math.max(2, splitLines.length)} 行）`,
        { lineIndex: i, splitCount: splitLines.length },
      );
      expandedPreviewLines.push(...(splitLines.length ? splitLines : [line.replace(CONTROL_RE, ' ')]));
    } else {
      expandedPreviewLines.push(line);
    }
    if (line.length > 128) {
      push('too_long', `第 ${i + 1} 行超过 128 字符上限，请精简封面短词`, { lineIndex: i, length: line.length });
    }
    const seenMissing = new Set();
    const seenEmoji = new Set();
    for (const char of line) {
      if (CONTROL_RE.test(char)) continue;
      if (!font.charToGlyphIndex(char)) {
        if (!seenMissing.has(char)) {
          seenMissing.add(char);
          const hex = codeHex(char);
          const suffix = EMOJI_RE.test(char) ? '（封面不使用 emoji）' : '';
          push('missing_glyph', `字体缺少字形 ${char} (U+${hex})${suffix}，请换字体或短词`, {
            lineIndex: i,
            char,
            codePoint: `U+${hex}`,
            isEmoji: EMOJI_RE.test(char),
          });
        }
      } else if (EMOJI_RE.test(char) && !seenEmoji.has(char)) {
        seenEmoji.add(char);
        const hex = codeHex(char);
        push('emoji', `封面不使用 emoji ${char} (U+${hex})，请改用纯文字`, {
          lineIndex: i,
          char,
          codePoint: `U+${hex}`,
        });
      }
    }
  }

  let bodyPx = null;
  if (expandedPreviewLines.length > 0) {
    const metrics = fontMetrics(font);
    const shapes = expandedPreviewLines.map(l => tolerantOutline(font, l)).filter(Boolean);
    if (shapes.length === 0) {
      if (!issues.some(item => item.code === 'empty')) {
        push('empty', '封面短标题不能为空');
      }
    } else {
      const stackedMeasure = spec.stacked || shapes.length > 1;
      const m = measureScale(metrics, shapes, spec, stackedMeasure);
      bodyPx = Math.round(m.bodyPx);
      if (!Number.isFinite(m.scale) || m.bodyPx < spec.minBodyPx) {
        const widest = expandedPreviewLines[m.widestLineIndex] ?? shapes[m.widestLineIndex].text;
        const msg = spec.stacked
          ? `${layout} 第 ${m.widestLineIndex + 1} 行「${widest}」过长导致缩略图中字号过小（当前约 ${bodyPx} px，低于 ${spec.minBodyPx} px 下限），请精简封面短词或调整断行`
          : `lead 单行过长导致缩略图中字号过小（当前约 ${bodyPx} px，低于 ${spec.minBodyPx} px 下限），请精简封面短词`;
        push('too_small', msg, {
          bodyPx,
          minBodyPx: spec.minBodyPx,
          widestLineIndex: m.widestLineIndex,
          widestLine: widest,
        });
      }
    }
  }

  return {
    panel: layout,
    label: spec.label,
    lines: list,
    ok: issues.length === 0,
    bodyPx,
    minBodyPx: spec.minBodyPx,
    issues,
  };
}

export function validateCover(font, mode, { leadLines = [], secondaryLines = [] }) {
  const pairs = mode === 'sheet' || mode === 'both'
    ? [['lead', leadLines], ['secondary', secondaryLines]]
    : mode === 'lead'
      ? [['lead', leadLines]]
      : [[mode, secondaryLines]];
  const checks = pairs.map(([panel, lines]) => validatePanel(font, panel, lines));
  const issues = checks.flatMap(c => c.issues);
  return { ok: issues.length === 0, checks, issues };
}

export function coverSvg(font, layout, lines, colors, x = 0) {
  if (layout === 'sheet') {
    const leadLines = Array.isArray(lines) ? lines.slice(0, 1) : lines?.lead;
    const secondaryLines = Array.isArray(lines) ? lines.slice(1) : lines?.secondary;
    const lead = coverSvg(font, 'lead', leadLines, colors);
    const secondary = coverSvg(font, 'secondary', secondaryLines, colors, 940);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1340" height="400" viewBox="0 0 1340 400">${lead}${secondary}</svg>`;
  }
  const spec = PANEL_SPECS[layout];
  const stacked = spec.stacked;
  const [artWidth] = spec.artboard;
  const [W, H] = spec.canvas;
  const list = Array.isArray(lines) ? lines : [];
  if (stacked) {
    if (list.length !== 2) throw new Error(`${layout} 需要两行短词，各传一次 --line`);
  } else if (list.length !== 1) {
    throw new Error('lead 仅支持一行短词，只传一次 --lead');
  }
  const metrics = fontMetrics(font);
  const shapes = list.map(line => outline(font, line));
  const { maxWidth, scale, bodyPx, widestLineIndex } = measureScale(metrics, shapes, spec, stacked);
  if (!Number.isFinite(scale) || bodyPx < spec.minBodyPx) {
    const rounded = Math.round(bodyPx);
    const widest = list[widestLineIndex];
    const msg = stacked
      ? `${layout} 第 ${widestLineIndex + 1} 行「${widest}」过长导致缩略图中字号过小（当前约 ${rounded} px，低于 ${spec.minBodyPx} px 下限），请精简封面短词或调整断行`
      : `lead 单行过长导致缩略图中字号过小（当前约 ${rounded} px，低于 ${spec.minBodyPx} px 下限），请精简封面短词`;
    throw new Error(msg);
  }

  const barH = Math.max(14, Math.round(spec.barHRatio * bodyPx));
  const bottomAnchor = CJK_RE.test(shapes[0].text) ? metrics.cjkBottom : metrics.latinBottom;
  const line1OpticalBottom = (Math.min(shapes[0].y2, bottomAnchor) - shapes[0].y) * scale;
  const barTop = Math.round(line1OpticalBottom - 0.72 * barH);
  const barBottom = barTop + barH;

  const baseGap = stacked ? Math.round(spec.gapRatio * bodyPx) : 0;
  const minClear = Math.max(8, Math.round(0.14 * bodyPx));
  const gap = stacked ? Math.max(baseGap, Math.round(barBottom - shapes[0].h * scale) + minClear) : 0;

  const w1 = shapes[0].w * scale;
  const wMax = maxWidth * scale;
  const barW = stacked
    ? Math.round(clamp(Math.max(w1 * 0.96, Math.min(wMax * 0.80, w1 * 1.24)), 0.40 * artWidth, 0.76 * artWidth))
    : Math.round(clamp(w1 < 300 ? Math.min(300, w1 * 1.18) : w1 * 0.97, 0.18 * artWidth, 0.82 * artWidth));

  const lineYs = stacked ? [0, shapes[0].h * scale + gap] : [0];
  const contentTop = Math.min(0, barTop);
  const contentBottom = Math.max(lineYs[shapes.length - 1] + shapes[shapes.length - 1].h * scale, barBottom);
  const top = Math.floor((H - (contentBottom - contentTop)) / 2) - contentTop;

  const letters = shapes.map((p, i) => {
    const lx = (W - p.w * scale) / 2 - p.x * scale;
    const ly = top + lineYs[i] - p.y * scale;
    return `<path fill="${colors.ink}" transform="translate(${lx} ${ly}) scale(${scale})" d="${p.d}"/>`;
  }).join('\n');
  const stops = [0, .25, .5, .75, 1].map(d => `<stop offset="${d}" stop-color="${mix(colors.light, colors.base, d * d * (3 - 2 * d))}"/>`).join('');
  const spotX = artWidth * (stacked ? 0.58 : 0.62);
  return `<svg xmlns="http://www.w3.org/2000/svg" x="${x}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><radialGradient id="spot-${layout}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${W * .5} ${H * .12}) scale(${spotX} ${H * 1.02})">${stops}</radialGradient></defs>
<rect width="${W}" height="${H}" fill="url(#spot-${layout})"/>
<rect x="${Math.floor((W - barW) / 2)}" y="${top + barTop}" width="${barW}" height="${barH}" fill="${colors.bar}"/>
${letters}
</svg>`;
}

// Diagnostic panel renderer: never throws on invalid copy, supports arbitrary line counts,
// missing-glyph boxes, and optional safe-zone / WeChat title-band guides.
export function previewPanelSvg(font, layout, lines, colors, { idSuffix = 'preview', showGuides = false, panelOk = false } = {}) {
  const spec = PANEL_SPECS[layout];
  const [artWidth] = spec.artboard;
  const [W, H] = spec.canvas;
  const list = Array.isArray(lines) ? lines : [];

  const expanded = [];
  for (const line of list) {
    if (typeof line !== 'string' || !line.trim()) continue;
    if (CONTROL_RE.test(line)) {
      const split = line.split(/\r?\n/).filter(s => s.trim().length > 0);
      if (split.length) expanded.push(...split);
    } else {
      expanded.push(line);
    }
  }

  const gradId = `spot-${layout}-${idSuffix}`;
  const stops = [0, .25, .5, .75, 1].map(d => `<stop offset="${d}" stop-color="${mix(colors.light, colors.base, d * d * (3 - 2 * d))}"/>`).join('');
  const spotX = artWidth * (spec.stacked ? 0.58 : 0.62);

  const metrics = fontMetrics(font);
  const shapes = expanded.map(l => tolerantOutline(font, l)).filter(Boolean);

  let contentSvg = '';
  if (shapes.length === 0) {
    const bw = Math.round(artWidth * 0.56), bh = 110;
    const bx = Math.floor((W - bw) / 2), by = Math.floor((H - bh) / 2);
    contentSvg = `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="6" fill="none" stroke="#FF6B6B" stroke-width="2.5" stroke-dasharray="10 6"/>`;
  } else {
    const stackedRender = shapes.length > 1;
    const m = measureScale(metrics, shapes, spec, stackedRender);
    const scale = Math.max(0.008, m.rawSize / 1000);
    const bodyPx = metrics.bodyH * scale;
    const barH = Math.max(4, Math.round(spec.barHRatio * bodyPx));
    const bottomAnchor = CJK_RE.test(shapes[0].text) ? metrics.cjkBottom : metrics.latinBottom;
    const line1OpticalBottom = (Math.min(shapes[0].y2, bottomAnchor) - shapes[0].y) * scale;
    const barTop = Math.round(line1OpticalBottom - 0.72 * barH);
    const barBottom = barTop + barH;

    const baseGap = stackedRender ? Math.round(0.24 * bodyPx) : 0;
    const minClear = Math.max(4, Math.round(0.14 * bodyPx));
    const firstGap = stackedRender ? Math.max(baseGap, Math.round(barBottom - shapes[0].h * scale) + minClear) : 0;
    const lineYs = [0];
    for (let i = 1; i < shapes.length; i++) {
      const prevBottom = lineYs[i - 1] + shapes[i - 1].h * scale;
      lineYs.push(prevBottom + (i === 1 ? firstGap : baseGap));
    }

    const w1 = shapes[0].w * scale;
    const wMax = m.maxWidth * scale;
    const barW = spec.stacked
      ? Math.round(clamp(Math.max(w1 * 0.96, Math.min(wMax * 0.80, w1 * 1.24)), 0.40 * artWidth, 0.76 * artWidth))
      : Math.round(clamp(w1 < 300 ? Math.min(300, w1 * 1.18) : w1 * 0.97, 0.18 * artWidth, 0.82 * artWidth));

    const contentTop = Math.min(0, barTop);
    const contentBottom = Math.max(lineYs[shapes.length - 1] + shapes[shapes.length - 1].h * scale, barBottom);
    const top = Math.floor((H - (contentBottom - contentTop)) / 2) - contentTop;

    const barSvg = `<rect x="${Math.floor((W - barW) / 2)}" y="${top + barTop}" width="${barW}" height="${barH}" fill="${colors.bar}"/>`;
    const letters = shapes.map((p, i) => {
      const lx = (W - p.w * scale) / 2 - p.x * scale;
      const ly = top + lineYs[i] - p.y * scale;
      const glyphPath = p.d
        ? `<path fill="${colors.ink}" transform="translate(${lx} ${ly}) scale(${scale})" d="${p.d}"/>`
        : '';
      const tofu = p.missingBoxes.map(b => {
        const rx = lx + b.x * scale;
        const ry = ly + b.y * scale;
        const rw = b.w * scale;
        const rh = b.h * scale;
        return `<g><rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="#E34935" fill-opacity="0.25" stroke="#FF6B6B" stroke-width="${Math.max(1.5, Math.min(3, bodyPx * 0.04))}" stroke-dasharray="5 3"/><line x1="${rx + 3}" y1="${ry + 3}" x2="${rx + rw - 3}" y2="${ry + rh - 3}" stroke="#FF6B6B" stroke-width="${Math.max(1.2, Math.min(2.5, bodyPx * 0.03))}"/><line x1="${rx + rw - 3}" y1="${ry + 3}" x2="${rx + 3}" y2="${ry + rh - 3}" stroke="#FF6B6B" stroke-width="${Math.max(1.2, Math.min(2.5, bodyPx * 0.03))}"/></g>`;
      }).join('\n');
      return `${glyphPath}${tofu}`;
    }).join('\n');
    contentSvg = `${barSvg}\n${letters}`;
  }

  let guidesSvg = '';
  if (showGuides) {
    const lightBg = isLightHex(colors.light);
    const guideStroke = panelOk ? '#1E8E5A' : (lightBg ? '#D97706' : '#FFB020');
    const cropStroke = lightBg ? '#22262E' : '#FFFFFF';
    if (layout === 'lead') {
      const marginX = Math.round(((1 - spec.maxWRatio) / 2) * W);
      guidesSvg = `
<rect x="${marginX}" y="12" width="${W - marginX * 2}" height="${LEAD_SAFE_CLEARANCE_Y - 16}" fill="none" stroke="${guideStroke}" stroke-opacity="0.72" stroke-width="1.5" stroke-dasharray="8 6"/>
<rect x="0" y="${LEAD_SAFE_CLEARANCE_Y}" width="${W}" height="${H - LEAD_SAFE_CLEARANCE_Y}" fill="#D93829" fill-opacity="0.20"/>
<line x1="0" y1="${LEAD_SAFE_CLEARANCE_Y}" x2="${W}" y2="${LEAD_SAFE_CLEARANCE_Y}" stroke="#E34935" stroke-opacity="0.88" stroke-width="1.5" stroke-dasharray="6 4"/>`;
    } else if (layout === 'secondary') {
      const mx = Math.round(((1 - spec.maxWRatio) / 2) * W);
      const my = Math.round(((1 - spec.maxHRatio) / 2) * H);
      guidesSvg = `<rect x="${mx}" y="${my}" width="${W - mx * 2}" height="${H - my * 2}" fill="none" stroke="${guideStroke}" stroke-opacity="0.75" stroke-width="1.5" stroke-dasharray="8 6"/>`;
    } else if (layout === 'single') {
      const mx = Math.round(((1 - spec.maxWRatio) / 2) * artWidth);
      const my = Math.round(((1 - spec.maxHRatio) / 2) * H);
      guidesSvg = `
<rect x="270" y="0" width="400" height="400" fill="none" stroke="${cropStroke}" stroke-opacity="0.50" stroke-width="1.5" stroke-dasharray="6 4"/>
<rect x="${270 + mx}" y="${my}" width="${artWidth - mx * 2}" height="${H - my * 2}" fill="none" stroke="${guideStroke}" stroke-opacity="0.78" stroke-width="1.5" stroke-dasharray="8 6"/>`;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><radialGradient id="${gradId}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${W * .5} ${H * .12}) scale(${spotX} ${H * 1.02})">${stops}</radialGradient></defs>
<rect width="${W}" height="${H}" fill="url(#${gradId})"/>
${contentSvg}
${guidesSvg}
</svg>`;
}
