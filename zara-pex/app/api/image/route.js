import { generateImage } from '../../../lib/nvidia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req) {
  const { prompt } = await req.json().catch(() => ({}));
  if (!prompt || !String(prompt).trim()) return Response.json({ error: 'Describe an image to generate.' }, { status: 400 });
  try {
    const image = await generateImage({ prompt: String(prompt) });
    return Response.json({ image });
  } catch (e) {
    return Response.json({ error: String((e && e.message) || e).slice(0, 300) }, { status: 500 });
  }
}
