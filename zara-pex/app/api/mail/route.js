import { streamChat } from '../../../lib/nvidia';
import { ndjsonStream } from '../../../lib/stream';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM = `You are Zara Pex's email writer. Draft or polish an email from the user's request. Draft ONLY — nothing is sent.
- Output Markdown as:
  **Subject:** <a crisp, non-clickbait subject>

  <the email body>
- Match the tone the user asks for (default: warm and professional). Keep it concise and skimmable.
- Use a placeholder like [Name] only when the recipient isn't given. Do not invent facts, figures, links or commitments the user didn't provide.
- End with a natural sign-off; use [Your name] if the sender isn't given.`;

export async function POST(req) {
  const g = gate(req, { bucket: 'mail', limit: 20, windowMs: 60000 });
  if (g.res) return g.res;
  const { message, history = [] } = await req.json().catch(() => ({}));
  if (!message || !String(message).trim()) return Response.json({ error: 'Describe the email to draft.' }, { status: 400 });
  const messages = [{ role: 'system', content: SYSTEM }, ...(Array.isArray(history) ? history.slice(-6) : []), { role: 'user', content: String(message) }];
  return ndjsonStream(async (send) => {
    await streamChat({ messages, temperature: 0.5, maxTokens: 900, thinking: false, onToken: (t) => send({ t: 'token', v: t }) });
  });
}
