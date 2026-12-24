/**
 * The AI line (plan: docs/plan-lead-engine.md, part B, stage 2b): one short sentence per lead
 * that helps the employee open the call: what the business is and why it may need what we
 * sell (the admin's "what we sell" note). One model call for a whole search. The model is
 * given only the facts we found and told to use nothing else; the score stays rule-based.
 */
const { generateJson } = require('../../services/ai/structured');
const usage = require('../../services/ai/usage');

const MAX_LEADS = 25;
const SCHEMA = { fields: {
  lines: { type: 'array', max: MAX_LEADS, of: { type: 'object', fields: {
    id: { type: 'string', maxLen: 40, required: true },
    line: { type: 'string', maxLen: 200, default: '' },
  } } },
} };

/** The facts one lead's line may use, short. */
function brief(l) {
  const f = l.facts || {};
  const q = f.quality || {};
  const bits = [
    `id: ${l.id}`,
    `name: ${l.name}`,
    l.category && `kind: ${l.category}`,
    l.city && `town: ${l.city}`,
    f.about && f.about.text && `about: ${f.about.text.slice(0, 200)}`,
    f.owner && `owner named on site: yes (${f.owner.role || 'owner'})`,
    f.decision && f.decision.email && 'decision-maker email found',
    f.decision && f.decision.phone && 'direct number found',
    l.readStatus === 'no_site' && 'website: none found',
    f.quality && `website: ${q.weak ? 'weak' : 'good'}${q.https === false ? ', not secure' : ''}${q.mobile === false ? ', not made for phones' : ''}${q.year ? `, last updated ${q.year}` : ''}${q.ordering ? ', sells or books online' : ''}`,
    l.rating != null && `reviews: ${l.rating} stars from ${l.ratingCount || 0}`,
    f.whatsapp && f.whatsapp.length && 'has WhatsApp',
  ];
  return bits.filter(Boolean).join('; ');
}

/**
 * writeLines({ llm, about, leads }) → Map(id → line). Lines that don't belong to a given lead
 * are dropped. Throws only if the model can't be reached; the caller treats that as "no lines".
 */
async function writeLines({ llm, about = '', leads, signal }) {
  const list = leads.slice(0, MAX_LEADS);
  if (!llm || !list.length) return new Map();
  const system = [
    'You help a salesperson in India decide how to open a phone call with local businesses.',
    about ? `What we sell: ${about.slice(0, 1500)}` : 'We have not said what we sell, so describe each business and one thing worth asking about.',
    'For each business, write ONE short line (at most 22 words) in plain English: what the business is, and why it may need what we sell.',
    'Use only the facts given for that business. Never invent numbers, names, products or history. If the facts are thin, say what is known and keep it short.',
    'Return JSON: {"lines":[{"id":"<the id given>","line":"..."}]} with one entry per business.',
  ].join('\n');
  const user = list.map((l) => brief(l)).join('\n');
  const out = await usage.withSource('sales', () => generateJson({
    llm, system, user, schema: SCHEMA, temperature: 0.3, max_tokens: 1800, thinking: false, timeoutMs: 60000, signal,
  }));
  const ids = new Set(list.map((l) => l.id));
  const lines = new Map();
  for (const x of (out && out.value && out.value.lines) || []) {
    const line = String(x.line || '').replace(/\s+/g, ' ').trim();
    if (ids.has(x.id) && line && !lines.has(x.id)) lines.set(x.id, line.slice(0, 200));
  }
  return lines;
}

module.exports = { writeLines, brief };
