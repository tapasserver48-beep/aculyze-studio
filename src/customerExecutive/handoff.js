/**
 * AI → human handoff for website chats (Customer Inbox, Phase 05.2 B).
 *
 * Idea adapted from wacrm (MIT): the handoff note is DETERMINISTIC — built from
 * what we already know, with no extra model call — so a handoff can't fail,
 * cost tokens or add latency.
 *
 * Reasons:
 *   asked_for_person — the visitor asked for a human        → AI pauses
 *   reply_cap        — the AI hit the chatbot's reply limit  → AI pauses
 *   auto_reply_off   — the chatbot doesn't answer by itself  → AI pauses
 *   ai_unavailable   — Agent Controls paused / limit reached → AI pauses
 *   ai_unsure        — the AI didn't find the answer         → AI keeps going,
 *                      but the chat is flagged for a person
 */

const REASONS = {
  asked_for_person: { label: 'Asked for a person', pause: true },
  reply_cap: { label: 'Reply limit reached', pause: true },
  auto_reply_off: { label: 'Auto-reply is off', pause: true },
  ai_unavailable: { label: 'AI unavailable', pause: true },
  ai_unsure: { label: "AI didn't know", pause: false },
};

// "Can I talk to a human?", "real person please", "connect me with an agent",
// "I want to speak to someone", "customer service", "call me back".
const PERSON = '(?:a\\s+|an\\s+|the\\s+|your\\s+|some\\s+)?(?:real\\s+|live\\s+|actual\\s+)?(?:human|person|people|someone|somebody|agent|representative|rep|operator|manager|staff|team\\s*member|customer\\s+service|support\\s+team)';
const ASK_RES = [
  new RegExp(`\\b(?:talk|speak|chat|connect|transfer|put|get)\\b[^.?!]{0,25}\\b(?:to|with|me)\\b[^.?!]{0,12}\\b${PERSON}\\b`, 'i'),
  new RegExp(`\\b(?:need|want|prefer|request|get)\\b[^.?!]{0,15}\\b(?:a\\s+|an\\s+)?(?:real\\s+|live\\s+|actual\\s+)?(?:human|person|agent|representative|operator)\\b`, 'i'),
  /\b(?:someone|somebody|a\s+person)\s+(?:from|on|in|at)\s+(?:your|the)\s+(?:team|company|office|shop|store)\b/i,
  /\b(?:human|real\s+person|live\s+agent|operator)\s*(?:please|pls|now)?\s*[.!?]*\s*$/i,
  /\b(?:call\s+me(?:\s+back)?|phone\s+me|ring\s+me)\b/i,
];
// "No need for a human", "you don't need a person" — not a request.
const NEGATED = /\b(?:no|don'?t|do\s+not|never|without)\b[^.?!]{0,15}\b(?:need|want)?\b[^.?!]{0,10}\b(?:human|person|agent)\b/i;

/** Did the visitor ask to talk to a person? Deliberately conservative. */
function wantsHuman(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 400) return false;
  if (NEGATED.test(t)) return false;
  return ASK_RES.some((re) => re.test(t));
}

function truncate(text, max) {
  const collapsed = String(text || '').replace(/\s+/g, ' ').trim();
  return collapsed.length <= max ? collapsed : `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

/** Internal note left in the thread, e.g. "🤖 Handed to the team: asked for a person after 2 AI replies. Last message: “…”". */
function handoffNote({ reason, replyCount = 0, lastMessage = '' }) {
  const label = (REASONS[reason] || REASONS.ai_unsure).label.toLowerCase();
  const n = Number(replyCount) || 0;
  const replies = n === 0 ? 'before any AI reply' : `after ${n} AI ${n === 1 ? 'reply' : 'replies'}`;
  const head = reason === 'ai_unsure'
    ? `🤖 Needs a person: the AI didn't find the answer (${replies}). It keeps answering other questions.`
    : `🤖 Handed to the team: ${label} (${replies}). The AI is paused for this chat.`;
  const quote = truncate(lastMessage, 160);
  return quote ? `${head} Last message: “${quote}”` : head;
}

/** What the visitor sees when a person takes over. */
function visitorText(reason, { hasContact = false } = {}) {
  const ask = hasContact ? '' : ' If you have to leave, share your email or phone and we\'ll follow up.';
  if (reason === 'asked_for_person') return `Of course. I've passed your chat to our team, and someone will reply here shortly.${ask}`;
  return `Thanks! A member of our team will reply here shortly.${ask}`;
}

/** Inbox alert text for the person who should pick the chat up. */
function alertText({ reason, visitor, chatbotName, lastMessage, channel = 'web' }) {
  const label = (REASONS[reason] || REASONS.ai_unsure).label;
  const who = channel === 'whatsapp' ? 'A WhatsApp customer' : 'A website visitor';
  return `🙋 ${who} needs a person (${label}).\n` +
    `Who: ${visitor}\nChatbot: ${chatbotName}\n` +
    `Last message: “${truncate(lastMessage, 200)}”\n\n` +
    'Open Inbox › Customers to reply.';
}

module.exports = { REASONS, wantsHuman, handoffNote, visitorText, alertText };
