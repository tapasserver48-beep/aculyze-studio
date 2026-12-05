import { extractText } from '../../../lib/extract';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_OUT = 60000; // cap extracted text fed into a prompt

export async function POST(req) {
  const g = gate(req, { bucket: 'extract', limit: 20, windowMs: 60000 });
  if (g.res) return g.res;
  const { name, type, data } = await req.json().catch(() => ({}));
  if (!data) return Response.json({ error: 'No file data.' }, { status: 400 });
  try {
    const text = (await extractText({ name, type, dataB64: data })).replace(/\u0000/g, '').trim();
    return Response.json({ name, text: text.slice(0, MAX_OUT), truncated: text.length > MAX_OUT });
  } catch (e) {
    return Response.json({ error: `Could not read ${name || 'the file'}: ${String((e && e.message) || e).slice(0, 160)}` }, { status: 500 });
  }
}
