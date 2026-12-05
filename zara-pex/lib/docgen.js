// Document generators for Zara Pex: Markdown -> PDF (pdf-lib) / DOCX (docx),
// and a deck spec -> PPTX (pptxgenjs). All pure-JS so they run on Vercel's
// serverless functions. Nothing is stored; a Buffer is returned to download.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as docx from 'docx';
import PptxGenJS from 'pptxgenjs';

const ACCENT = { r: 0.788, g: 0.392, b: 0.259 }; // #c96442

/* ---------- shared Markdown -> blocks ---------- */
export function parseBlocks(md) {
  const out = [];
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) { i++; const buf = []; while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++; } i++; out.push({ type: 'code', text: buf.join('\n') }); continue; }
    const h = line.match(/^(#{1,3})\s+(.*)/); if (h) { out.push({ type: `h${h[1].length}`, text: h[2].trim() }); i++; continue; }
    const ul = line.match(/^\s*[-*•]\s+(.*)/); if (ul) { out.push({ type: 'bullet', text: ul[1].trim() }); i++; continue; }
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/); if (ol) { out.push({ type: 'number', text: ol[1].trim() }); i++; continue; }
    if (!line.trim()) { i++; continue; }
    const para = [line]; i++;
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|\s*[-*•]\s|\s*\d+[.)]\s)/.test(lines[i])) { para.push(lines[i]); i++; }
    out.push({ type: 'p', text: para.join(' ').trim() });
  }
  return out;
}
const stripInline = (s) => String(s || '')
  .replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1')
  .replace(/`(.+?)`/g, '$1').replace(/\[(.+?)\]\((.+?)\)/g, '$1');
// ASCII-only for pdf-lib standard fonts (WinAnsi).
const ascii = (s) => stripInline(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x09\x0A\x20-\x7E]/g, '');

/* ---------- PDF (pdf-lib, manual layout + pagination) ---------- */
function wrap(text, font, size, maxW) {
  const words = String(text).split(/\s+/);
  const lines = []; let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(t, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

export async function renderPdf({ title, markdown }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const W = 595.28, H = 841.89, M = 56;
  const maxW = W - M * 2;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const ink = rgb(0.16, 0.15, 0.13);
  const acc = rgb(ACCENT.r, ACCENT.g, ACCENT.b);
  const space = (h) => { if (y - h < M) { page = doc.addPage([W, H]); y = H - M; } };
  const draw = (text, { f = font, size = 11, color = ink, indent = 0, gap = 4, lh = 1.35 } = {}) => {
    for (const ln of wrap(ascii(text), f, size, maxW - indent)) {
      space(size * lh);
      page.drawText(ln, { x: M + indent, y: y - size, size, font: f, color });
      y -= size * lh;
    }
    y -= gap;
  };

  // Title
  draw(title || 'Document', { f: bold, size: 20, color: acc, gap: 10 });
  for (const b of parseBlocks(markdown)) {
    if (b.type === 'h1') draw(b.text, { f: bold, size: 16, color: acc, gap: 6 });
    else if (b.type === 'h2') draw(b.text, { f: bold, size: 13.5, gap: 5 });
    else if (b.type === 'h3') draw(b.text, { f: bold, size: 12, gap: 4 });
    else if (b.type === 'bullet') { space(13); page.drawText('•', { x: M + 6, y: y - 11, size: 11, font, color: acc }); draw(b.text, { indent: 18, gap: 3 }); }
    else if (b.type === 'number') draw(b.text, { indent: 18, gap: 3 });
    else if (b.type === 'code') draw(b.text, { f: mono, size: 9.5, color: rgb(0.3, 0.3, 0.3), gap: 6 });
    else draw(b.text, { gap: 7 });
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

/* ---------- DOCX (docx) ---------- */
function docxRuns(text) {
  // light inline bold: **x**
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((p) => {
    const m = p.match(/^\*\*([^*]+)\*\*$/);
    return new docx.TextRun({ text: m ? m[1] : stripInline(p), bold: !!m });
  });
}
export async function renderDocx({ title, markdown }) {
  const { Paragraph, HeadingLevel, Document, Packer } = docx;
  const children = [new Paragraph({ heading: HeadingLevel.TITLE, children: docxRuns(title || 'Document') })];
  for (const b of parseBlocks(markdown)) {
    if (b.type === 'h1') children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: docxRuns(b.text) }));
    else if (b.type === 'h2') children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: docxRuns(b.text) }));
    else if (b.type === 'h3') children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: docxRuns(b.text) }));
    else if (b.type === 'bullet') children.push(new Paragraph({ bullet: { level: 0 }, children: docxRuns(b.text) }));
    else if (b.type === 'number') children.push(new Paragraph({ numbering: { reference: 'num', level: 0 }, children: docxRuns(b.text) }));
    else if (b.type === 'code') children.push(new Paragraph({ children: [new docx.TextRun({ text: b.text, font: 'Consolas', size: 19 })] }));
    else children.push(new Paragraph({ spacing: { after: 140 }, children: docxRuns(b.text) }));
  }
  const document = new Document({
    numbering: { config: [{ reference: 'num', levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: docx.AlignmentType.START }] }] },
    sections: [{ children }],
  });
  return docx.Packer.toBuffer(document);
}

