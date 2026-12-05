import { composeDeck } from '../../../lib/deck';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req) {
  const g = gate(req, { bucket: 'deck', limit: 10, windowMs: 60000 });
  if (g.res) return g.res;
  const { prompt } = await req.json().catch(() => ({}));
  if (!prompt || !String(prompt).trim()) return Response.json({ error: 'Describe the deck you want.' }, { status: 400 });
  try {
    const { spec, outline } = await composeDeck(String(prompt));
    return Response.json({ spec, outline });
  } catch (e) {
    return Response.json({ error: String((e && e.message) || e).slice(0, 200) }, { status: 500 });
  }
}
