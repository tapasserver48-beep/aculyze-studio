/**
 * Meta WhatsApp Cloud API client (Graph API) — Phase 05.2 D.
 *
 * Only the calls the Customer Inbox needs. Every call takes the account's
 * access token explicitly (tokens live encrypted in wa_accounts and are
 * decrypted just for the call). WA_GRAPH_BASE lets tests point at a mock.
 */
const GRAPH_VERSION = () => process.env.WA_GRAPH_VERSION || 'v21.0';
const GRAPH_BASE = () => String(process.env.WA_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/+$/, '');
const TIMEOUT_MS = 15000;
const MAX_MEDIA_BYTES = 16 * 1024 * 1024; // WhatsApp's own limit for most media

const IDS = /^[0-9]{5,30}$/;

class GraphError extends Error {
  constructor(message, { status = 502, code = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Meta's error codes → words a business owner understands. */
function friendly(err, httpStatus) {
  const code = err && err.code;
  if (code === 190 || httpStatus === 401) return 'Meta rejected the access token. Create a new permanent token and save it again.';
  if (code === 10 || code === 200 || httpStatus === 403) return 'The token is missing WhatsApp permissions (whatsapp_business_messaging and whatsapp_business_management).';
  if (code === 100 && /phone/i.test((err && err.message) || '')) return 'Meta does not recognise that phone number id.';
  if (code === 131047) return 'More than 24 hours have passed since the customer last wrote. Send an approved template instead.';
  if (code === 131026) return 'This number can\'t receive WhatsApp messages.';
  if (code === 132001) return 'That template does not exist or is not approved in this language.';
  if (code === 132000) return 'The template needs a different number of variables.';
  if (code === 131056) return 'Too many messages to this person in a short time. Wait a moment.';
  if (code === 4 || code === 80007 || code === 130429) return 'Meta\'s rate limit was reached. Try again in a minute.';
  const msg = (err && (err.error_user_msg || err.message)) || '';
  return msg ? `WhatsApp: ${String(msg).slice(0, 200)}` : 'WhatsApp did not accept the request.';
}

async function call(token, pathPart, { method = 'GET', json, form, query } = {}) {
  if (!token) throw new GraphError('This WhatsApp number has no access token saved.', { status: 400 });
  const url = new URL(`${GRAPH_BASE()}/${GRAPH_VERSION()}/${pathPart}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const headers = { Authorization: `Bearer ${token}` };
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new GraphError('Could not reach WhatsApp (Meta). Try again in a moment.', { status: 502 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const err = data.error || {};
    throw new GraphError(friendly(err, res.status), { status: res.status >= 500 ? 502 : 400, code: err.code || null });
  }
  return data;
}

function checkId(id, what) {
  if (!IDS.test(String(id || ''))) throw new GraphError(`${what} should be the long number from Meta's WhatsApp setup page.`, { status: 400 });
  return String(id);
}

/** Validate a number + token: returns { displayPhone, verifiedName }. */
async function getPhoneNumber(token, phoneNumberId) {
  const d = await call(token, checkId(phoneNumberId, 'The phone number id'), { query: { fields: 'display_phone_number,verified_name,quality_rating' } });
  return { displayPhone: d.display_phone_number || null, verifiedName: d.verified_name || null, quality: d.quality_rating || null };
}

/** Send any message payload (text, media, template). Returns Meta's wamid. */
async function sendMessage(token, phoneNumberId, to, payload) {
  const d = await call(token, `${checkId(phoneNumberId, 'The phone number id')}/messages`, {
    method: 'POST',
    json: { messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), ...payload },
  });
  const id = d.messages && d.messages[0] && d.messages[0].id;
  if (!id) throw new GraphError('WhatsApp did not confirm the message.', { status: 502 });
  return id;
}

/** Upload a file so it can be sent; returns the media id. */
async function uploadMedia(token, phoneNumberId, { buffer, mime, filename }) {
  if (!buffer || !buffer.length) throw new GraphError('The file is empty.', { status: 400 });
  if (buffer.length > MAX_MEDIA_BYTES) throw new GraphError('Files can be at most 16 MB on WhatsApp.', { status: 400 });
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', mime);
  form.set('file', new Blob([buffer], { type: mime }), filename || 'file');
  const d = await call(token, `${checkId(phoneNumberId, 'The phone number id')}/media`, { method: 'POST', form });
  if (!d.id) throw new GraphError('WhatsApp did not accept the file.', { status: 502 });
  return d.id;
}

/**
 * Download a customer's media by id. The URL Meta returns is short-lived and
 * needs the same token; we only follow it to Meta's own hosts (or the mock).
 */
async function downloadMedia(token, mediaId) {
  const info = await call(token, checkId(mediaId, 'The media id'));
  let u;
  try { u = new URL(info.url); } catch { throw new GraphError('WhatsApp returned a bad media link.'); }
  const base = new URL(GRAPH_BASE());
  const metaHost = u.protocol === 'https:' && /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/i.test(u.hostname);
  if (!metaHost && u.origin !== base.origin) throw new GraphError('WhatsApp returned a media link we do not trust.');
  if (Number(info.file_size) > MAX_MEDIA_BYTES) throw new GraphError('That file is too large to show here.', { status: 413 });
  let res;
  try {
    res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GraphError('Could not download the file from WhatsApp.');
  }
  if (!res.ok) throw new GraphError('WhatsApp no longer has this file (media expires after 30 days).', { status: 404 });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_MEDIA_BYTES) throw new GraphError('That file is too large to show here.', { status: 413 });
  return { buffer: buf, mime: info.mime_type || res.headers.get('content-type') || 'application/octet-stream' };
}

/** Approved-or-not message templates of a WhatsApp Business Account (first 200). */
async function listTemplates(token, wabaId) {
  const out = [];
  let after = null;
  for (let page = 0; page < 4; page++) {
    const query = { fields: 'name,language,status,category,components', limit: '50' };
    if (after) query.after = after;
    const d = await call(token, `${checkId(wabaId, 'The WhatsApp Business Account id')}/message_templates`, { query });
    out.push(...(d.data || []));
    after = d.paging && d.paging.cursors && d.paging.next ? d.paging.cursors.after : null;
    if (!after) break;
  }
  return out;
}

module.exports = { GraphError, getPhoneNumber, sendMessage, uploadMedia, downloadMedia, listTemplates, MAX_MEDIA_BYTES };
