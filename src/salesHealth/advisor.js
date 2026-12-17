/**
 * Aculyze AI Sales Advisor (Phase 05.6 stage 3): up to 5 next steps for the top of Sales Health.
 *
 * Rules choose, AI writes:
 *   rules()    fixed rules find the deals and people and work out every number, with a plain
 *              sentence for each tip.
 *   reword()   the AI may only make those sentences read better. It receives "Deal A" and
 *              "Person 1", never a real name, and a reply that drops or adds a name or a number
 *              is thrown away. Without AI the plain sentences are used.
 *   named()    the real names go back in, inside Studio.
 *
 * A task goes to the person the tip is about, or to the viewer when that person has no Studio
 * account. Tips are written once a day per person (or on Refresh) and kept with the day, so the
 * "Create task" button can find a tip again and never creates the same task twice.
 */
const { generateJson } = require('../services/ai/structured');
const { addDays, isWorkday } = require('./score');

const MAX_TIPS = 5;
const MAX_OLD = 2; // old deals in one list; more would crowd out everything else
const OVERDUE_AT = 5;

/** ₹3.2L, the way the page writes money. */
function money(n, currency = 'INR') {
  const big = Math.abs(n) >= 100000;
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: big ? 2 : 0, notation: big ? 'compact' : 'standard' }).format(n || 0); } catch { return String(Math.round(n || 0)); }
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** The first workday on or after `date`, at most two weeks ahead. */
function workdayFrom(date, ctx) {
  for (let i = 0, d = date; i < 14; i++, d = addDays(d, 1)) if (isWorkday(d, ctx)) return d;
  return date;
}

/**
 * @param {object} o
 * @param {object} o.month       monthOf() for this viewer
 * @param {object} o.pipeline    pipelineOf() for this viewer, or null
 * @param {object[]} o.people    [{ id, name, overdue }] of the people in view
 * @param {boolean} o.own        the viewer is an employee looking at their own numbers
 * @param {string} o.viewer      the viewer's own LMS id, or ''
 * @returns {{ tips: object[], names: object }} tips use tokens; names maps a token to a real name
 */
function rules({ month, pipeline, people, own, viewer, ctx, currency }) {
  const tips = [];
  const names = {};
  const tokens = new Map();
  const token = (kind, key, name) => {
    const k = `${kind}|${key}`;
    if (!tokens.has(k)) {
      const n = [...tokens.keys()].filter((x) => x.startsWith(`${kind}|`)).length;
      tokens.set(k, kind === 'deal' ? `Deal ${String.fromCharCode(65 + n)}` : `Person ${n + 1}`);
      names[tokens.get(k)] = name;
    }
    return tokens.get(k);
  };
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const person = (id) => (own || id === viewer ? null : token('person', id, nameOf.get(id) || 'Unknown'));
  const deal = (d) => token('deal', d.id, d.company || `Proposal ${d.id}`);
  const today = ctx.today;
  const soon = workdayFrom(addDays(today, 2), ctx);
  const s = month.sales;
  const add = (t) => tips.push({ id: `${t.kind}-${t.key}`, ...t });

  if (pipeline) {
    const open = pipeline.deals.filter((d) => d.value);
    // 1. Large proposals that have waited too long.
    const big = s.target ? s.target * 0.1 : 0;
    for (const d of open.filter((x) => x.age > pipeline.old.days).sort((a, b) => b.value - a.value).slice(0, MAX_OLD)) {
      const who = person(d.ownerId);
      const high = d.age > 60 || (big && d.value >= big);
      add({
        kind: 'old', key: d.id, priority: high ? 'high' : 'medium', money: d.value, owner: d.ownerId, due: high ? workdayFrom(today, ctx) : soon,
        title: `${high ? 'Call' : 'Follow up'} ${deal(d)} ${high ? 'today' : 'this week'}`,
        text: `${money(d.value, currency)} proposal, waiting ${d.age} days.${who ? ` ${who} is responsible.` : ''}`,
      });
    }
    // 2. The proposals most likely to close soon.
    const close = open.filter((x) => x.age <= pipeline.old.days && x.stage !== 'hold').sort((a, b) => b.value * b.chance - a.value * a.chance).slice(0, 2);
    if (close.length) {
      const sum = close.reduce((a, d) => a + d.value, 0);
      const both = close.length === 2;
      add({
        kind: 'close', key: close.map((d) => d.id).join('-'), priority: 'medium', money: sum, owner: close[0].ownerId, due: soon,
        title: `Close ${close.map(deal).join(' and ')} this week`,
        text: `${both ? 'Together they add' : 'It adds'} ${money(sum, currency)}${s.target ? ` and bring${both ? '' : 's'} the month to ${money(s.achieved + sum, currency)}` : ''}.`,
      });
    }
  }

  // 3. Far behind the sales target.
  const behind = own ? (s.status === 'needs_help' ? [{ id: viewer, ...s }] : []) : month.team.filter((p) => p.status === 'needs_help');
  for (const p of behind) {
    const who = person(p.id);
    const overdue = (people.find((x) => x.id === p.id) || {}).overdue || 0;
    add({
      kind: 'behind', key: p.id, priority: 'high', money: Math.max(0, p.due - p.achieved), owner: own ? p.id : viewer, due: workdayFrom(today, ctx),
      title: who ? `Plan 30 minutes with ${who}` : 'Catch up on your sales target',
      text: `${who ? `${who} is at` : 'You are at'} ${p.percent}% of the target, where ${p.duePercent}% is expected by today.${overdue ? ` ${plural(overdue, 'follow-up is', 'follow-ups are')} overdue.` : ''}${p.dayTarget ? ` ${money(p.dayTarget, currency)} a day is needed to still reach it.` : ''}`,
    });
  }

  // 4. Many overdue follow-ups, for someone not already listed as behind.
  for (const p of people.filter((x) => x.overdue >= (own ? 1 : OVERDUE_AT) && !behind.some((b) => b.id === x.id))) {
    const who = person(p.id);
    add({
      kind: 'overdue', key: p.id, priority: p.overdue >= 2 * OVERDUE_AT ? 'high' : 'medium', money: 0, owner: p.id, due: workdayFrom(today, ctx),
      title: who ? `Help ${who} clear ${plural(p.overdue, 'overdue follow-up', 'overdue follow-ups')}` : `Clear ${plural(p.overdue, 'overdue follow-up', 'overdue follow-ups')}`,
      text: `${who ? `${who} has` : 'You have'} ${plural(p.overdue, 'follow-up', 'follow-ups')} past the date. Start with the oldest ones.`,
    });
  }

  // 5. Someone without a single open proposal.
  if (pipeline) {
    const busy = new Set(pipeline.deals.map((d) => d.ownerId));
    for (const p of people.filter((x) => !busy.has(x.id))) {
      const who = person(p.id);
      add({
        kind: 'empty', key: p.id, priority: 'medium', money: 0, owner: own ? p.id : viewer, due: soon,
        title: who ? `Find new proposals with ${who}` : 'Turn a lead into a proposal',
        text: `${who ? `${who} has` : 'You have'} no open proposals. Choose the leads that are ready for one.`,
      });
    }
  }

  const rank = { high: 0, medium: 1 };
  tips.sort((a, b) => rank[a.priority] - rank[b.priority] || b.money - a.money);
  return { tips: tips.slice(0, MAX_TIPS), names };
}

