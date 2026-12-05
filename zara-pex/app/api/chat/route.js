import { streamChat } from '../../../lib/nvidia';
import { ndjsonStream } from '../../../lib/stream';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM = 'You are Zara Pex, a helpful, concise assistant. Use Markdown. Be direct and accurate; if you are unsure or a fact may be out of date, say so rather than guessing.';

export async function POST(req) {
  const g = gate(req, { bucket: 'chat', limit: 30, windowMs: 60000 });
  if (g.res) return g.res;
  const { message, history = [], images = [] } = await req.json().catch(() => ({}));
  const hasImages = Array.isArray(images) && images.length > 0;
  if ((!message || !String(message).trim()) && !hasImages) return Response.json({ error: 'A message is required.' }, { status: 400 });
  // When images are attached, send multimodal content to the vision model.
  const userContent = hasImages
    ? [{ type: 'text', text: String(message || 'Describe / use the attached image(s).') }, ...images.slice(0, 4).map((url) => ({ type: 'image_url', image_url: { url } }))]
    : String(message);
  const messages = [{ role: 'system', content: SYSTEM }, ...(Array.isArray(history) ? history.slice(-8) : []), { role: 'user', content: userContent }];
  return ndjsonStream(async (send) => {
    // thinking: true streams the model's real reasoning as `reason` events,
    // which the client shows in a collapsible "Thinking" block.
    await streamChat({
      messages, temperature: 0.7, maxTokens: 1800, thinking: true,
      onReason: (t) => send({ t: 'reason', v: t }),
      onToken: (t) => send({ t: 'token', v: t }),
    });
  });
}
