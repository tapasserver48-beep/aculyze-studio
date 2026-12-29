/**
 * Shared LMS question intents (A3) — ONE classifier + answer formatter for
 * "our business data" questions.
 *
 * Previously `server.js /api/sales/chat` and `src/integrations/router.js`
 * each had their own regex stack for the same question (D9): fixing a keyword
 * in one and forgetting the other made them drift. Both now import from here.
 *
 * Two consumers:
 *   • server.js Sales Agent → classify + format direct answers (count/list)
 *   • integrations/router.js → classify → which read tools to plan
 *
 * Pure functions, no I/O, no side effects.
 */

/**
 * @param {string} question raw user question
 * @returns {{ isLead, isCustomer, isSale, isEmployee, isSummary,
 *             wantsCount, wantsList, wantsValue, wantsTop,
 *             resources: string[], wantsSummaryTool: boolean }}
 */
function classifyLmsIntent(question) {
  const q = String(question || '').toLowerCase();

  const isLead = /\bleads?\b/.test(q);
  const isCustomer = /\bcustomers?\b|\bcompanies\b|\bprospects\b/.test(q);
  const isSale = /\bsales?\b|\bproposals?\b|\brevenue\b|\borders?\b/.test(q);
  const isEmployee = /\bemployees?\b|\bsalespersons?\b|\bstaff\b|\bteam members?\b|\bheadcount\b|\btop\b/.test(q);
  const isComparison = /\bcompare\b|\bcomparison\b|\bversus\b|\bvs\.?\b|\blast month\b/.test(q);
  const isSummary = /\bsummary\b|\btotals?\b|\boverview\b|\bdashboard\b|\bsnapshot\b|\bhealth\b/.test(q) || isComparison;

  const wantsCount = /\bhow many\b|\bcount\b|\btotal\b|\bnumber\b/.test(q);
  const wantsList = /\bshow\b|\blist\b|\bdisplay\b|\bpipeline\b|\blatest\b|\brecent\b|\bwho\b|\bwhich\b/.test(q);
  const wantsValue = /\bhow much\b|\btotal\b|\bvalue\b|\bamount\b/.test(q);
  const wantsTop = /\btop\b|\bbest\b|\bperformance\b/.test(q);
  const wantsHot = /\bhot\b|\bhigh temperature\b/.test(q);
  const wantsOpen = /\bopen\b|\bin progress\b|\bpending\b/.test(q);
  const wantsRecent = /\brecent\b|\blatest\b/.test(q);

  // Which resources to fetch (deduped, stable order). A "summary" question
  // needs the sales summary regardless of which noun appears.
  const resources = [];
  if (isLead) resources.push('leads');
  if (isCustomer) resources.push('customers');
  if (isSale) resources.push('sales');
  if (isEmployee) resources.push('employees');

  return {
    isLead, isCustomer, isSale, isEmployee, isSummary, isComparison,
    wantsCount, wantsList, wantsValue, wantsTop, wantsHot, wantsOpen, wantsRecent,
    resources,
    wantsSummaryTool: isSummary || wantsTop || (isSale && /\bsummary\b|\bmonth\b|\bperformance\b|\bfigures\b/.test(q)),
    // Fallback rule (matches the original Sales Agent): a question with NO
    // recognized business noun still means "my data" → start at leads.
    isEmpty: !resources.length && !isSummary,
  };
}

/**
 * Resolve the small set of natural date phrases supported by the Sales Agent.
 * Returning null means "all records available from LMS"; callers must not
 * manufacture a date range for an unsupported phrase.
 */
