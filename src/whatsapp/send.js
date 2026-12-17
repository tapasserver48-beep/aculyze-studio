/**
 * Sending to WhatsApp customers (Phase 05.2 D): text, files, templates, and
 * the 24-hour customer-service window rule.
 */
const graph = require('./graph');
const { tokenOf, templateVarCount } = require('./store');

const WINDOW_MS = 24 * 60 * 60 * 1000;
const EXPIRING_MS = 2 * 60 * 60 * 1000;

/** When free-form replies stop being allowed (null: the customer never wrote). */
function windowEndsAt(conv) {
  const last = Number(conv && conv.last_inbound_at) || 0;
  return last ? last + WINDOW_MS : null;
}
function windowOpen(conv, now = Date.now()) {
  const end = windowEndsAt(conv);
  return !!end && now < end;
}
/** Open, but closing within 2 hours (the "expiring" filter). */
function windowExpiring(conv, now = Date.now()) {
  const end = windowEndsAt(conv);
  return !!end && now < end && end - now <= EXPIRING_MS;
}

/** What WhatsApp accepts, by our message kind. */
const MEDIA_TYPES = {
  image: ['image/jpeg', 'image/png'],
  audio: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'],
  video: ['video/mp4', 'video/3gpp'],
  document: [
    'application/pdf', 'text/plain', 'text/csv',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ],
};
function kindForMime(mime) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  for (const [kind, list] of Object.entries(MEDIA_TYPES)) if (list.includes(m)) return { kind, mime: m };
  return null;
}

/** AI answers carry [1]-style citation markers; they mean nothing on a phone. */
function plainForWhatsApp(text) {
  return String(text || '').replace(/\s*\[\d+\]/g, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 4096);
}

function to(conv) {
  return String(conv.external_user_id || '');
}

async function sendTextRaw(dataDir, account, conv, text) {
  return graph.sendMessage(tokenOf(dataDir, account), account.phone_number_id, to(conv), {
    type: 'text', text: { body: String(text).slice(0, 4096), preview_url: false },
  });
}

/** Upload then send a file. Returns { wamid, mediaId, kind, mime }. */
async function sendFileRaw(dataDir, account, conv, { buffer, mime, filename, caption }) {
  const k = kindForMime(mime);
  if (!k) throw new graph.GraphError('WhatsApp can\'t send this type of file. Use a photo (JPG/PNG), PDF, Office file, MP4 video or audio.', { status: 400 });
  const token = tokenOf(dataDir, account);
  const mediaId = await graph.uploadMedia(token, account.phone_number_id, { buffer, mime: k.mime, filename });
  const body = { id: mediaId };
  if (caption && k.kind !== 'audio') body.caption = String(caption).slice(0, 1024);
  if (k.kind === 'document' && filename) body.filename = String(filename).slice(0, 240);
  const wamid = await graph.sendMessage(token, account.phone_number_id, to(conv), { type: k.kind, [k.kind]: body });
  return { wamid, mediaId, kind: k.kind, mime: k.mime };
}

/** "Hi {{1}}" + ["Priya"] → "Hi Priya" (for the copy we keep in the thread). */
function renderTemplate(body, params) {
  return String(body || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => {
    const v = params[Number(n) - 1];
    return v == null || v === '' ? m : String(v);
  });
}

/** Check the variables, then send an approved template. Returns { wamid, text }. */
async function sendTemplateRaw(dataDir, account, conv, template, params) {
  const need = templateVarCount(template.body);
  const values = (Array.isArray(params) ? params : []).slice(0, need).map((v) => String(v == null ? '' : v).trim().slice(0, 1000));
  if (values.length < need || values.some((v) => !v)) {
    throw new graph.GraphError(`Fill in all ${need} template variable${need === 1 ? '' : 's'}.`, { status: 400 });
  }
  if (values.some((v) => /[\n\t]|\s{5,}/.test(v))) {
    throw new graph.GraphError('Template variables can\'t contain line breaks, tabs or long runs of spaces.', { status: 400 });
  }
  const payload = { type: 'template', template: { name: template.name, language: { code: template.language } } };
  if (need) payload.template.components = [{ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) }];
  const wamid = await graph.sendMessage(tokenOf(dataDir, account), account.phone_number_id, to(conv), payload);
  return { wamid, text: renderTemplate(template.body, values) || `Template: ${template.name}` };
}

/** Every message is logged (never its text): sent or not, and how long it took. */
const logged = (name, fn) => (...args) => require('../reliability/events').time('whatsapp', name, () => fn(...args));
const sendText = logged('text', sendTextRaw);
const sendFile = logged('file', sendFileRaw);
const sendTemplate = logged('template', sendTemplateRaw);

module.exports = {
  WINDOW_MS, windowEndsAt, windowOpen, windowExpiring, kindForMime, MEDIA_TYPES,
  plainForWhatsApp, sendText, sendFile, sendTemplate, renderTemplate,
};
