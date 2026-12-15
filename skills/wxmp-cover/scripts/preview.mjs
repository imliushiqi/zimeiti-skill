import { previewPanelSvg } from './layout.mjs';

const MODE_LABELS = {
  sheet: 'sheet (头条+次条拼接)',
  both: 'both (头条+次条两张)',
  lead: 'lead (仅头条)',
  secondary: 'secondary (仅次条)',
  single: 'single (居中裁方单图)',
};

const NO_LINE_START = new Set([...'），。、；：！？)」》】.,;:!?']);

function sanitizeText(uiFont, raw) {
  const hasTofu = Boolean(uiFont.charToGlyphIndex('□'));
  let out = '';
  for (const ch of String(raw ?? '')) {
    if (ch === '\n' || ch === '\r') {
      out += '↵';
    } else if (/[\u0000-\u001f\u007f-\u009f]/u.test(ch)) {
      out += `[U+${ch.codePointAt(0).toString(16).toUpperCase()}]`;
    } else if (uiFont.charToGlyphIndex(ch)) {
      out += ch;
    } else {
      out += hasTofu ? '□' : `[U+${ch.codePointAt(0).toString(16).toUpperCase()}]`;
    }
  }
  return out;
}

function uiWidth(uiFont, text, size) {
  const safe = sanitizeText(uiFont, text);
  return safe ? uiFont.getAdvanceWidth(safe, size) : 0;
}

function uiText(uiFont, text, x, y, size, fill) {
  const safe = sanitizeText(uiFont, text);
  if (!safe) return '';
  const d = uiFont.getPath(safe, x, y, size).toPathData(2);
  return d ? `<path fill="${fill}" d="${d}"/>` : '';
}

