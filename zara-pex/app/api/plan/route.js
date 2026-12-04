import { streamChat } from '../../../lib/nvidia';
import { ndjsonStream } from '../../../lib/stream';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM = `You are Zara Pex's planner. Turn the user's goal into a clear, actionable plan in Markdown.
- Start with a one-line objective.
- Break it into phases with "## " headings when the goal is large; otherwise a single list.
- Use a numbered or checkbox list ("- [ ] task") of concrete, specific steps in sensible order.
- Note key decisions, owners or dependencies in-line when useful, and add a short "Timeline" or "First 3 things to do" at the end.
- Be realistic and concise. Do not invent facts, dates, prices or names the user didn't give.`;

export async function POST(req) {
  const g = gate(req, { bucket: 'plan', limit: 20, windowMs: 60000 });
  if (g.res) return g.res;
  const { message, history = [] } = await req.json().catch(() => ({}));
  if (!message || !String(message).trim()) return Response.json({ error: 'Describe a goal to plan.' }, { status: 400 });
  const messages = [{ role: 'system', content: SYSTEM }, ...(Array.isArray(history) ? history.slice(-6) : []), { role: 'user', content: `Make a plan for: ${String(message)}` }];
  return ndjsonStream(async (send) => {
    await streamChat({ messages, temperature: 0.4, maxTokens: 1600, thinking: false, onToken: (t) => send({ t: 'token', v: t }) });
  });
}
