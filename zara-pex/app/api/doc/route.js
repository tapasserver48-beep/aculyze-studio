import { renderPdf, renderDocx, renderPptx, MIME, fileStem } from '../../../lib/docgen';
import { gate } from '../../../lib/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Render a document and return it for download. Nothing is stored.
//   { format: 'pdf'|'docx', markdown, title }  or  { format: 'pptx', spec }
export async function POST(req) {
  const g = gate(req, { bucket: 'doc', limit: 20, windowMs: 60000 });
  if (g.res) return g.res;
  const b = await req.json().catch(() => ({}));
  const format = String(b.format || '').toLowerCase();
  if (!MIME[format]) return Response.json({ error: 'Unsupported format.' }, { status: 400 });
  try {
    let buf; let title;
    if (format === 'pptx') {
      if (!b.spec || !Array.isArray(b.spec.slides)) return Response.json({ error: 'No deck provided.' }, { status: 400 });
      title = b.spec.title || 'presentation';
      buf = await renderPptx(b.spec);
    } else {
      if (!b.markdown || !String(b.markdown).trim()) return Response.json({ error: 'No content to convert.' }, { status: 400 });
      title = b.title || 'document';
      buf = format === 'pdf' ? await renderPdf({ title, markdown: b.markdown }) : await renderDocx({ title, markdown: b.markdown });
    }
    return new Response(buf, {
      headers: {
        'Content-Type': MIME[format],
        'Content-Disposition': `attachment; filename="${fileStem(title)}.${format}"`,
        'Content-Length': String(buf.length),
      },
    });
  } catch (e) {
    return Response.json({ error: `Could not create the ${format.toUpperCase()}: ${String((e && e.message) || e).slice(0, 160)}` }, { status: 500 });
  }
}
