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
const { extractJson, coerce, generateJson } = require('../services/ai/structured');

function clamp(s, n) { return String(s || '').trim().slice(0, n); }

/** Email fields the model must return, with lengths enforced by the schema layer. */
const EMAIL_SCHEMA = { fields: {
  subject: { type: 'string', maxLen: 200, default: '' },
  body: { type: 'string', maxLen: 4000, required: true },
} };

/**
 * Model output → { subject, body }. Uses the shared structured-output layer
 * (strips think/code-fence wrappers, repairs real newlines inside the JSON
 * strings that JSON.parse rejects), then falls back to a plain "Subject: …"
 * reply. Never lets raw JSON leak into the body.
 */
function parseEmail(raw) {
  try {
    const o = coerce(extractJson(raw), EMAIL_SCHEMA).value;
    if (o.subject || o.body) return { subject: o.subject || '', body: o.body || '' };
  } catch { /* fall through to the plain-text parse */ }
  const s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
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
  let email;
  try {
    // generateJson validates the {subject,body} shape and retries once, feeding
    // the problem back, if the model's first reply isn't clean JSON.
    const out = await generateJson({
      llm, system: sys, user: `Write the outreach email to ${co}.`,
      schema: EMAIL_SCHEMA, temperature: 0.4, max_tokens: 500, thinking: false, timeoutMs: 45000, signal,
    });
    email = { subject: out.value.subject || '', body: out.value.body || '' };
    // Last-ditch: if validation never produced a body, salvage from the raw text.
    if (!email.body) email = parseEmail(out.raw);
  } catch (err) {
    if (signal && signal.aborted) throw err;
    throw new Error(`The AI model could not draft the email: ${err.message}`);
  }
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
