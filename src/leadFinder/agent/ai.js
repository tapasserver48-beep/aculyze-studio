/**
 * The Lead finder's AI helper (plan: docs/plan-lead-engine.md, "Our own browsing agent", part 4).
 * Used only where the rules found nothing: reads a site's text and returns what the business
 * does and who owns it. Each answer must quote the exact words from the page as proof; an
 * answer whose proof is not on the page is thrown away, so nothing is made up.
 */
const { generateJson } = require('../../services/ai/structured');
const usage = require('../../services/ai/usage');

const SCHEMA = { fields: {
  about: { type: 'string', maxLen: 300, default: '' },
  about_proof: { type: 'string', maxLen: 400, default: '' },
  owner_name: { type: 'string', maxLen: 60, default: '' },
  owner_role: { type: 'string', maxLen: 60, default: '' },
  owner_proof: { type: 'string', maxLen: 400, default: '' },
} };

const flat = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** True when `proof` (at least 4 words) is really in `text`. */
function onPage(proof, text) {
  const p = flat(proof);
  return p.split(' ').length >= 4 && flat(text).includes(p);
}

/**
 * askAi({ llm, business, pages: [{ url, text }] }) → { about: {text, source}|null, owner: {name, role, source, proof}|null }
 */
async function askAi({ llm, business, pages, signal }) {
  const parts = [];
  let room = 6000;
  for (const p of pages) {
    if (room <= 0) break;
    const t = String(p.text || '').slice(0, room);
    parts.push(`PAGE ${p.url}\n${t}`);
    room -= t.length;
  }
  if (!parts.length) return { about: null, owner: null };
  const system = [
    'You read a business website and answer only from its text.',
    'Return JSON: about (one plain sentence: what this business does and sells, max 25 words),',
    'about_proof (an exact sentence copied from the text that supports it),',
    'owner_name and owner_role (the owner, founder, proprietor or managing director named on the site; empty if none),',
    'owner_proof (the exact words copied from the text that name them).',
    'Copy proofs word for word. If the text does not say it, leave the field empty. Never guess.',
  ].join(' ');
  const out = await usage.withSource('sales', () => generateJson({
    llm, system, user: `Business: ${business}\n\n${parts.join('\n\n')}`,
    schema: SCHEMA, temperature: 0.1, max_tokens: 400, thinking: false, timeoutMs: 30000, signal,
  }));
  const v = (out && out.value) || {};
  const all = pages.map((p) => p.text).join('\n');
  const sourceOf = (proof) => (pages.find((p) => onPage(proof, p.text)) || pages[0]).url;
  const about = v.about && onPage(v.about_proof, all) ? { text: v.about.trim(), source: sourceOf(v.about_proof), ai: true } : null;
  const nameOk = v.owner_name && v.owner_name.trim().split(/\s+/).length >= 2 && onPage(v.owner_proof, all) && flat(v.owner_proof).includes(flat(v.owner_name));
  const owner = nameOk ? { name: v.owner_name.trim(), role: (v.owner_role || 'Owner').trim(), source: sourceOf(v.owner_proof), proof: v.owner_proof.slice(0, 200), ai: true } : null;
  return { about, owner };
}

module.exports = { askAi, onPage };
