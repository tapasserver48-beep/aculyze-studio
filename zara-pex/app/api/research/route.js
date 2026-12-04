import { research } from '../../../lib/research';
import { ndjsonStream } from '../../../lib/stream';
import { gate } from '../../../lib/guard';
import { cacheGet, cacheSet, cacheKey } from '../../../lib/cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const TTL = 60 * 60 * 1000; // 1 hour

export async function POST(req) {
  const g = gate(req, { bucket: 'research', limit: 10, windowMs: 60000 });
  if (g.res) return g.res;
  const { message } = await req.json().catch(() => ({}));
  if (!message || !String(message).trim()) return Response.json({ error: 'Give a topic to research.' }, { status: 400 });

  const key = cacheKey('research', message);
  const cached = cacheGet(key);
  if (cached) {
    return ndjsonStream(async (send) => {
      send({ t: 'trail', v: 'Answered from a recent cached result.' });
      send({ t: 'token', v: cached.text });
      if (cached.sources && cached.sources.length) send({ t: 'sources', v: cached.sources });
    });
  }

  return ndjsonStream(async (send) => {
    let text = '';
    const { sources, grounded } = await research(String(message), {
      onTrail: (v) => send({ t: 'trail', v }),
      onToken: (v) => { text += v; send({ t: 'token', v }); },
    });
    if (sources && sources.length) send({ t: 'sources', v: sources });
    if (grounded && text.trim()) cacheSet(key, { text, sources }, TTL);
  });
}
