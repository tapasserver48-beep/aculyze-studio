/**
 * The Lead finder's reader (plan: docs/plan-lead-engine.md, "Our own browsing agent", part 3).
 * Rules only, no AI: picks a site's useful pages and pulls facts out of the HTML.
 *   pickPages      contact, about, team, branches, careers (from the site's own links)
 *   extract        phones (Indian formats), WhatsApp, emails, social links, schema.org data,
 *                  the owner's name next to a role, GST number, website quality, a short "about"
 * Every fact keeps the page it came from.
 */

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', middot: '·' };
function decode(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
    return ENTITY[e.toLowerCase()] ?? m;
  });
}

const stripCode = (html) => String(html || '')
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ');

/** Visible text, one line per block (paragraph, heading, list item, cell, line break). */
function htmlToText(html) {
  return decode(stripCode(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|li|ul|ol|h[1-6]|tr|td|th|section|article|header|footer|nav|aside|address|dd|dt|figcaption|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
}

const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? decode(m[2] ?? m[3] ?? m[4] ?? '') : ''; };

/** Every <a href> with its text: [{ href (absolute), text }]. */
function links(html, base) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < 800) {
    const raw = attr(m[1], 'href').trim();
    if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) continue;
    let href;
    try { href = new URL(raw, base).href; } catch { continue; }
    out.push({ href, text: decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 80), cfemail: attr(m[1], 'data-cfemail') });
  }
  return out;
}

const sameSite = (a, b) => { try { return new URL(a).hostname.replace(/^www\./, '') === new URL(b).hostname.replace(/^www\./, ''); } catch { return false; } };
const PAGE_KINDS = [
  [/contact|reach[- ]?us|get[- ]?in[- ]?touch|enquiry|enquire|support/i, 10],
  [/about|who[- ]?we[- ]?are|our[- ]?story|company[- ]?profile|profile|history/i, 8],
  [/team|management|leadership|founder|director|our[- ]?people|board/i, 7],
  [/branch|branches|location|locations|store[- ]?locator|stores|showroom|outlets/i, 5],
  [/career|careers|jobs|join[- ]?us|hiring|vacanc/i, 4],
];
/** Up to `max` pages of the same site worth reading, most useful first. */
function pickPages(all, base, max = 5) {
  const seen = new Set([new URL(base).pathname.replace(/\/$/, '') || '/']);
  const scored = [];
  for (const l of all) {
    if (!/^https?:/i.test(l.href) || !sameSite(l.href, base)) continue;
    const u = new URL(l.href);
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|pptx?|mp4|mp3)$/i.test(u.pathname)) continue;
    const p = u.pathname.replace(/\/$/, '') || '/';
    if (seen.has(p) || p.split('/').length > 4) continue;
    const hay = `${decodeURIComponent(p)} ${l.text}`;
    const score = PAGE_KINDS.reduce((s, [re, w]) => (re.test(hay) ? Math.max(s, w) : s), 0);
    if (!score) continue;
    seen.add(p);
    u.hash = '';
    scored.push({ url: u.href, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, max).map((s) => s.url);
}

/** Stage 2b: pages naming people that the usual list misses (Promoters, Our Founder, The Team…). */
const OWNER_PAGE = /promoter|founder|proprietor|director|management|leadership|board|our[- ]?people|team|owner/i;
function pickOwnerPages(all, base, taken = [], max = 2) {
  const seen = new Set([...taken.map((t) => new URL(t).pathname.replace(/\/$/, '') || '/'), new URL(base).pathname.replace(/\/$/, '') || '/']);
  const out = [];
  for (const l of all) {
    if (!/^https?:/i.test(l.href) || !sameSite(l.href, base)) continue;
    const u = new URL(l.href);
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|pptx?|mp4|mp3)$/i.test(u.pathname)) continue;
    const p = u.pathname.replace(/\/$/, '') || '/';
    if (seen.has(p) || p.split('/').length > 4) continue;
    if (!OWNER_PAGE.test(`${decodeURIComponent(p)} ${l.text}`)) continue;
    seen.add(p);
    u.hash = '';
    out.push(u.href);
    if (out.length >= max) break;
  }
  return out;
}

