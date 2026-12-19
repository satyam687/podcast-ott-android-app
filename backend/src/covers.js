/**
 * Generates crisp gradient SVG podcast cover artwork served locally
 * so show covers always render cleanly even offline without external URLs.
 */
const SHOW_THEMES = {
  'show-signal': { c1: '#6366f1', c2: '#06b6d4', tag: 'TECH & AI', title: 'Signal &\nNoise', glyph: 'wave' },
  'show-midnight': { c1: '#1e1b4b', c2: '#be123c', tag: 'TRUE CRIME', title: 'Midnight\nLedger', glyph: 'moon' },
  'show-calm': { c1: '#065f46', c2: '#14b8a6', tag: 'WELLNESS', title: 'Quiet\nHours', glyph: 'rings' },
  'show-founders': { c1: '#7c2d12', c2: '#f59e0b', tag: 'BUSINESS', title: 'First 100\nDays', glyph: 'bars' },
};

function escapeXml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderShowCoverSvg(showId, fallbackTitle = 'SoundWave') {
  const theme = SHOW_THEMES[showId] || {
    c1: '#4f46e5',
    c2: '#ec4899',
    tag: 'PODCAST',
    title: fallbackTitle.slice(0, 18),
    glyph: 'wave',
  };
  const lines = theme.title.split('\n');
  const titleSvg = lines
    .map((line, i) => `<text x="36" y="${258 + i * 44}" font-family="system-ui,Segoe UI,sans-serif" font-size="38" font-weight="800" fill="#ffffff" letter-spacing="-0.5">${escapeXml(line)}</text>`)
    .join('');

  let motif = '';
  if (theme.glyph === 'wave') {
    motif = `<path d="M22 125 Q70 70 118 125 T214 125 T310 125 T378 125" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="6" stroke-linecap="round"/>
             <path d="M22 152 Q70 102 118 152 T214 152 T310 152 T378 152" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="4" stroke-linecap="round"/>`;
  } else if (theme.glyph === 'moon') {
    motif = `<circle cx="295" cy="112" r="56" fill="rgba(255,255,255,0.18)"/>
             <circle cx="316" cy="96" r="50" fill="${theme.c1}" opacity="0.65"/>`;
  } else if (theme.glyph === 'rings') {
    motif = `<circle cx="290" cy="118" r="28" fill="none" stroke="rgba(255,255,255,0.26)" stroke-width="3"/>
             <circle cx="290" cy="118" r="54" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="3"/>
             <circle cx="290" cy="118" r="82" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="2"/>`;
  } else {
    motif = `<rect x="242" y="130" width="20" height="58" rx="6" fill="rgba(255,255,255,0.22)"/>
             <rect x="274" y="102" width="20" height="86" rx="6" fill="rgba(255,255,255,0.3)"/>
             <rect x="306" y="72" width="20" height="116" rx="6" fill="rgba(255,255,255,0.38)"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 360" width="360" height="360">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${theme.c1}"/>
        <stop offset="100%" stop-color="${theme.c2}"/>
      </linearGradient>
    </defs>
    <rect width="360" height="360" rx="28" fill="url(#g)"/>
    ${motif}
    <rect x="36" y="36" width="122" height="28" rx="14" fill="rgba(255,255,255,0.18)"/>
    <text x="97" y="54" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="11" font-weight="700" fill="#ffffff" letter-spacing="1.4">${escapeXml(theme.tag)}</text>
    ${titleSvg}
    <text x="36" y="334" font-family="system-ui,Segoe UI,sans-serif" font-size="12" font-weight="600" fill="rgba(255,255,255,0.75)" letter-spacing="1">SOUNDWAVE ORIGINALS</text>
  </svg>`;
}
