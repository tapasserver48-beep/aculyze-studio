/**
 * Meeting Prep composing (Phase 04.5.4): research the other party on the web,
 * then write a structured prep brief grounded in that research plus the
 * meeting's own details (title, attendees, agenda).
 *
 * Company facts come only from the cited research. Never invents news,
 * figures or details about the attendees.
 */

const { deepResearch } = require('../research/deepResearch');

function clamp(s, n) { return String(s || '').trim().slice(0, n); }

function briefPrompt({ title, when, attendees, company, location, agenda }) {
  const who = (attendees || []).slice(0, 12).map((a) => (a.name ? `${a.name}${a.email ? ` <${a.email}>` : ''}` : a.email)).filter(Boolean).join(', ');
  return `You are preparing a concise meeting brief for the person who will attend.

Meeting: ${title || '(untitled)'}
${when ? `When: ${when}\n` : ''}${location ? `Where: ${location}\n` : ''}${company ? `Other party / company: ${company}\n` : ''}${who ? `Attendees: ${who}\n` : ''}${agenda ? `Agenda / notes: ${agenda}\n` : ''}
Write the brief in Markdown with these sections (omit a section only if there is genuinely nothing to say):
## At a glance — 2-3 bullets: what the meeting is, who's in it, the goal.
${company ? `## About ${company} — what they do, size/market, grounded ONLY in the research below, with [n] citations.\n## Recent developments — any recent, cited news that matters for this meeting.\n` : ''}## Talking points — 3-5 specific things to raise, tied to the agenda and (if any) the research.
## Questions to ask — 3-5 sharp questions.
## Before the meeting — a short prep checklist.

Rules: use ONLY the research passages for facts about the company; cite them [1], [2]. Never invent news, numbers, or personal details about attendees. Keep it tight and skimmable (roughly 250-450 words).`;
}

/**
 * @returns {Promise<{ brief, sources, queries, pagesRead, grounded, tookMs }>}
 */
async function composeBrief({ meeting, searchProvider, llm, signal = null, onProgress = () => {}, onToken = null }) {
  const m = meeting || {};
  const title = clamp(m.title, 200);
  const company = clamp(m.company, 160);
  if (!title && !company) throw new Error('A meeting title or company is required.');
  const started = Date.now();

  // Research the other party (only when we have a company to look up).
  let research = { answer: '', sources: [], queries: [], pagesRead: 0, grounded: false };
  if (company) {
    onProgress({ stage: 'research', text: `Researching ${company}…` });
    research = await deepResearch(`${company} company — what they do, products, size, recent news`, {
      searchProvider, llm, style: 'report', maxPages: 6, signal,
      onProgress: (p) => onProgress({ ...p, phase: 'research' }),
    });
  }

  onProgress({ stage: 'write', text: 'Writing the brief…' });
  const sys = `${briefPrompt(m)}\n\n${company ? `Research passages about ${company}:\n${research.grounded ? research.answer : '(no solid research found — do not state specific facts about the company)'}` : ''}`;
  let raw = '';
  try {
    const out = await llm.sendMessage({
      messages: [{ role: 'system', content: sys }, { role: 'user', content: `Write the meeting brief for "${title || company}".` }],
      temperature: 0.3, max_tokens: 1200, thinking: false, timeoutMs: 60000, signal,
    });
    raw = String((out && out.content) || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:markdown|md)?/gi, '').trim();
  } catch (err) {
    if (signal && signal.aborted) throw err;
    throw new Error(`The AI model could not write the brief: ${err.message}`);
  }
  if (!raw) throw new Error('The brief came back empty. Try again.');
  if (onToken) onToken(raw);

  return { brief: raw, sources: research.sources || [], queries: research.queries || [], pagesRead: research.pagesRead || 0, grounded: research.grounded, tookMs: Date.now() - started };
}

module.exports = { composeBrief, briefPrompt };
