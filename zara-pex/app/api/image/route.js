import { generateImage } from '../../../lib/nvidia';
import { gate } from '../../../lib/guard';
import { cacheGet, cacheSet, cacheKey } from '../../../lib/cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const TTL = 60 * 60 * 1000;

export async function POST(req) {
  const g = gate(req, { bucket: 'image', limit: 8, windowMs: 60000 });
  if (g.res) return g.res;
  const { prompt } = await req.json().catch(() => ({}));
  if (!prompt || !String(prompt).trim()) return Response.json({ error: 'Describe an image to generate.' }, { status: 400 });

  const key = cacheKey('image', prompt);
  const cached = cacheGet(key);
  if (cached) return Response.json({ image: cached, cached: true });

  try {
    const image = await generateImage({ prompt: String(prompt) });
    cacheSet(key, image, TTL);
    return Response.json({ image });
  } catch (e) {
    return Response.json({ error: String((e && e.message) || e).slice(0, 300) }, { status: 500 });
  }
}