/* ---------------- AI wording ---------------- */
const TOKEN = /Deal [A-Z]|Person \d+/g;
const NUMBER = /\d+(?:[.,]\d+)*/g;
const bag = (s, re) => (String(s).match(re) || []).sort().join('|');
/** Same names and the same numbers, nothing added or left out. */
const faithful = (plain, written) => bag(plain, TOKEN) === bag(written, TOKEN) && bag(plain, NUMBER) === bag(written, NUMBER);

const SYSTEM = `You help a sales team. You receive short next steps, each with a title and a text.
Rewrite each one so it reads naturally and clearly, as a colleague would say it.
Rules:
- Keep every name token exactly as written, such as "Deal A" or "Person 2". Do not add others.
- Keep every number and amount exactly as written, such as "₹3.2L", "34 days" or "62%". Do not add or calculate numbers.
- Do not add facts, reasons or advice that are not in the text.
- Title: at most 8 words, starting with a verb. Text: one or two short sentences.
Reply with only JSON: {"tips":[{"title":"...","text":"..."}]} in the same order.`;

const SCHEMA = {
  fields: {
    tips: { type: 'array', required: true, of: { type: 'object' } },
  },
};

/** Rewords what it can; every tip it may not change keeps the plain sentence. */
async function reword(tips, { llm, timeoutMs = 12000 } = {}) {
  if (!llm || !tips.length) return tips.map((t) => ({ ...t, ai: false }));
  try {
    // One limit for both tries together, also for an AI service that ignores the signal:
    // nobody waits long for better wording.
    let stop;
    const late = new Promise((_, no) => { stop = setTimeout(() => no(new Error('took too long')), timeoutMs); });
    const out = await Promise.race([generateJson({
      llm, system: SYSTEM, schema: SCHEMA, max_tokens: 600, temperature: 0.4, timeoutMs, signal: AbortSignal.timeout(timeoutMs),
      user: JSON.stringify({ tips: tips.map((t) => ({ title: t.title, text: t.text })) }),
    }), late]).finally(() => clearTimeout(stop));
    const list = out.ok && Array.isArray(out.value.tips) ? out.value.tips : [];
    return tips.map((t, i) => {
      const w = list[i] || {};
      const title = typeof w.title === 'string' ? w.title.trim().slice(0, 90) : '';
      const text = typeof w.text === 'string' ? w.text.trim().slice(0, 260) : '';
      return title && text && faithful(t.title, title) && faithful(t.text, text) ? { ...t, title, text, ai: true } : { ...t, ai: false };
    });
  } catch (err) {
    console.warn(`[sales-health] advisor wording skipped: ${err.message}`);
    return tips.map((t) => ({ ...t, ai: false }));
  }
}

/** Tokens back to real names, longest first so "Person 12" is not read as "Person 1". */
function named(text, names) {
  return Object.keys(names).sort((a, b) => b.length - a.length).reduce((s, k) => s.split(k).join(names[k]), text);
}

module.exports = { MAX_TIPS, rules, reword, named, faithful, money };