/* ---------- phones ---------- */
/** Indian numbers as "+91 XXXXX XXXXX"; null when it isn't one. */
function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  else if (d.length === 13 && d.startsWith('091')) d = d.slice(3);
  if (d.length !== 10 || /^0/.test(d) || /^(\d)\1{9}$/.test(d) || d === '1234567890') return null;
  return { value: `+91 ${d.slice(0, 5)} ${d.slice(5)}`, digits: d, kind: /^[6-9]/.test(d) ? 'mobile' : 'landline' };
}
const PHONE_WORDS = /(phone|mobile|mob|cell|call|tel|telephone|contact|ph|whats ?app|helpline|landline|☎|📞|📱)\s*(no\.?|number|us)?\s*[:.\-–]?\s*$/i;
const PHONE_RE = /(\+?\s?91[\s-]*|\(?0\d{2,4}\)?[\s-]*)?\d[\d\s-]{8,13}\d/g;

function phonesIn(text, linkList) {
  const out = new Map();
  const add = (raw, how) => { const p = normPhone(raw); if (p && !out.has(p.digits)) out.set(p.digits, { ...p, how }); };
  for (const l of linkList) if (/^tel:/i.test(l.href)) add(decodeURIComponent(l.href.slice(4)), 'link');
  for (const line of String(text).split('\n')) {
    let m;
    PHONE_RE.lastIndex = 0;
    while ((m = PHONE_RE.exec(line))) {
      const before = line.slice(Math.max(0, m.index - 30), m.index);
      const prefixed = /^\s*\+?\s?91/.test(m[0]) || /^\s*\(?0\d{2,4}\)?[\s-]/.test(m[0]);
      if (PHONE_WORDS.test(before) || prefixed || /(phone|mobile|call|tel|whatsapp|contact)/i.test(line) && line.length < 120) add(m[0], 'text');
    }
  }
  return [...out.values()];
}

function whatsappIn(linkList) {
  const out = new Map();
  for (const l of linkList) {
    const m = l.href.match(/^https?:\/\/(?:wa\.me\/|(?:api|web)\.whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=)\+?(\d{10,13})/i);
    const p = m && normPhone(m[1]);
    if (p && !out.has(p.digits)) out.set(p.digits, p);
  }
  return [...out.values()];
}

/* ---------- emails ---------- */
const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,24}/gi;
const EMAIL_ONE = new RegExp(`^${EMAIL_RE.source}$`, 'i');
const BAD_EMAIL = /(\.(png|jpe?g|gif|webp|svg|css|js)$|@(example|domain|email|yourdomain|sentry|wixpress|sentry-next)\.|^(name|your|you|user|email|test)@|noreply|no-reply|donotreply)/i;
/** Shared mailboxes: a company desk, not the decision-maker (stage 2b). */
const GENERIC_MAIL = /^(info|sales|contact|office|admin|support|help|hello|mail|email|team|careers|jobs|billing|orders|enquir(?:y|ies)|feedback|noreply|no[-.]?reply|postmaster|webmaster|press|hr|booking|appointments|reservations|shop|store|service|services|customercare|customerservice|accounts|marketing|salesinfo|admissions|admission|helpdesk|reception|frontdesk|front[- ]desk|counselling|counseling|general|enquiry|enquiries|query|queries)$/i;
/**
 * How good an email is for reaching the decision-maker (stage 2b): 3 = it carries the owner's
 * own name (ravi@ for Ravi Kumar), 2 = person-like (meena.raghavan@), 1 = a shared mailbox,
 * something a system generated, or an address built from the business's own name
 * (holycrosssalem@ for Holy Cross). Used to order the emails and to pick the lead's email.
 */
