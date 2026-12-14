/**
 * Webhook authenticity for Meta (Phase 05.2 D). Idea from wacrm (MIT).
 *
 * Meta signs every webhook POST with HMAC-SHA256 of the RAW body using the
 * app secret, sent as `X-Hub-Signature-256: sha256=<hex>`.
 *   - Fails closed: no secret configured → nothing is accepted.
 *   - Several secrets (comma-separated META_APP_SECRET) allow rotation.
 *   - Constant-time comparison.
 */
const crypto = require('crypto');

function appSecrets() {
  return String(process.env.META_APP_SECRET || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function verifySignature(rawBody, header, secrets = appSecrets()) {
  if (!secrets.length || !Buffer.isBuffer(rawBody)) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(header || '').trim());
  if (!m) return false;
  const given = Buffer.from(m[1].toLowerCase(), 'hex');
  return secrets.some((secret) => {
    const want = crypto.createHmac('sha256', secret).update(rawBody).digest();
    return want.length === given.length && crypto.timingSafeEqual(want, given);
  });
}

/** GET handshake: the verify token typed into Meta's webhook settings. */
function verifyToken(given) {
  const want = String(process.env.WA_VERIFY_TOKEN || '');
  if (!want || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(want).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { verifySignature, verifyToken, appSecrets };
