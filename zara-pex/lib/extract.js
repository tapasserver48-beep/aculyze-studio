// Extract readable text from an uploaded document (PDF / DOCX / text-like).
// Runs server-side, processes in memory, stores nothing.
import mammoth from 'mammoth';

export async function extractText({ name = '', type = '', dataB64 = '' }) {
  const buf = Buffer.from(dataB64, 'base64');
  const n = String(name).toLowerCase();
  const t = String(type).toLowerCase();

  if (t === 'application/pdf' || n.endsWith('.pdf')) {
    const { getDocumentProxy, extractText: pdfExtract } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await pdfExtract(pdf, { mergePages: true });
    return String(text || '');
  }
  if (n.endsWith('.docx') || t.includes('wordprocessingml')) {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return String(value || '');
  }
  // txt, md, csv, json, source code, etc.
  return buf.toString('utf8');
}
