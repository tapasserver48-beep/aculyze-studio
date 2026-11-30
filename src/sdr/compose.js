/**
 * Sales Development Rep composing (Phase 04.5.2): research a prospect company
 * on the web, then draft a personalized outreach email grounded in that brief.
 *
 *   1. Research   deepResearch (report style) → account brief + cited sources
 *   2. Draft      the AI writes { subject, body } using the brief + the
 *                 seller's goal/offer and any context, grounded and non-spammy
 *
 * Never invents facts, figures, mutual connections or case studies. The email
 * is only ever a draft here — sending happens elsewhere, behind human approval.
 */

const { deepResearch } = require('../research/deepResearch');

function clamp(s, n) { return String(s || '').trim().slice(0, n); }

/** Unescape a JSON string body (the model often puts real newlines inside it). */
function unescapeJsonString(v) {
  return String(v || '')
    .replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\t/g, '\t')
    .replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\\\//g, '/');
}

/**
 * Model output → { subject, body }. Handles strict JSON, JSON with literal
 * newlines inside the strings (which JSON.parse rejects), and a plain
 * "Subject: …" fallback. Never lets raw JSON leak into the body.
 */
function parseEmail(raw) {
  const s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a !== -1 && b > a) {
    try {
      const o = JSON.parse(s.slice(a, b + 1));
      if (o && (o.subject || o.body)) return { subject: clamp(o.subject, 200), body: clamp(o.body, 4000) };
    } catch { /* fall through to tolerant extraction */ }
    // Tolerant field extraction: a JSON string value runs to the next unescaped
    // quote, and a char class lets it include real newlines the model emitted.
    const subjM = s.match(/"subject"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
    const bodyM = s.match(/"body"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
    if (subjM || bodyM) {
      return { subject: clamp(unescapeJsonString(subjM ? subjM[1] : ''), 200), body: clamp(unescapeJsonString(bodyM ? bodyM[1] : ''), 4000) };
    }
  }
  // Plain "Subject: ...\n\n<body>"
  const m = s.match(/^\s*subject\s*:\s*(.+)$/im);
  const subject = m ? clamp(m[1], 200) : '';
  let body = m ? s.slice(s.indexOf(m[0]) + m[0].length) : s;
  body = clamp(body, 4000);
  // Never surface raw JSON as the body.
  if (/^\s*\{[\s\S]*"(subject|body)"/.test(body)) body = '';
  return { subject, body };
}

function emailPrompt({ company, person, role, goal, context, tone, fromName }) {
  return `You are an SDR writing a first cold outreach email for ${fromName || 'our company'}.
Write to ${person ? `${person}${role ? `, ${role},` : ''} at ` : ''}${company}.
Goal / what we offer: ${goal || '(not specified — keep it a soft, curiosity-led intro)'}
${context ? `Extra context from the seller: ${context}\n` : ''}Tone: ${tone || 'friendly and professional'}.

Rules:
- Ground it in the account brief below: reference ONE specific, real detail about ${company} from the brief. Do not use any fact that is not in the brief.
- Never invent numbers, case studies, mutual connections, or claims. No fake urgency or flattery.
- Keep it short: 60-110 words, 1 clear idea, one soft call to action (a question or a low-friction ask).
- Plain text, no markdown, no placeholders like [Name] except a single "{{first_name}}" is allowed if no person was given.
- A crisp, non-clickbait subject line (max ~8 words).

Reply with JSON only: {"subject":"...","body":"..."}`;
}

/**
 * @returns {Promise<{ brief, sources, email:{subject,body}, queries, pagesRead, grounded, tookMs }>}
 */
async function composeOutreach({ company, person, role, goal, context, tone, fromName, searchProvider, llm, signal = null, onProgress = () => {}, onToken = null }) {
  const co = clamp(company, 160);
  if (!co) throw new Error('A company name is required.');
  const started = Date.now();

  // 1. Research the account.
  onProgress({ stage: 'research', text: `Researching ${co}…` });
  const research = await deepResearch(`${co} company — what they do, products, size, recent news`, {
    searchProvider, llm, style: 'report', maxPages: 6, signal,
    onProgress: (p) => onProgress({ ...p, phase: 'research' }),
  });

  // 2. Draft the email from the brief.
  onProgress({ stage: 'draft', text: 'Drafting the outreach email…' });
  const brief = research.grounded ? research.answer : '';
  const sys = `${emailPrompt({ company: co, person, role, goal, context, tone, fromName })}\n\nAccount brief:\n${brief || '(no solid research found — write a careful, generic but honest intro and do not state specifics about the company)'}`;
  let raw = '';
  try {
    const out = await llm.sendMessage({
      messages: [{ role: 'system', content: sys }, { role: 'user', content: `Write the outreach email to ${co}.` }],
      temperature: 0.4, max_tokens: 500, thinking: false, timeoutMs: 45000, signal,
    });
    raw = String((out && out.content) || '');
  } catch (err) {
    if (signal && signal.aborted) throw err;
    throw new Error(`The AI model could not draft the email: ${err.message}`);
  }
  const email = parseEmail(raw);
  if (onToken && email.body) onToken(email.body);
  if (!email.subject) email.subject = `Quick idea for ${co}`;

  return {
    brief,
    sources: research.sources || [],
    email,
    queries: research.queries || [],
    pagesRead: research.pagesRead || 0,
    grounded: research.grounded,
    tookMs: Date.now() - started,
  };
}

module.exports = { composeOutreach, parseEmail };
