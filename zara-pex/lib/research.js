// Deep web research for Zara Pex: plan queries → search → read pages → write a
// cited answer, grounded only in what was read. Streams a trail and the answer.
import { chat, streamChat } from './nvidia';
import { search, fetchPage, rankResults } from './web';

const MAX_QUERIES = 4;
const PAGES_TO_READ = 5;
const CONTEXT_CHARS = 9000;
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

function extractJson(raw) {
  const s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

async function planQueries(question, signal) {
  const today = new Date().toISOString().slice(0, 10);
  const fallback = [question.slice(0, 200)];
  try {
    const out = await chat({
      messages: [
        { role: 'system', content: `You plan web searches. Today is ${today}. Write 2 to ${MAX_QUERIES} short, natural search queries (how a person types into a search box) that together answer the question. No filler like "official" or "website". Split a two-part question into one query each. For "best/top X" use phrasings like "best X ${today.slice(0, 4)} comparison". Reply with JSON only: {"queries":["...","..."]}` },
        { role: 'user', content: question },
      ],
      temperature: 0.2, maxTokens: 200, thinking: false, signal,
    });
    const j = extractJson(out);
    const list = (j && Array.isArray(j.queries) ? j.queries : []).map((x) => String(x || '').trim().slice(0, 200)).filter((x) => x.length > 2);
    const uniq = [...new Set(list.map((x) => x.toLowerCase()))].map((l) => list.find((x) => x.toLowerCase() === l));
    return uniq.length ? uniq.slice(0, MAX_QUERIES) : fallback;
  } catch { return fallback; }
}

const NO_ANSWER = 'NO_ANSWER';

/**
 * @param {string} question
 * @param {{ onTrail(text), onToken(delta), signal }} cb
 * @returns {Promise<{ sources: Array<{n,title,url,site}>, grounded: boolean }>}
 */
export async function research(question, { onTrail = () => {}, onToken = () => {}, signal } = {}) {
  const q = String(question || '').trim();
  onTrail('Planning the search…');
  const queries = await planQueries(q, signal);

  const settled = await Promise.allSettled(queries.map((query) => { onTrail(`Searching: ${query}`); return search(query, { count: 6, signal }); }));
  const perQuery = settled.map((s) => (s.status === 'fulfilled' ? s.value : []));
  const ranked = rankResults(perQuery, q);
  if (!ranked.length) { onToken(`I couldn't find anything on the web for that. Try rephrasing.`); return { sources: [], grounded: false }; }

  const toRead = ranked.slice(0, PAGES_TO_READ);
  const pages = await Promise.allSettled(toRead.map((r) => { onTrail(`Reading ${host(r.url)}`); return fetchPage(r.url, { maxChars: 4000, signal }); }));
  const docs = pages.map((p, i) => (p.status === 'fulfilled' && p.value.text ? { ...p.value, src: toRead[i] } : null)).filter(Boolean);

  // Build numbered context.
  let context = '';
  const sources = [];
  for (const d of docs) {
    const block = `[${sources.length + 1}] ${d.title} — ${d.url}\n${d.text}\n\n`;
    if (context.length + block.length > CONTEXT_CHARS) break;
    context += block;
    sources.push({ title: d.title, url: d.url });
  }
  for (const r of ranked.slice(PAGES_TO_READ, PAGES_TO_READ + 4)) {
    if (!r.snippet) continue;
    const block = `[${sources.length + 1}] ${r.title} — ${r.url}\n${r.snippet}\n\n`;
    if (context.length + block.length > CONTEXT_CHARS) break;
    context += block; sources.push({ title: r.title, url: r.url });
  }

  onTrail(`Writing from ${sources.length} passages…`);
  const today = new Date().toISOString().slice(0, 10);
  const sys = `You are a careful research assistant. Today is ${today}. Answer using ONLY the numbered web passages below.
- Cite every fact with its passage number like [1] or [2][3] right after the fact.
- Prefer the most recent passage for time-sensitive facts; note the date when a passage gives one.
- Answer with whatever the passages DO support, even if only part of the question; briefly note what wasn't covered.
- Never use outside knowledge or invent numbers/sources.
- Reply with exactly ${NO_ANSWER} only if the passages are unrelated and support no part of an answer.
- Lead with the direct answer, then short supporting detail. Use short paragraphs or bullets.

Web passages:
${context.trim()}`;

  // Hold back the first tokens so a NO_ANSWER sentinel is never shown.
  let streamed = '';
  let released = false;
  const relay = (tok) => {
    streamed += tok;
    if (!released) {
      if (streamed.length < NO_ANSWER.length + 2 && NO_ANSWER.startsWith(streamed.trim())) return;
      released = true; onToken(streamed); return;
    }
    onToken(tok);
  };
  const raw = (await streamChat({ messages: [{ role: 'system', content: sys }, { role: 'user', content: q }], temperature: 0.2, maxTokens: 1400, thinking: false, onToken: relay, signal })).trim();

  if (!raw || raw.includes(NO_ANSWER)) {
    if (!released) onToken(`I searched the web but the pages I read don't answer this clearly. Try rephrasing, or ask something more specific.`);
    return { sources: ranked.slice(0, 4).map((r, i) => ({ n: i + 1, title: r.title, url: r.url, site: host(r.url) })), grounded: false };
  }
  // Keep only cited sources, renumbered.
  const used = [];
  raw.replace(/\[(\d{1,2})\]/g, (m, n) => { const s = sources[Number(n) - 1]; if (s && !used.find((u) => u.url === s.url)) used.push(s); return m; });
  const finalSources = (used.length ? used : sources).map((s, i) => ({ n: i + 1, title: s.title, url: s.url, site: host(s.url) }));
  return { sources: finalSources, grounded: true };
}