function dateRangeForQuestion(question, now = new Date()) {
  const q = String(question || '').toLowerCase();
  const match = q.match(/(20\d{2}-\d{2}-\d{2})\s*(?:to|through|until|-)\s*(20\d{2}-\d{2}-\d{2})/);
  if (match) return { from: match[1], to: match[2], label: `${match[1]} to ${match[2]}` };

  const timeZone = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  const today = `${values.year}-${values.month}-${values.day}`;
  const current = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  const iso = (d) => d.toISOString().slice(0, 10);
  const phrase = (from, to, label) => ({ from, to, label: label || `${from} to ${to}` });

  if (/\btoday\b/.test(q)) return phrase(today, today, today);
  if (/\byesterday\b/.test(q)) {
    const d = new Date(current); d.setUTCDate(d.getUTCDate() - 1);
    return phrase(iso(d), iso(d), iso(d));
  }
  if (/\blast\s+7\s+days?\b|\bthis\s+week\b/.test(q)) {
    const d = new Date(current); d.setUTCDate(d.getUTCDate() - 6);
    return phrase(iso(d), today);
  }
  if (/\blast\s+30\s+days?\b/.test(q)) {
    const d = new Date(current); d.setUTCDate(d.getUTCDate() - 29);
    return phrase(iso(d), today);
  }
  if (/\blast\s+month\b/.test(q)) {
    const first = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - 1, 1));
    const last = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 0));
    return phrase(iso(first), iso(last), 'last month');
  }
  if (/\bthis\s+month\b|\bmonth\s+to\s+date\b/.test(q)) {
    const first = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1));
    return phrase(iso(first), today, 'this month');
  }
  if (/\bthis\s+year\b|\byear\s+to\s+date\b/.test(q)) {
    return phrase(`${values.year}-01-01`, today, 'this year');
  }
  return null;
}

/** Current/previous periods for the supported comparison question. */
function comparisonDateRanges(question, now = new Date()) {
  const q = String(question || '').toLowerCase();
  if (!/\bcompare\b|\bcomparison\b|\bversus\b|\bvs\.?\b/.test(q)) return null;
  const timeZone = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  const current = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  const iso = (d) => d.toISOString().slice(0, 10);
  const first = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1));
  const previousFirst = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - 1, 1));
  const previousLast = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 0));
  return {
    current: { from: iso(first), to: iso(current), label: 'this month' },
    previous: { from: iso(previousFirst), to: iso(previousLast), label: 'last month' },
  };
}

function periodText(period) {
  if (!period) return 'all available records';
  const bounds = `${period.from} to ${period.to}`;
  return period.label && period.label !== bounds ? `${period.label} (${bounds})` : bounds;
}

/** Rows → "- line" bullets (max n). */
function bullets(rows, lineOf, n = 10) {
  return (rows || []).slice(0, n).map((r) => `- ${lineOf(r)}`).join('\n');
}

/**
 * Build the deterministic direct answer for a classified intent.
 * Returns { directAnswer, lmsFacts } — either may be '' when the question
 * doesn't map to a canned shape (the caller then falls back to facts + LLM).
 *
 * @param {ReturnType<typeof classifyLmsIntent>} intent
 * @param {string} qLower lowercased question
 * @param {{ leads?, customers?, sales?, summary? }} fetched
 *        fetched.leads/customers/sales = { rows, total } from getRecords
 *        fetched.summary = getSalesSummary result
 */
