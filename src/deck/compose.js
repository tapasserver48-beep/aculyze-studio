'use strict';
/**
 * Deck Designer composer: a brief (+ optional pasted source + optional
 * pre-computed chart slides) → a validated deck spec the renderer can draw.
 *
 * The AI writes the JSON deck spec; it never does arithmetic and never invents
 * figures — numbers come only from the pasted source or from chart slides built
 * from a real spreadsheet (see routes.js). The spec is parsed with the shared
 * structured-output extractor and validated by spec.normalizeDeck, with one
 * corrective retry when the first reply is unusable.
 */
const { extractJson } = require('../services/ai/structured');
const { normalizeDeck, LAYOUTS } = require('./spec');
const { pickTheme, THEME_SLUGS } = require('./themes');

const clamp = (s, n) => String(s || '').trim().slice(0, n);

function deckPrompt({ topic, audience, tone, slideCount, source, theme, hasCharts }) {
  const n = Math.min(Math.max(Number(slideCount) || 8, 3), 20);
  return `You are the Aculyze Deck Designer. Produce a polished slide deck as a JSON specification ONLY — no prose, no code fences.

Brief:
- Topic: ${topic}
- Audience: ${audience || 'a general business audience'}
- Tone: ${tone || 'clear, professional, confident'}
- Target length: about ${n} slides.
${source ? `\nSource material to ground the deck in (use ONLY facts/numbers from here; do not invent any others):\n"""\n${clamp(source, 6000)}\n"""\n` : '\nNo source material was given — keep claims general and do not invent specific numbers, names, dates or quotes.\n'}
Deck JSON shape:
{
  "title": string,
  "slides": [ Slide, ... ]
}
Each Slide has a "layout" and layout-specific fields. Available layouts: ${LAYOUTS.join(', ')}.
- title:      { "layout":"title", "title", "subtitle" }
- section:    { "layout":"section", "title", "subtitle" }        // divider between parts
- content:    { "layout":"content", "title", "bullets": [string] }  // ≤6 bullets, ≤14 words each
- two-column: { "layout":"two-column", "title", "columns":[{ "title", "bullets":[string] }, { "title", "bullets":[string] }] }  // real comparisons only
- cards:      { "layout":"cards", "title", "cards":[{ "title", "body" }] }   // 3–6 short parallel ideas
- agenda:     { "layout":"agenda", "title":"Agenda", "items":[string] }      // ≤8 items
- quote:      { "layout":"quote", "quote", "attribution" }
- closing:    { "layout":"closing", "title", "subtitle", "contact" }
- chart:      { "layout":"chart", "title", "chart":{ "type":"column|bar|line|pie|donut", "categories":[string], "series":[{ "name", "values":[number] }] } }
Add "notes" (speaker notes) to any slide when useful.

Rules:
- First slide MUST be layout "title"; last SHOULD be "closing".
- One idea per slide. Prefer "cards" for parallel concepts, "two-column" for genuine comparisons, "agenda" for agendas.
- ${hasCharts ? 'Chart slides from real data will be appended automatically — do NOT invent your own chart numbers.' : 'Only add a "chart" slide if the source gives real numbers; never fabricate figures.'}
- Keep bullets short. Do not repeat the title in the bullets.
Reply with the JSON object only.`;
}

/**
 * @returns {Promise<{ deck, warnings, theme, outline, tookMs }>}
 */
async function composeDeck({ topic, audience, tone, slideCount, source, theme, extraChartSlides = [], llm, signal = null, onProgress = () => {} }) {
  const t = clamp(topic, 400);
  if (!t) throw new Error('A topic or brief is required.');
  const started = Date.now();
  const themeSlug = THEME_SLUGS.includes(String(theme)) ? theme : pickTheme(`${t} ${audience || ''}`);

  onProgress({ stage: 'plan', text: 'Planning the storyline…' });
  const sys = deckPrompt({ topic: t, audience, tone, slideCount, source, theme: themeSlug, hasCharts: extraChartSlides.length > 0 });
  const messages = [{ role: 'system', content: sys }, { role: 'user', content: `Design the deck about: ${t}` }];

  let parsed = null;
  let lastErr = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    onProgress({ stage: 'draft', text: attempt === 1 ? 'Drafting slides…' : 'Tightening the deck…' });
    let raw = '';
    try {
      const out = await llm.sendMessage({ messages, temperature: 0.5, max_tokens: 2600, thinking: false, timeoutMs: 60000, signal });
      raw = String((out && out.content) || '');
    } catch (err) {
      if (signal && signal.aborted) throw err;
      throw new Error(`The AI model could not draft the deck: ${err.message}`);
    }
    try {
      const obj = extractJson(raw);
      if (obj && Array.isArray(obj.slides) && obj.slides.length >= 2) { parsed = obj; break; }
      lastErr = 'the deck had no slides';
    } catch (err) { lastErr = err.message; }
    if (attempt === 1) {
      messages.push({ role: 'assistant', content: raw.slice(0, 2000) });
      messages.push({ role: 'user', content: `That was not usable (${lastErr}). Reply with ONLY the deck JSON object { "title", "slides": [...] } using the layouts described. No prose.` });
    }
  }
  if (!parsed) parsed = { title: t.slice(0, 120), slides: [{ layout: 'title', title: t.slice(0, 120) }, { layout: 'content', title: 'Overview', bullets: ['Could not generate the deck automatically — edit the slides and try again.'] }] };

  // Append chart slides built from a real spreadsheet (before any closing slide).
  if (extraChartSlides.length) {
    const slides = Array.isArray(parsed.slides) ? parsed.slides : [];
    const closeIdx = slides.findIndex((s) => s && String(s.layout).toLowerCase() === 'closing');
    const at = closeIdx === -1 ? slides.length : closeIdx;
    parsed.slides = [...slides.slice(0, at), ...extraChartSlides, ...slides.slice(at)];
  }

  onProgress({ stage: 'validate', text: 'Checking layout & readability…' });
  const { deck, warnings } = normalizeDeck(parsed, { theme: themeSlug });
  const outline = deck.slides.map((s) => ({ layout: s.layout, title: s.title || (s.layout === 'quote' ? 'Quote' : s.layout === 'title' ? deck.title : '') }));
  onProgress({ stage: 'done', text: 'Deck ready.' });
  return { deck, warnings, theme: deck.theme, outline, tookMs: Date.now() - started };
}

module.exports = { composeDeck, deckPrompt };
