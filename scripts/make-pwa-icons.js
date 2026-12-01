// Renders the Aculyze app icon SVG to PNGs via Playwright (no native deps).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// pad = safe-zone fraction (maskable needs ~0.2). mark scales with the inner box.
function iconSvg({ size = 512, pad = 0, bg = true }) {
  const r = Math.round(size * 0.22);
  const inner = size * (1 - pad * 2);
  const cx = size / 2;
  const off = pad * size;
  // A clean 4-point AI "spark" + a small orbiting dot, in white.
  const s = inner;
  const g = (k) => off + s * k;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4f46e5"/><stop offset="0.55" stop-color="#6d4be0"/><stop offset="1" stop-color="#7c3aed"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.3" cy="0.25" r="0.9">
      <stop offset="0" stop-color="#a5b4fc" stop-opacity="0.55"/><stop offset="0.6" stop-color="#a5b4fc" stop-opacity="0"/>
    </radialGradient>
  </defs>
  ${bg ? `<rect width="${size}" height="${size}" rx="${r}" fill="url(#bg)"/><rect width="${size}" height="${size}" rx="${r}" fill="url(#glow)"/>` : ''}
  <path d="M ${cx} ${g(0.16)}
           C ${cx + s * 0.06} ${g(0.40)}, ${g(0.60)} ${cx - off + 0} , ${g(0.84)} ${cx}
           C ${g(0.60)} ${cx + off * 0 + s * 0.06}, ${cx + s * 0.06} ${g(0.84)}, ${cx} ${g(0.84)}
           C ${cx - s * 0.06} ${g(0.84)}, ${g(0.40)} ${cx + s * 0.06}, ${g(0.16)} ${cx}
           C ${g(0.40)} ${cx - s * 0.06}, ${cx - s * 0.06} ${g(0.40)}, ${cx} ${g(0.16)} Z"
        fill="#ffffff"/>
  <circle cx="${g(0.78)}" cy="${g(0.26)}" r="${s * 0.055}" fill="#ffffff"/>
</svg>`;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const out = path.join(__dirname, '..', 'public', 'icons');
  const jobs = [
    { name: 'icon-192.png', size: 192, pad: 0 },
    { name: 'icon-512.png', size: 512, pad: 0 },
    { name: 'maskable-192.png', size: 192, pad: 0.18 },
    { name: 'maskable-512.png', size: 512, pad: 0.18 },
    { name: 'apple-touch-icon.png', size: 180, pad: 0.06 },
  ];
  for (const j of jobs) {
    const svg = iconSvg(j);
    await page.setViewportSize({ width: j.size, height: j.size });
    await page.setContent(`<!doctype html><html><body style="margin:0">${svg}</body></html>`);
    await page.waitForTimeout(60);
    const buf = await page.locator('svg').screenshot({ omitBackground: !j.bg });
    fs.writeFileSync(path.join(out, j.name), buf);
    console.log('wrote', j.name, buf.length, 'bytes');
  }
  // Also a favicon.
  fs.writeFileSync(path.join(__dirname, '..', 'public', 'favicon.svg'), iconSvg({ size: 64, pad: 0 }));
  await browser.close();
})();