function emailRank(email, ownerName = '', business = '') {
  const local = String(email || '').split('@')[0].toLowerCase();
  const parts = local.split(/[._+-]/).filter(Boolean);
  if (!parts.length) return 1;
  const tokens = String(ownerName || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
  if (tokens.length && parts.some((p) => tokens.includes(p) || (p.length >= 4 && tokens.some((t) => t.startsWith(p) || p.startsWith(t))))) return 3;
  const biz = String(business || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (biz.length >= 5 && local.includes(biz)) return 1;
  if (parts.some((p) => GENERIC_MAIL.test(p))) return 1;
  if (parts.every((p) => /^[a-z]+$/.test(p))) return 2;
  return 1;
}
function cfDecode(hex) {
  try { const key = parseInt(hex.slice(0, 2), 16); let s = ''; for (let i = 2; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key); return s; } catch { return ''; }
}
function emailsIn(html, text, linkList) {
  const found = new Set();
  const add = (e) => { const s = String(e || '').trim().toLowerCase().replace(/^mailto:/, '').split('?')[0]; if (EMAIL_ONE.test(s) && !BAD_EMAIL.test(s)) found.add(s); };
  for (const l of linkList) {
    if (/^mailto:/i.test(l.href)) add(decodeURIComponent(l.href));
    if (l.cfemail) add(cfDecode(l.cfemail));
  }
  for (const m of String(html).matchAll(/data-cfemail="([0-9a-f]+)"/gi)) add(cfDecode(m[1]));
  const plain = String(text).replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
  for (const m of plain.matchAll(EMAIL_RE)) add(m[0]);
  return [...found].slice(0, 5);
}

/* ---------- social links ---------- */
const SOCIAL = {
  linkedin: /^https?:\/\/([a-z]{2,3}\.)?linkedin\.com\/(company|in|school)\/[^/?#]+/i,
  facebook: /^https?:\/\/(www\.|m\.)?facebook\.com\/(?!sharer|share|dialog|plugins|tr\b|login)[^?#]+/i,
  instagram: /^https?:\/\/(www\.)?instagram\.com\/(?!p\/|reel\/|explore\/)[^/?#]+/i,
  youtube: /^https?:\/\/(www\.)?youtube\.com\/(@|channel\/|c\/|user\/)[^/?#]+/i,
  x: /^https?:\/\/(www\.)?(twitter|x)\.com\/(?!intent|share|home)[^/?#]+/i,
};
function socialsIn(linkList, extra = []) {
  const out = {};
  for (const href of [...linkList.map((l) => l.href), ...extra]) {
    for (const [k, re] of Object.entries(SOCIAL)) {
      const m = String(href).match(re);
      if (m && !out[k]) out[k] = m[0].replace(/\/$/, '');
    }
  }
  return out;
}

/* ---------- schema.org ---------- */
const BUSINESS_TYPE = /(LocalBusiness|Organization|Store|Shop|Restaurant|Clinic|Dentist|Physician|School|Hotel|Corporation|Company|Service|Agency|Center|Office|Dealer|Contractor)$/i;
function schemaIn(html) {
  const out = { phones: [], emails: [], founders: [], sameAs: [] };
  for (const m of String(html).matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const items = [];
    const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { items.push(x); if (x['@graph']) walk(x['@graph']); } };
    walk(data);
    for (const it of items) {
      const types = [].concat(it['@type'] || []).map(String);
      if (!types.some((t) => BUSINESS_TYPE.test(t))) continue;
      for (const t of [].concat(it.telephone || [])) out.phones.push(String(t));
      for (const e of [].concat(it.email || [])) out.emails.push(String(e));
      for (const f of [].concat(it.founder || [])) { const n = typeof f === 'string' ? f : f && f.name; if (n) out.founders.push(String(n)); }
      for (const s of [].concat(it.sameAs || [])) out.sameAs.push(String(s));
      const a = it.address;
      if (a && typeof a === 'object' && !out.address) out.address = [a.streetAddress, a.addressLocality, a.postalCode].filter(Boolean).join(', ').slice(0, 240);
      const g = it.geo;
      if (g && g.latitude != null && !out.geo) out.geo = { lat: Number(g.latitude), lon: Number(g.longitude) };
      const r = it.aggregateRating;
      if (r && r.ratingValue != null && !out.rating) out.rating = { value: Number(r.ratingValue), count: Number(r.reviewCount || r.ratingCount || 0) };
      if (it.description && !out.description) out.description = String(it.description).slice(0, 300);
    }
  }
  return out;
}

/* ---------- the owner ---------- */
const ROLE = '(Proprietor|Proprietress|Founder(?:\\s*(?:&|and)\\s*(?:CEO|MD|Director|Chairman))?|Co-?\\s?Founder|Managing\\s+Director|Joint\\s+Managing\\s+Director|Executive\\s+Director|Director|CEO|Chief\\s+Executive(?:\\s+Officer)?|Owner|Managing\\s+Partner|Partner|Chairman|Chairperson|Chairman\\s*(?:&|and)\\s*Managing\\s+Director|CMD|MD|President|Principal|General\\s+Manager)';
/** 3: owns it; 2: runs it; 1: other senior roles. */
const roleRank = (r) => (/^(proprietor|proprietress|owner|founder|co-?\s?founder)/i.test(r) ? 3 : /^(managing director|chairman|cmd|md|ceo|chief executive|managing partner)/i.test(r) ? 2 : 1);
const HONORIFIC = '(?:(?:Mr|Mrs|Ms|Dr|Shri|Smt|Sri|Thiru|Er|Prof)\\.?\\s+)?';
const NAME = `${HONORIFIC}((?:[A-Z][a-z]+|[A-Z]\\.?)(?:\\s+(?:[A-Z][a-z]+|[A-Z]\\.?)){1,3})`;
const NOT_A_NAME = /^(our|the|meet|about|team|message|from|contact|board|home|welcome|managing|director|founder|owner|chief|vision|mission|company|group|limited|private|ltd|pvt|best|quality|textiles?|services?|solutions?|industries|enterprises|traders|exports?|global|india|tamil|nadu|kerala|read|more|view|call|email|our team|why|what|how|handlooms?|mills?|exports?|fabrics?|garments?|sarees?|silks?|apparels?|fashions?|studio|store|stores|mart|centre|center|academy|institute|school|college|university|hospital|clinic|foundation|trust|association|society|council|bank|industries|corporation|ventures|holdings|technologies|systems|international|associates|agencies|works|factory|textile|weaving|retail|wholesale|foods?|restaurants?|hotels?|brands?|media|digital|labs?|pharma|motors|automobiles?|electricals?|hospitality|kitchen|cafe|bakery|bakers|sweets|jewell?ers|jewell?ery|builders|constructions?|infra|realty|properties|logistics|enterprises|fellowship|medicine|management|general|practice|clinical|physician|surgeon|nursing|therapy|department|specialist|consultant|diagnosis|treatment|patient|patients|governing|member|members|body|committee|trustee|trustees|panel|faculty|student|students|academic|administration|former|vice|emeritus|retired)\b/i;
const cleanName = (n) => n.replace(/\s+/g, ' ').trim();
const plausible = (n, business) => {
  const s = cleanName(n);
  const words = s.split(' ');
  if (words.length < 2 || words.length > 4 || s.length > 40) return false;
  if (words.some((w) => NOT_A_NAME.test(w))) return false;
  if (business && business.toLowerCase().includes(s.toLowerCase())) return false; // the business's own name
  return words.filter((w) => w.replace(/\./g, '').length > 1).length >= 1;
};

/** [{ name, role, proof }], owners first. Lines like "Ravi Kumar, Proprietor", "Founder: Ravi Kumar", or a name line followed by a role line. */
function ownersIn(text, business = '') {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  const seen = new Set();
  /** Stage 2b: when the owner's own line also gives their phone or email, keep it with them. */
  const contactOf = (proof) => {
    const p = phonesIn(proof, [])[0];
    const e = emailsIn('', proof, [])[0];
    return { ...(p ? { phone: p.value } : {}), ...(e ? { email: e } : {}) };
  };
  const add = (name, role, proof) => {
    const n = cleanName(name), r = role.replace(/\s+/g, ' ').trim();
    if (!plausible(n, business) || seen.has(n.toLowerCase())) return;
    seen.add(n.toLowerCase());
    out.push({ name: n, role: r, proof: proof.slice(0, 200), ...contactOf(proof) });
  };
  const a = new RegExp(`${NAME}\\s*(?:,|-|–|—|\\||\\(|:)\\s*(?:the\\s+)?${ROLE}\\b`);
  const b = new RegExp(`\\b${ROLE}\\s*(?:,|-|–|—|\\||:)\\s*${NAME}`);
  const c = new RegExp(`\\b(?:[Oo]wned|[Ff]ounded|[Ss]tarted|[Rr]un|[Mm]anaged|[Ll]ed)\\s+(?:and\\s+\\w+\\s+)?by\\s+${NAME}`);
  const onlyName = new RegExp(`^${NAME}$`);
  const onlyRole = new RegExp(`^${ROLE}\\b[^a-z]{0,20}$`, 'i');
  for (let i = 0; i < lines.length && out.length < 6; i++) {
    const line = lines[i];
    if (line.length > 300) continue;
    let m;
    if ((m = line.match(a))) add(m[1], m[2], line);
    else if ((m = line.match(b))) add(m[2], m[1], line);
    else if ((m = line.match(c))) add(m[1], 'Owner', line);
    else if (onlyName.test(line) && lines[i + 1] && onlyRole.test(lines[i + 1])) add(line.match(onlyName)[1], lines[i + 1].match(onlyRole)[1], `${line} — ${lines[i + 1]}`);
  }
  return out.sort((x, y) => roleRank(y.role) - roleRank(x.role)).slice(0, 3);
}

/* ---------- GST, quality, about ---------- */
const GST_RE = /\b(0[1-9]|[1-3][0-9])[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
const gstIn = (text) => { const m = String(text).match(GST_RE); return m ? m[0] : ''; };

function qualityOf(html, url, year = new Date().getFullYear()) {
  const h = String(html);
  const text = htmlToText(h);
  const years = [...text.matchAll(/(?:©|copyright|\(c\))[^\n]{0,40}?((?:19|20)\d{2})(?:\s*[-–]\s*((?:19|20)\d{2}))?/gi)].map((m) => Number(m[2] || m[1])).filter((y) => y <= year + 1);
  const q = {
    https: /^https:/i.test(url),
    mobile: /<meta[^>]+name=["']viewport["']/i.test(h),
    year: years.length ? Math.max(...years) : null,
    ordering: /(add to cart|buy now|order online|order now|book (?:an )?appointment|book now|checkout|shop now|book a table)/i.test(text),
    builder: (h.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)/i) || [])[1] || (/wixstatic|wix\.com/i.test(h) ? 'Wix' : /cdn\.shopify|shopify/i.test(h) ? 'Shopify' : /wp-content/i.test(h) ? 'WordPress' : ''),
  };
  q.weak = !q.https || !q.mobile || (q.year != null && q.year < year - 2);
  return q;
}

function aboutOf(html) {
  const h = String(html);
  const m = h.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']{20,})/i)
    || h.match(/<meta[^>]+content=["']([^"']{20,})["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i);
  return m ? decode(m[1]).replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}

/** All the facts on one page. */
function extract(html, url, business = '') {
  const text = htmlToText(html);
  const ls = links(html, url);
  const schema = schemaIn(html);
  const phones = phonesIn(text, ls);
  for (const p of schema.phones) { const n = normPhone(p); if (n && !phones.some((x) => x.digits === n.digits)) phones.push({ ...n, how: 'schema' }); }
  const emails = emailsIn(html, text, ls);
  for (const e of schema.emails) { const s = e.toLowerCase().replace(/^mailto:/, ''); if (!emails.includes(s) && !BAD_EMAIL.test(s) && EMAIL_ONE.test(s)) emails.push(s); }
  const owners = ownersIn(text, business);
  for (const f of schema.founders) if (plausible(f, business) && !owners.some((o) => o.name.toLowerCase() === f.toLowerCase())) owners.push({ name: cleanName(f), role: 'Founder', proof: `schema.org founder: ${f}` });
  return {
    url, text, links: ls, phones, whatsapp: whatsappIn(ls), emails, owners,
    socials: socialsIn(ls, schema.sameAs), gst: gstIn(text),
    address: schema.address || '', geo: schema.geo || null, rating: schema.rating || null,
    about: schema.description || aboutOf(html),
  };
}

module.exports = { htmlToText, links, pickPages, pickOwnerPages, normPhone, phonesIn, whatsappIn, emailsIn, emailRank, socialsIn, schemaIn, ownersIn, gstIn, qualityOf, aboutOf, extract, decode };
