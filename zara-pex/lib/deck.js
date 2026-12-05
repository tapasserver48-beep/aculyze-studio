// Turn a prompt into a slide-deck spec using the model, for PPTX rendering.
import { chat } from './nvidia';

function extractJson(raw) {
  const s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

// Recover a deck from possibly-truncated JSON by collecting every COMPLETE
// slide object in the "slides" array and ignoring a cut-off trailing one.
function repairDeck(raw) {
  const s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '');
  const titleM = s.match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const title = titleM ? titleM[1] : 'Presentation';
  const arrAt = s.indexOf('"slides"');
  if (arrAt < 0) return null;
  const after = s.slice(s.indexOf('[', arrAt) + 1);
  const slides = [];
  let depth = 0, cur = '', inStr = false, esc = false;
  for (const ch of after) {
    if (inStr) { cur += ch; if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; cur += ch; continue; }
    if (ch === '{') { depth++; cur += ch; continue; }
    if (ch === '}') { depth--; cur += ch; if (depth === 0) { try { slides.push(JSON.parse(cur.trim())); } catch {} cur = ''; } continue; }
    if (depth === 0 && ch === ']') break;
    if (depth > 0) cur += ch;
  }
  return slides.length ? { title, slides } : null;
}

export async function composeDeck(prompt, { signal } = {}) {
  const sys = `You are a presentation designer. Turn the user's topic into a slide deck as JSON ONLY (no prose, no code fences):
{"title":"Deck title","slides":[
  {"layout":"title","title":"...","subtitle":"..."},
  {"layout":"content","title":"Slide title","bullets":["short point","short point"]},
  {"layout":"section","title":"Part name"},
  {"layout":"closing","title":"Thank you","subtitle":"..."}
]}
Rules: 6-12 slides. First slide layout "title", last "closing". Use "content" (3-6 bullets, each under 14 words) for most; "section" to divide parts. Be specific; do not invent numbers you weren't given.`;
  let out = '';
  try { out = await chat({ messages: [{ role: 'system', content: sys }, { role: 'user', content: `Make a deck about: ${prompt}` }], temperature: 0.5, maxTokens: 4000, thinking: false, signal }); }
  catch (e) { throw new Error(`The model could not design the deck: ${e.message}`); }

  let spec = extractJson(out);
  if (!spec || !Array.isArray(spec.slides) || !spec.slides.length) spec = repairDeck(out); // tolerate truncation
  if (!spec || !Array.isArray(spec.slides) || !spec.slides.length) {
    spec = { title: String(prompt).slice(0, 80), slides: [{ layout: 'title', title: String(prompt).slice(0, 80) }, { layout: 'content', title: 'Overview', bullets: ['Could not generate this deck automatically — try rephrasing.'] }] };
  }
  spec.title = String(spec.title || prompt).slice(0, 120);
  spec.slides = spec.slides.slice(0, 20).map((s) => ({
    layout: String(s.layout || 'content').toLowerCase(),
    title: String(s.title || '').slice(0, 120),
    subtitle: s.subtitle ? String(s.subtitle).slice(0, 200) : undefined,
    bullets: Array.isArray(s.bullets) ? s.bullets.slice(0, 7).map((x) => String(x).slice(0, 200)).filter(Boolean) : undefined,
    body: s.body ? String(s.body).slice(0, 800) : undefined,
  }));
  if (spec.slides[0].layout !== 'title') spec.slides.unshift({ layout: 'title', title: spec.title });
  const outline = spec.slides.map((s) => ({ layout: s.layout, title: s.title || (s.layout === 'title' ? spec.title : '') }));
  return { spec, outline };
}
