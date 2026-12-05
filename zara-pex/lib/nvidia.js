// Standalone NVIDIA client for Zara Pex (chat streaming + non-streaming +
// image generation). Reuses NVIDIA_API_KEY. Server-side only.

const BASE = (process.env.NVIDIA_API_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
const MODEL = process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const IMAGE_BASE = (process.env.NVIDIA_IMAGE_BASE_URL || 'https://ai.api.nvidia.com/v1/genai').replace(/\/$/, '');
// Tried in order; first that returns an image wins. flux.2-klein-4b is fast
// (~8s) and reliable; flux.1-schnell is a fallback.
const IMAGE_MODELS = (process.env.NVIDIA_IMAGE_MODELS || 'black-forest-labs/flux.2-klein-4b,black-forest-labs/flux.1-schnell')
  .split(',').map((s) => s.trim()).filter(Boolean);
const STATUS_BASE = 'https://api.nvcf.nvidia.com/v2/nvcf/pexec/status';

function apiKey() {
  const k = process.env.NVIDIA_API_KEY || '';
  if (!k) throw new Error('NVIDIA_API_KEY is not set. Add it to zara-pex/.env.local.');
  return k;
}

// Length of a message's TEXT only (ignores attached image bytes, which must not
// be counted against — or trimmed by — the text budget).
function msgLen(m) {
  if (typeof m.content === 'string') return m.content.length;
  if (Array.isArray(m.content)) return m.content.reduce((n, p) => n + (p && p.type === 'text' ? (p.text || '').length : 0), 0);
  return 0;
}

// Context-window management: keep the system message(s) plus the most recent
// turns within a character budget (~6k tokens) so long chats never overflow the
// model's context. The most recent turn is always kept (it may carry an image).
function trimMessages(messages, maxChars = 24000) {
  if (!Array.isArray(messages)) return messages;
  const sys = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');
  let total = sys.reduce((n, m) => n + msgLen(m), 0);
  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const len = msgLen(rest[i]);
    if (i !== rest.length - 1 && total + len > maxChars && kept.length) break;
    total += len; kept.unshift(rest[i]);
  }
  return [...sys, ...kept];
}

function buildBody({ messages, temperature = 0.7, maxTokens = 1200, thinking = false, stream = false }) {
  const body = {
    model: MODEL,
    messages: trimMessages(messages),
    temperature,
    top_p: 1,
    max_tokens: Math.max(Number(maxTokens) || 1200, 512),
    stream,
  };
  // Nemotron: turn hidden reasoning off for structured/short answers; on (with a
  // visible "Thinking" stream) for chat. thinking === false disables it.
  if (thinking === false) body.chat_template_kwargs = { enable_thinking: false };
  if (stream) body.stream_options = { include_usage: true }; // final chunk carries token usage
  return body;
}

/** Non-streaming chat → full text. */
export async function chat(opts) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(buildBody({ ...opts, stream: false })),
    signal: opts.signal,
  });
  if (!res.ok) throw new Error(`NVIDIA chat failed (HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return String(data?.choices?.[0]?.message?.content || '');
}

/**
 * Streaming chat. Calls onToken(delta) for answer chunks, onReason(delta) for
 * reasoning chunks (when thinking is on), and onUsage(usage) once at the end.
 * Returns the full answer text.
 */
export async function streamChat(opts) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(buildBody({ ...opts, stream: true })),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) throw new Error(`NVIDIA chat failed (HTTP ${res.status}): ${(await res.text().catch(() => '')).slice(0, 200)}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split('\n\n');
    buf = parts.pop() || '';
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let j; try { j = JSON.parse(payload); } catch { continue; }
      const delta = j?.choices?.[0]?.delta || {};
      if (delta.reasoning_content && opts.onReason) opts.onReason(delta.reasoning_content);
      if (delta.content) { full += delta.content; if (opts.onToken) opts.onToken(delta.content); }
      if (j.usage && opts.onUsage) opts.onUsage(j.usage);
    }
  }
  return full;
}

/** Build the request body for a given image model family. */
function imageBody(model, prompt, { width, height }) {
  const text = String(prompt || '').slice(0, 1500);
  if (/flux\.2/i.test(model)) return { prompt: text, width, height }; // flux.2: cfg_scale must be <=1; its defaults are good
  if (/schnell/i.test(model)) return { prompt: text, width, height, steps: 4, cfg_scale: 0 };
  if (/flux/i.test(model)) return { prompt: text, width, height, steps: 30, cfg_scale: 3.5, mode: 'base' };
  return { text_prompts: [{ text, weight: 1 }], cfg_scale: 5, width, height, steps: 30, samples: 1 };
}

function imageFromData(data) {
  const b64 = data?.artifacts?.[0]?.base64 || data?.data?.[0]?.b64_json || data?.image || null;
  if (b64) return String(b64).startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
  const url = data?.data?.[0]?.url || data?.artifacts?.[0]?.url;
  return url || null;
}

/** Poll an async NVIDIA image request (202) until the image is ready. */
async function pollImage(reqId, headers, signal, deadline) {
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    if (signal && signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const res = await fetch(`${STATUS_BASE}/${reqId}`, { headers, signal });
    if (res.status === 202) continue;
    if (!res.ok) throw new Error(`Image status failed (HTTP ${res.status})`);
    const img = imageFromData(await res.json());
    if (img) return img;
    throw new Error('The image job finished without an image.');
  }
  throw new Error('Image generation timed out.');
}

/** Generate an image → a data: URL (PNG). Tries each model in IMAGE_MODELS and
 * returns the first that succeeds, within a shared deadline (fits Vercel's
 * serverless cap). Handles sync + async (202). */
export async function generateImage({ prompt, width = 1024, height = 1024, signal }) {
  const headers = { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  const deadline = Date.now() + Number(process.env.NVIDIA_IMAGE_TIMEOUT_MS || 55000);
  let lastErr = 'no models available';
  for (const model of IMAGE_MODELS) {
    const remaining = deadline - Date.now();
    if (remaining < 4000) break;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), remaining);
    const onAbort = () => ctl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(`${IMAGE_BASE}/${model}`, { method: 'POST', headers, body: JSON.stringify(imageBody(model, prompt, { width, height })), signal: ctl.signal });
      if (res.status === 202) {
        const reqId = res.headers.get('nvcf-reqid') || res.headers.get('NVCF-REQID');
        if (reqId) { const img = await pollImage(reqId, headers, ctl.signal, deadline); if (img) return img; }
      } else if (res.ok) {
        const img = imageFromData(await res.json());
        if (img) return img;
        lastErr = `${model}: returned no image`;
      } else {
        lastErr = `${model}: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 100)}`;
      }
    } catch (e) {
      if (signal && signal.aborted) throw e;
      lastErr = e && e.name === 'AbortError' ? `${model}: timed out` : `${model}: ${e.message}`;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  throw new Error(`Image generation failed (${lastErr}).`);
}

export { MODEL, IMAGE_MODELS };