function wrapText(uiFont, text, size, maxWidth) {
  const safe = sanitizeText(uiFont, text);
  const lines = [];
  let current = '';
  for (const ch of safe) {
    const candidate = current + ch;
    if (current && uiFont.getAdvanceWidth(candidate, size) > maxWidth) {
      if (NO_LINE_START.has(ch) && current.length > 1) {
        const chars = [...current];
        const last = chars.pop();
        lines.push(chars.join(''));
        current = last + ch;
      } else {
        lines.push(current);
        current = ch;
      }
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function statusPill(uiFont, text, x, y, bg, fg = '#FFFFFF', size = 14) {
  const padX = 12;
  const h = 26;
  const w = Math.ceil(uiWidth(uiFont, text, size) + padX * 2);
  return {
    w,
    h,
    svg: `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="13" fill="${bg}"/>${uiText(uiFont, text, x + padX, y + 18, size, fg)}`,
  };
}

function panelHeader(uiFont, check, x, y) {
  const dims = check.panel === 'secondary' ? '400×400' : '940×400';
  const title = check.panel === 'single'
    ? `${check.label} (${dims} · 虚线为中央 400×400 裁方区)`
    : `${check.label} (${dims})`;
  const titleSvg = uiText(uiFont, title, x, y + 17, 16, '#E6EAF2');
  const titleW = uiWidth(uiFont, title, 16);
  const badge = statusPill(
    uiFont,
    check.ok ? '合格' : '不合格',
    Math.round(x + titleW + 12),
    y - 2,
    check.ok ? '#1E8E5A' : '#D93829',
    '#FFFFFF',
    13,
  );
  const metricText = check.bodyPx !== null
    ? `字号约 ${check.bodyPx} px（下限 ${check.minBodyPx} px）`
    : `字号未测量（下限 ${check.minBodyPx} px）`;
  const metricColor = check.bodyPx !== null && check.bodyPx < check.minBodyPx ? '#FF8B7B' : '#9AA3B2';
  const metricSvg = uiText(uiFont, metricText, Math.round(x + titleW + 12 + badge.w + 14), y + 17, 14, metricColor);
  return `${titleSvg}${badge.svg}${metricSvg}`;
}

function wechatLeadCard(uiFont, leadPanelSvg, x, y, idPrefix) {
  const w = 370, h = 157;
  const scale = w / 940;
  const clipId = `clip-lead-${idPrefix}`;
  const scrimId = `scrim-lead-${idPrefix}`;
  return `<defs>
<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/></clipPath>
<linearGradient id="${scrimId}" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0" stop-color="#000000" stop-opacity="0"/>
  <stop offset="0.55" stop-color="#000000" stop-opacity="0.06"/>
  <stop offset="1" stop-color="#000000" stop-opacity="0.72"/>
</linearGradient>
</defs>
<g clip-path="url(#${clipId})">
  <g transform="translate(${x} ${y}) scale(${scale})">${leadPanelSvg}</g>
  <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${scrimId})"/>
  ${uiText(uiFont, '微信多图文底部悬浮标题示意区（两行）', x + 14, y + 126, 13, '#F4F6FA')}
  ${uiText(uiFont, '观察封面大字在 370×157 尺寸下的清晰度', x + 14, y + 146, 13, '#D0D6E0')}
</g>
<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="none" stroke="#343A46" stroke-width="1"/>`;
}

function wechatSecondaryRow(uiFont, squarePanelSvg, x, y, width, idPrefix, { cropFromSingle = false } = {}) {
  const h = 82;
  const thumb = 56;
  const tx = x + width - 14 - thumb;
  const ty = y + Math.floor((h - thumb) / 2);
  const clipId = `clip-sec-${idPrefix}`;
  const scale = thumb / 400;
  const translateX = cropFromSingle ? tx - 270 * scale : tx;
  return `<defs>
<clipPath id="${clipId}"><rect x="${tx}" y="${ty}" width="${thumb}" height="${thumb}" rx="4"/></clipPath>
</defs>
<rect x="${x}" y="${y}" width="${width}" height="${h}" rx="8" fill="#1F232A" stroke="#343A46" stroke-width="1"/>
${uiText(uiFont, '微信次条实际 56×56 缩略图', x + 14, y + 34, 13, '#D8DEE9')}
${uiText(uiFont, '请确认缩略尺寸下仍清晰易读', x + 14, y + 56, 12, '#8F98A8')}
<g clip-path="url(#${clipId})">
  <g transform="translate(${translateX} ${ty}) scale(${scale})">${squarePanelSvg}</g>
</g>
<rect x="${tx}" y="${ty}" width="${thumb}" height="${thumb}" rx="4" fill="none" stroke="#3E4554" stroke-width="1"/>`;
}

function issueBox(uiFont, issues, x, y, width, minHeight) {
  const padX = 18;
  const padY = 18;
  const titleH = 26;
  const lineH = 24;
  const itemGap = 8;
  const textMaxW = width - padX * 2 - 22;

  const renderedBlocks = issues.map(issue => {
    const label = issue.panel === 'lead' ? '头条' : issue.panel === 'secondary' ? '次条' : '单图';
    const body = String(issue.message ?? '').replace(/^(?:lead|secondary|single)\s+/u, '');
    const full = `[${label}] ${body}`;
    return wrapText(uiFont, full, 14, textMaxW);
  });

  const totalTextLines = renderedBlocks.reduce((sum, lines) => sum + lines.length, 0);
  const contentH = padY * 2 + titleH + totalTextLines * lineH + Math.max(0, renderedBlocks.length - 1) * itemGap + 6;
  const boxH = Math.max(minHeight, contentH);

  let cursorY = y + padY + titleH + 14;
  const itemsSvg = renderedBlocks.map(lines => {
    const bullet = `<circle cx="${x + padX + 5}" cy="${cursorY - 5}" r="3.5" fill="#FF6B6B"/>`;
    const linesSvg = lines.map((ln, idx) => {
      const s = uiText(uiFont, ln, x + padX + 18, cursorY + idx * lineH, 14, '#F1F4F9');
      return s;
    }).join('\n');
    cursorY += lines.length * lineH + itemGap;
    return `${bullet}\n${linesSvg}`;
  }).join('\n');

  const headerText = `排版问题说明（共 ${issues.length} 项）`;
  const svg = `<rect x="${x}" y="${y}" width="${width}" height="${boxH}" rx="8" fill="#1C2027" stroke="#4A2629" stroke-width="1.5"/>
${uiText(uiFont, headerText, x + padX, y + padY + 14, 15, '#FF8B7B')}
${itemsSvg}`;

  return { h: boxH, svg };
}

export function diagnosticPreviewSvg({ font, uiFont, mode, theme, colors, checks, issues }) {
  const pad = 24;
  const headerH = 56;
  const badge = statusPill(uiFont, '排版检查未通过 · 预览图', pad, 16, '#D93829', '#FFFFFF', 14);
  const meta = `模式: ${MODE_LABELS[mode] ?? mode} · 主题: ${theme}`;
  const headerSvg = `${badge.svg}${uiText(uiFont, meta, pad + badge.w + 16, 34, 14, '#9AA3B2')}`;

  const byPanel = Object.fromEntries(checks.map(c => [c.panel, c]));
  let totalW = 988;
  let totalH = 780;
  let bodySvg = '';

  if (mode === 'sheet' || mode === 'both') {
    const leadCheck = byPanel.lead;
    const secCheck = byPanel.secondary;
    totalW = pad + 940 + 24 + 400 + pad; // 1412
    const leadMain = previewPanelSvg(font, 'lead', leadCheck.lines, colors, {
      idSuffix: 'main',
      showGuides: !leadCheck.ok,
      panelOk: leadCheck.ok,
    });
    const secMain = previewPanelSvg(font, 'secondary', secCheck.lines, colors, {
      idSuffix: 'main',
      showGuides: !secCheck.ok,
      panelOk: secCheck.ok,
    });
    const leadCardPanel = previewPanelSvg(font, 'lead', leadCheck.lines, colors, {
      idSuffix: 'card',
      showGuides: false,
    });
    const secThumbPanel = previewPanelSvg(font, 'secondary', secCheck.lines, colors, {
      idSuffix: 'thumb',
      showGuides: false,
    });

    const panelY = headerH + 46;
    const row2Y = panelY + 400 + 36;
    const cardY = row2Y + 26;
    const leadStroke = leadCheck.ok ? '#1E8E5A' : '#D93829';
    const secStroke = secCheck.ok ? '#1E8E5A' : '#D93829';
    const issuePanel = issueBox(uiFont, issues, pad + 370 + 28, cardY, totalW - pad * 2 - 370 - 28, 251);
    totalH = cardY + Math.max(251, issuePanel.h) + pad;

    bodySvg = `
${panelHeader(uiFont, leadCheck, pad, headerH + 14)}
<g transform="translate(${pad} ${panelY})">${leadMain}</g>
<rect x="${pad}" y="${panelY}" width="940" height="400" fill="none" stroke="${leadStroke}" stroke-width="2"/>

${panelHeader(uiFont, secCheck, pad + 964, headerH + 14)}
<g transform="translate(${pad + 964} ${panelY})">${secMain}</g>
<rect x="${pad + 964}" y="${panelY}" width="400" height="400" fill="none" stroke="${secStroke}" stroke-width="2"/>

${uiText(uiFont, '微信多图文卡片实际尺寸预览（370×157 + 56×56）', pad, row2Y + 14, 15, '#C8D0DC')}
${wechatLeadCard(uiFont, leadCardPanel, pad, cardY, 'sheet')}
${wechatSecondaryRow(uiFont, secThumbPanel, pad, cardY + 169, 370, 'sheet')}

${issuePanel.svg}`;
  } else if (mode === 'lead') {
    const leadCheck = byPanel.lead;
    totalW = pad + 940 + pad; // 988
    const leadMain = previewPanelSvg(font, 'lead', leadCheck.lines, colors, {
      idSuffix: 'main',
      showGuides: true,
      panelOk: leadCheck.ok,
    });
    const leadCardPanel = previewPanelSvg(font, 'lead', leadCheck.lines, colors, {
      idSuffix: 'card',
      showGuides: false,
    });

    const panelY = headerH + 46;
    const row2Y = panelY + 400 + 36;
    const cardY = row2Y + 26;
    const issuePanel = issueBox(uiFont, issues, pad + 370 + 24, cardY, totalW - pad * 2 - 370 - 24, 157);
    totalH = cardY + Math.max(157, issuePanel.h) + pad;

    bodySvg = `
${panelHeader(uiFont, leadCheck, pad, headerH + 14)}
<g transform="translate(${pad} ${panelY})">${leadMain}</g>
<rect x="${pad}" y="${panelY}" width="940" height="400" fill="none" stroke="#D93829" stroke-width="2"/>

${uiText(uiFont, '微信头条卡片实际尺寸预览（370×157）', pad, row2Y + 14, 15, '#C8D0DC')}
${wechatLeadCard(uiFont, leadCardPanel, pad, cardY, 'lead')}
${issuePanel.svg}`;
  } else if (mode === 'secondary') {
    const secCheck = byPanel.secondary;
    totalW = pad + 400 + 28 + 440 + pad; // 916
    const secMain = previewPanelSvg(font, 'secondary', secCheck.lines, colors, {
      idSuffix: 'main',
      showGuides: true,
      panelOk: secCheck.ok,
    });
    const secThumbPanel = previewPanelSvg(font, 'secondary', secCheck.lines, colors, {
      idSuffix: 'thumb',
      showGuides: false,
    });

    const panelY = headerH + 46;
    const rightX = pad + 428;
    const issuePanel = issueBox(uiFont, issues, rightX, panelY + 104, 440, 296);
    totalH = Math.max(panelY + 400, panelY + 104 + issuePanel.h) + pad;

    bodySvg = `
${panelHeader(uiFont, secCheck, pad, headerH + 14)}
<g transform="translate(${pad} ${panelY})">${secMain}</g>
<rect x="${pad}" y="${panelY}" width="400" height="400" fill="none" stroke="#D93829" stroke-width="2"/>

${uiText(uiFont, '微信次条卡片实际缩略图（56×56）', rightX, headerH + 31, 15, '#C8D0DC')}
${wechatSecondaryRow(uiFont, secThumbPanel, rightX, panelY, 440, 'secondary')}
${issuePanel.svg}`;
  } else {
    // single
    const singleCheck = byPanel.single;
    totalW = pad + 940 + pad; // 988
    const singleMain = previewPanelSvg(font, 'single', singleCheck.lines, colors, {
      idSuffix: 'main',
      showGuides: true,
      panelOk: singleCheck.ok,
    });
    const singleCardPanel = previewPanelSvg(font, 'single', singleCheck.lines, colors, {
      idSuffix: 'card',
      showGuides: false,
    });
    const singleThumbPanel = previewPanelSvg(font, 'single', singleCheck.lines, colors, {
      idSuffix: 'thumb',
      showGuides: false,
    });

    const panelY = headerH + 46;
    const row2Y = panelY + 400 + 36;
    const cardY = row2Y + 26;
    const issuePanel = issueBox(uiFont, issues, pad + 370 + 24, cardY, totalW - pad * 2 - 370 - 24, 251);
    totalH = cardY + Math.max(251, issuePanel.h) + pad;

    bodySvg = `
${panelHeader(uiFont, singleCheck, pad, headerH + 14)}
<g transform="translate(${pad} ${panelY})">${singleMain}</g>
<rect x="${pad}" y="${panelY}" width="940" height="400" fill="none" stroke="#D93829" stroke-width="2"/>

${uiText(uiFont, '微信横版与居中裁方实际预览（370×157 / 56×56）', pad, row2Y + 14, 15, '#C8D0DC')}
${wechatLeadCard(uiFont, singleCardPanel, pad, cardY, 'single')}
${wechatSecondaryRow(uiFont, singleThumbPanel, pad, cardY + 169, 370, 'single', { cropFromSingle: true })}
${issuePanel.svg}`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">
<rect width="${totalW}" height="${totalH}" fill="#14161A"/>
${headerSvg}
<line x1="${pad}" y1="${headerH}" x2="${totalW - pad}" y2="${headerH}" stroke="#262A33" stroke-width="1"/>
${bodySvg}
</svg>`;
}
