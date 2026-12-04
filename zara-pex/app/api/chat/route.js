import { streamChat } from '../../../lib/nvidia';
import { ndjsonStream } from '../../../lib/stream';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM = 'You are Zara Pex, a helpful, concise assistant. Use Markdown. Be direct and accurate; if you are unsure or a fact may be out of date, say so rather than guessing.';

export async function POST(req) {
  const g = gate(req, { bucket: 'chat', limit: 30, windowMs: 60000 });
  if (g.res) return g.res;
  const { message, history = [] } = await req.json().catch(() => ({}));
  if (!message || !String(message).trim()) return Response.json({ error: 'A message is required.' }, { status: 400 });
  const messages = [{ role: 'system', content: SYSTEM }, ...(Array.isArray(history) ? history.slice(-8) : []), { role: 'user', content: String(message) }];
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
