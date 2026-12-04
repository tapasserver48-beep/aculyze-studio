'use strict';
/**
 * Deck Designer themes.
 *
 * Palettes, fonts and sizes are ported from the MIT-licensed
 * powerpoint-deck-designer skill (assets/themes.json, © Ferran Chopo). The
 * rendering is reimplemented from scratch in Node (pptxgenjs) — no skill code
 * is copied; only the design system (colour/typography choices) is reused.
 *
 * pptxgenjs wants hex colours WITHOUT the leading '#', so palette values are
 * stored stripped; `swatch()` re-adds it for the web UI.
 */

const strip = (c) => String(c || '').replace('#', '').toUpperCase();

const RAW = [
  { slug: 'executive-blue', name: 'Executive Blue',
    colors: { background: '#FFFFFF', surface: '#F4F6FA', primary: '#1F3A68', secondary: '#5B7BB0', accent: '#F2A900', text: '#1B1B1B', muted: '#6E7480' },
    fonts: { heading: 'Calibri', body: 'Calibri' }, sizes: { title: 40, subtitle: 22, heading: 28, body: 18, caption: 11 } },
  { slug: 'modern-slate', name: 'Modern Slate',
    colors: { background: '#0F172A', surface: '#1E293B', primary: '#38BDF8', secondary: '#94A3B8', accent: '#F472B6', text: '#F8FAFC', muted: '#94A3B8' },
    fonts: { heading: 'Verdana', body: 'Verdana' }, sizes: { title: 42, subtitle: 22, heading: 28, body: 18, caption: 11 } },
  { slug: 'sustain-green', name: 'Sustain Green',
    colors: { background: '#FBFDF9', surface: '#EAF3E4', primary: '#2E7D32', secondary: '#66BB6A', accent: '#F9A825', text: '#1B2A17', muted: '#6B7A67' },
    fonts: { heading: 'Georgia', body: 'Calibri' }, sizes: { title: 40, subtitle: 22, heading: 28, body: 18, caption: 11 } },
  { slug: 'vibrant-pitch', name: 'Vibrant Pitch',
    colors: { background: '#FFFFFF', surface: '#FFF3E6', primary: '#E64A19', secondary: '#455A64', accent: '#00838F', text: '#212121', muted: '#78909C' },
    fonts: { heading: 'Trebuchet MS', body: 'Calibri' }, sizes: { title: 44, subtitle: 22, heading: 30, body: 18, caption: 11 } },
  { slug: 'minimal-mono', name: 'Minimal Mono',
    colors: { background: '#FFFFFF', surface: '#F2F2F2', primary: '#111111', secondary: '#555555', accent: '#0066FF', text: '#111111', muted: '#888888' },
    fonts: { heading: 'Arial', body: 'Arial' }, sizes: { title: 40, subtitle: 22, heading: 26, body: 18, caption: 11 } },
];

/** Relative luminance of a #RRGGBB colour (0 dark … 1 light). */
function luminance(hex) {
  const n = strip(hex);
  const r = parseInt(n.slice(0, 2), 16) / 255;
  const g = parseInt(n.slice(2, 4), 16) / 255;
  const b = parseInt(n.slice(4, 6), 16) / 255;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const THEMES = {};
for (const t of RAW) {
  THEMES[t.slug] = {
    slug: t.slug,
    name: t.name,
    colors: Object.fromEntries(Object.entries(t.colors).map(([k, v]) => [k, strip(v)])),
    fonts: t.fonts,
    sizes: t.sizes,
    isDark: luminance(t.colors.background) < 0.5,
  };
}

const DEFAULT_THEME = 'executive-blue';
const THEME_SLUGS = Object.keys(THEMES);

function getTheme(slug) {
  return THEMES[slug] || THEMES[DEFAULT_THEME];
}

/** Ordered palette for colour-coding chart series/slices. */
function chartPalette(theme) {
  const c = theme.colors;
  return [c.primary, c.secondary, c.accent, c.muted, c.text].filter(Boolean);
}

/** Theme list for the web UI, colours with '#'. */
function listThemes() {
  return THEME_SLUGS.map((slug) => {
    const t = THEMES[slug];
    return {
      slug,
      name: t.name,
      isDark: t.isDark,
      background: `#${t.colors.background}`,
      primary: `#${t.colors.primary}`,
      secondary: `#${t.colors.secondary}`,
      accent: `#${t.colors.accent}`,
      text: `#${t.colors.text}`,
    };
  });
}

/** Heuristic theme choice from the topic text (mirrors the skill's guidance). */
function pickTheme(text) {
  const s = String(text || '').toLowerCase();
  if (/\b(sustainab|environment|green|climate|carbon|renewable|eco)\b/.test(s)) return 'sustain-green';
  if (/\b(launch|product|tech|app|platform|ai|startup pitch|demo|release)\b/.test(s)) return 'modern-slate';
  if (/\b(startup|pitch|investor|seed|founder|vision|disrupt|bold)\b/.test(s)) return 'vibrant-pitch';
  if (/\b(minimal|editorial|clean|simple|monochrome|typography)\b/.test(s)) return 'minimal-mono';
  return 'executive-blue'; // corporate / executive default
}

module.exports = { THEMES, THEME_SLUGS, DEFAULT_THEME, getTheme, chartPalette, listThemes, pickTheme, luminance };