/* ---------- PPTX (pptxgenjs) ---------- */
export async function renderPptx(spec) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = spec.title || 'Presentation';
  const W = 13.33, M = 0.8;
  const PRIMARY = 'C96442', INK = '2A2722', BG = 'FAF9F5', LIGHT = 'F0EEE6';
  const slides = Array.isArray(spec.slides) && spec.slides.length ? spec.slides : [{ layout: 'title', title: spec.title || 'Presentation' }];

  slides.forEach((s, idx) => {
    const slide = pptx.addSlide();
    const layout = String(s.layout || 'content').toLowerCase();
    if (layout === 'title' || layout === 'closing') {
      slide.background = { color: PRIMARY };
      slide.addText(String(s.title || spec.title || ''), { x: M, y: 2.4, w: W - M * 2, h: 1.6, fontSize: 40, bold: true, color: 'FFFFFF', fontFace: 'Arial', valign: 'bottom', fit: 'shrink' });
      if (s.subtitle) slide.addText(String(s.subtitle), { x: M, y: 4.1, w: W - M * 2, h: 1, fontSize: 20, color: 'FFE9DF', fontFace: 'Arial' });
    } else if (layout === 'section') {
      slide.background = { color: LIGHT };
      slide.addShape(pptx.ShapeType.rect, { x: M, y: 3.1, w: 1.3, h: 0.09, fill: { color: PRIMARY }, line: { type: 'none' } });
      slide.addText(String(s.title || ''), { x: M, y: 2.1, w: W - M * 2, h: 1, fontSize: 34, bold: true, color: PRIMARY, fontFace: 'Arial', valign: 'bottom', fit: 'shrink' });
    } else {
      slide.background = { color: BG };
      slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.18, h: 7.5, fill: { color: PRIMARY }, line: { type: 'none' } });
      slide.addText(String(s.title || ''), { x: M, y: 0.5, w: W - M * 2, h: 0.9, fontSize: 26, bold: true, color: PRIMARY, fontFace: 'Arial', valign: 'middle', fit: 'shrink' });
      const bullets = Array.isArray(s.bullets) ? s.bullets.filter(Boolean) : null;
      if (bullets && bullets.length) {
        slide.addText(bullets.map((t) => ({ text: String(t), options: { bullet: { code: '2022', indent: 18 }, paraSpaceAfter: 10 } })), { x: M, y: 1.6, w: W - M * 2, h: 5.3, fontSize: 18, color: INK, fontFace: 'Arial', valign: 'top' });
      } else if (s.body) {
        slide.addText(String(s.body), { x: M, y: 1.6, w: W - M * 2, h: 5.3, fontSize: 18, color: INK, fontFace: 'Arial', valign: 'top' });
      }
    }
    if (layout !== 'title' && layout !== 'section') slide.addText(String(idx + 1), { x: W - 0.8, y: 7.0, w: 0.5, h: 0.3, fontSize: 10, color: '9A968C', align: 'right' });
  });
  return pptx.write({ outputType: 'nodebuffer' });
}

export const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const fileStem = (s) => String(s || 'zara-pex').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'zara-pex';
