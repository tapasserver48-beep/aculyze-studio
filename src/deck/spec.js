'use strict';
/**
 * Deck specification: the JSON shape the AI produces and the renderer consumes,
 * plus normalisation + quality checks. Shape ported from the MIT-licensed
 * powerpoint-deck-designer skill (references/input_schema.md).
 *
 *   { title, author?, date?, theme?, slides: Slide[] }
 *
 * normalizeDeck() clamps text, fixes layout-specific fields, and returns
 * human-readable `warnings` (too many bullets, overlong lines, bad chart data)
 * so the composer can tighten a slide instead of rendering something unreadable.
 */

const { THEME_SLUGS, DEFAULT_THEME, pickTheme } = require('./themes');

const LAYOUTS = ['title', 'section', 'content', 'two-column', 'cards', 'agenda', 'quote', 'closing', 'chart'];
const CHART_TYPES = ['bar', 'column', 'line', 'pie', 'donut'];

const MAX = { title: 120, subtitle: 240, bullet: 200, body: 1200, cards: 6, agenda: 8, bullets: 7, cardWords: 160, items: 12 };

const str = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 100000);
const arr = (v) => (Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]));
const wordCount = (s) => (String(s || '').trim().match(/\S+/g) || []).length;

function normBullets(raw, warnings, where) {
  let bullets = arr(raw).map((b) => str(b, MAX.bullet)).filter(Boolean);
  if (bullets.length > MAX.bullets) { warnings.push(`${where}: ${bullets.length} bullets — trimmed to ${MAX.bullets} (keep ≤6).`); bullets = bullets.slice(0, MAX.bullets); }
  for (const b of bullets) if (wordCount(b) > 18) warnings.push(`${where}: a bullet is ${wordCount(b)} words — aim for ≤14.`);
  return bullets;
}

function normColumn(col, warnings, where) {
  const c = col && typeof col === 'object' ? col : {};
  const out = { title: str(c.title, MAX.title) };
  if (c.bullets !== undefined && arr(c.bullets).length) out.bullets = normBullets(c.bullets, warnings, where);
  else out.body = str(c.body, MAX.body);
  return out;
}

function normChart(raw, warnings, where) {
  const c = raw && typeof raw === 'object' ? raw : {};
  let type = String(c.type || 'column').toLowerCase();
  if (!CHART_TYPES.includes(type)) { warnings.push(`${where}: unknown chart type "${c.type}" → column.`); type = 'column'; }
  const categories = arr(c.categories).map((x) => str(x, 60)).filter(Boolean);
  let series = arr(c.series)
    .map((s) => ({
      name: str((s && s.name) || 'Series', 60),
      values: arr(s && s.values).map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)),
    }))
    .filter((s) => s.values.length);
  if (!categories.length || !series.length) warnings.push(`${where}: chart needs categories and at least one series.`);
  // Each series must line up with the categories.
  for (const s of series) {
    if (s.values.length < categories.length) s.values = s.values.concat(Array(categories.length - s.values.length).fill(0));
    else if (s.values.length > categories.length) s.values = s.values.slice(0, categories.length);
  }
  if ((type === 'pie' || type === 'donut') && series.length > 1) { warnings.push(`${where}: ${type} shows one series — using the first.`); series = series.slice(0, 1); }
  const stacked = c.stacked === true ? true : (c.stacked === '100' || c.stacked === 'percent' ? '100' : false);
  return {
    type, categories, series, stacked,
    show_legend: c.show_legend !== false,
    show_data_labels: c.show_data_labels !== false,
  };
}

function normalizeSlide(raw, warnings, i) {
  const s = raw && typeof raw === 'object' ? raw : {};
  let layout = String(s.layout || '').toLowerCase().replace(/\s+/g, '-');
  if (layout === 'two_column' || layout === 'twocolumn' || layout === 'columns') layout = 'two-column';
  if (!LAYOUTS.includes(layout)) { if (s.chart) layout = 'chart'; else if (s.cards) layout = 'cards'; else if (s.items) layout = 'agenda'; else if (s.quote) layout = 'quote'; else layout = 'content'; }
  const where = `Slide ${i + 1} (${layout})`;
  const out = { layout };
  if (s.title !== undefined) out.title = str(s.title, MAX.title);
  if (s.subtitle) out.subtitle = str(s.subtitle, MAX.subtitle);
  if (s.notes) out.notes = str(s.notes, 2000);

  if (layout === 'title' || layout === 'closing') {
    if (s.author) out.author = str(s.author, 120);
    if (s.date) out.date = str(s.date, 60);
    if (s.contact) out.contact = str(s.contact, 200);
  } else if (layout === 'section') {
    // title + subtitle only
  } else if (layout === 'content') {
    if (arr(s.bullets).length) out.bullets = normBullets(s.bullets, warnings, where);
    else out.body = str(s.body, MAX.body);
  } else if (layout === 'two-column') {
    const cols = arr(s.columns).slice(0, 2);
    while (cols.length < 2) cols.push({});
    out.columns = cols.map((c) => normColumn(c, warnings, where));
  } else if (layout === 'cards') {
    let cards = arr(s.cards).map((c) => ({ title: str(c && c.title, 80), body: str(c && c.body, MAX.cardWords) })).filter((c) => c.title || c.body);
    if (cards.length > MAX.cards) { warnings.push(`${where}: ${cards.length} cards — trimmed to ${MAX.cards}.`); cards = cards.slice(0, MAX.cards); }
    out.cards = cards;
  } else if (layout === 'agenda') {
    let items = arr(s.items).map((x) => str(x, 120)).filter(Boolean);
    if (items.length > MAX.agenda) { warnings.push(`${where}: ${items.length} agenda items — keep ≤${MAX.agenda}; trimmed.`); items = items.slice(0, MAX.agenda); }
    out.items = items;
  } else if (layout === 'quote') {
    out.quote = str(s.quote, 500);
    out.attribution = str(s.attribution, 120);
  } else if (layout === 'chart') {
    out.chart = normChart(s.chart || s, warnings, where);
  }
  return out;
}

/**
 * Normalise + validate a raw deck spec.
 * @returns {{ deck: object, warnings: string[] }}
 */
function normalizeDeck(raw, { theme } = {}) {
  const warnings = [];
  const d = raw && typeof raw === 'object' ? raw : {};
  const title = str(d.title, MAX.title) || 'Untitled deck';
  let slug = String(theme || d.theme || '').toLowerCase();
  if (!THEME_SLUGS.includes(slug)) slug = pickTheme(`${title} ${JSON.stringify(d.slides || '').slice(0, 500)}`) || DEFAULT_THEME;

  let slides = arr(d.slides).map((s, i) => normalizeSlide(s, warnings, i));
  // Guarantee an opening title slide.
  if (!slides.length || slides[0].layout !== 'title') {
    slides.unshift({ layout: 'title', title, subtitle: str(d.subtitle, MAX.subtitle) || undefined, author: str(d.author, 120) || undefined, date: str(d.date, 60) || undefined });
  }
  if (slides.length > 60) { warnings.push(`Deck has ${slides.length} slides — trimmed to 60.`); slides = slides.slice(0, 60); }

  return {
    deck: { title, author: str(d.author, 120) || undefined, date: str(d.date, 60) || undefined, theme: slug, slides },
    warnings,
  };
}

module.exports = { LAYOUTS, CHART_TYPES, normalizeDeck, normalizeSlide, normChart, wordCount };
