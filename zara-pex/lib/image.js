// Image-generation provider dispatcher for Zara Pex.
// Uses Replicate (reliable, hosts FLUX) when REPLICATE_API_TOKEN is set;
// otherwise falls back to NVIDIA. Returns an image URL or data: URL the <img>
// can render directly.
import { generateImage as generateImageNvidia } from './nvidia';

const REPLICATE_MODEL = process.env.REPLICATE_MODEL || 'black-forest-labs/flux-schnell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function imageProvider() { return process.env.REPLICATE_API_TOKEN ? 'replicate' : 'nvidia'; }

async function generateImageReplicate({ prompt, aspect = '1:1', signal }) {
  const token = process.env.REPLICATE_API_TOKEN;
  const input = { prompt: String(prompt || '').slice(0, 1500), aspect_ratio: aspect, output_format: 'png', num_outputs: 1 };
  const res = await fetch(`https://api.replicate.com/v1/models/${REPLICATE_MODEL}/predictions`, {
    method: 'POST',
    // Prefer: wait → Replicate holds the connection until the image is ready
    // (up to 60s), so most requests need no polling.
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'wait=60' },
    body: JSON.stringify({ input }),
    signal,
  });
  if (res.status === 401) throw new Error('Replicate rejected the API token (REPLICATE_API_TOKEN).');
  if (!res.ok) throw new Error(`Replicate error (HTTP ${res.status}): ${(await res.text().catch(() => '')).slice(0, 160)}`);
  let pred = await res.json();

  // If it didn't finish within the wait window, poll the prediction URL.
  const deadline = Date.now() + 90000;
  while (pred && pred.status && !['succeeded', 'failed', 'canceled'].includes(pred.status) && Date.now() < deadline) {
    await sleep(1500);
    if (signal && signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const g = await fetch(pred.urls && pred.urls.get, { headers: { Authorization: `Bearer ${token}` }, signal });
    pred = await g.json();
  }
  if (!pred || pred.status !== 'succeeded') throw new Error(`Replicate ${(pred && pred.status) || 'timed out'}: ${(pred && pred.error) || ''}`.trim().slice(0, 160));
  const out = Array.isArray(pred.output) ? pred.output[0] : pred.output;
  if (!out || typeof out !== 'string') throw new Error('Replicate returned no image.');
  return out; // temporary https://replicate.delivery/... URL (renders directly)
}

/** Generate an image with the configured provider → URL or data: URL. */
export async function generateImage(opts) {
  if (process.env.REPLICATE_API_TOKEN) return generateImageReplicate(opts);
  return generateImageNvidia(opts);
}
