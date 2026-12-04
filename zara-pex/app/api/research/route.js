import { research } from '../../../lib/research';
import { ndjsonStream } from '../../../lib/stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req) {
  const { message } = await req.json().catch(() => ({}));
  if (!message || !String(message).trim()) return Response.json({ error: 'Give a topic to research.' }, { status: 400 });
  return ndjsonStream(async (send) => {
    const { sources } = await research(String(message), {
      onTrail: (v) => send({ t: 'trail', v }),
      onToken: (v) => send({ t: 'token', v }),
    });
    if (sources && sources.length) send({ t: 'sources', v: sources });
  });
}