function formatLmsAnswer(intent, qLower, fetched = {}) {
  let directAnswer = '';
  let lmsFacts = '';
  const period = periodText(fetched.period);

  if ((intent.isLead || intent.isEmpty) && fetched.leads) {
    const { rows = [], total = 0 } = fetched.leads;
    const scope = intent.wantsHot ? ' hot' : '';
    if (intent.wantsCount) {
      directAnswer = `According to Aculyze LMS, we have ${total}${scope} lead${total !== 1 ? 's' : ''} for ${period}.`;
    } else if (intent.wantsList) {
      const list = bullets(rows, (r) => {
        const emp = r.assigned_employee ? r.assigned_employee.name : 'unassigned';
        return `${r.company || 'Unknown'} — ${r.status_label || r.status}, ${r.stage}, ${r.temperature_label || r.temperature}, assigned to ${emp}`;
      });
      directAnswer = `According to Aculyze LMS, here are your${scope} leads (${total} total, ${period}):\n${list || '- No matching leads.'}`;
    }
    lmsFacts = `Leads for ${period}: ${total} total. Recent: ${(rows || []).slice(0, 5).map((r) => `${r.company || 'Unknown'} (${r.status_label || r.status})`).join(', ') || 'none'}.`;
  }

  if (intent.isCustomer && fetched.customers) {
    const { rows = [], total = 0 } = fetched.customers;
    const customerScope = 'the Aculyze LMS customer directory (the endpoint has no date filter)';
    if (intent.wantsCount) {
      directAnswer = `According to Aculyze LMS, ${customerScope} contains ${total} customer${total !== 1 ? 's' : ''}.`;
    } else if (intent.wantsList) {
      const list = bullets(rows, (r) => {
        const emp = r.assigned_employee ? r.assigned_employee.name : 'unassigned';
        return `${r.company_name || r.company || 'Unknown'} — ${r.city || '—'}, ${r.industry || '—'}, assigned to ${emp}`;
      });
      directAnswer = `According to Aculyze LMS, here are your customers (${total} total from ${customerScope}):\n${list || '- No matching customers.'}`;
    }
    lmsFacts = `Customers: ${total} total from ${customerScope}.`;
  }

  if ((intent.isSale || intent.isSummary) && fetched.sales) {
    const rows = fetched.sales.rows || [];
    const totalAmt = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    if (intent.wantsValue) {
      directAnswer = `According to Aculyze LMS, total sales value is ${totalAmt.toLocaleString()} across ${rows.length} record${rows.length !== 1 ? 's' : ''} for ${period}.`;
    } else if (intent.wantsList) {
      const list = bullets(rows, (r) =>
        `${r.proposal_number || r.id} — ${r.customer || '—'}, ${r.amount} ${r.currency || 'INR'}, ${r.status}, ${r.date || '—'}`);
      directAnswer = `According to Aculyze LMS, here are your latest sales (${rows.length} records, total ${totalAmt.toLocaleString()}, ${period}):\n${list || '- No matching sales.'}`;
    }
    lmsFacts = `Sales for ${period}: ${rows.length} records, total value ${totalAmt.toLocaleString()}.`;
  }

  if ((intent.isEmployee || intent.isSummary) && fetched.summary) {
    const summary = fetched.summary;
    if (intent.isComparison && fetched.previousSummary) {
      const now = summary.summary || {};
      const previous = fetched.previousSummary.summary || {};
      directAnswer = `According to Aculyze LMS, ${period}: sales ${now.total_sales ?? 0} ${now.currency || ''} across ${now.orders ?? 0} orders; previous period: ${previous.total_sales ?? 0} ${previous.currency || now.currency || ''} across ${previous.orders ?? 0} orders.`.replace(/\s+/g, ' ').trim();
    }
    if (intent.wantsTop && !directAnswer) {
      const byEmp = summary.byEmployee || [];
      if (byEmp.length) {
        const sorted = [...byEmp].sort((a, b) => Number(b.total_sales || 0) - Number(a.total_sales || 0));
        const top = sorted[0];
        directAnswer = `According to Aculyze LMS, for ${period}, your top salesperson is ${top.employee} with ${top.orders} order${top.orders !== 1 ? 's' : ''} and ${top.total_sales} total sales.`;
      }
    }
    if (intent.wantsCount && !directAnswer && summary.summary) {
      const s = summary.summary;
      directAnswer = `According to Aculyze LMS, for ${period}, we have ${s.total_sales} total sales (${s.currency}), ${s.orders} orders, ${s.customers} customers, average order value ${s.average_order_value} ${s.currency}.`;
    }
    if (!lmsFacts) {
      lmsFacts = `Summary for ${period}: ${summary.summary?.total_sales || 0} total sales, ${summary.summary?.orders || 0} orders, ${summary.summary?.customers || 0} customers.`;
    }
  }

  return { directAnswer, lmsFacts };
}

/** Guard: general-knowledge questions ("what is a sales funnel") are NOT
 *  about the user's data — answer from the model, skip the LMS entirely. */
function isGeneralKnowledge(question) {
  const q = String(question || '').trim().toLowerCase();
  const startsRight = /^(what|who|where|when|why|how)\s+(is|are|was|were|do|does|can|could|would|should)\b/.test(q);
  if (!startsRight) return false;
  const aboutUser = /\b(my|our|us|we|the company|this|current|latest|recent|today)\s/.test(q);
  if (aboutUser) return false;
  return /\bmean|definition|concept|term|explain\b/.test(q) || /\bis a\b|\bare a\b/.test(q);
}

module.exports = { classifyLmsIntent, dateRangeForQuestion, comparisonDateRanges, formatLmsAnswer, isGeneralKnowledge, bullets, periodText };
