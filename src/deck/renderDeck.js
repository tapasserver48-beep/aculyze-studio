'use strict';
/**
 * Deck Designer renderer: a normalised deck spec → a real, editable .pptx
 * (pptxgenjs), with themes, nine layouts and native PowerPoint charts. Runs the
 * same locally and on Render — no Python, no headless browser.
 *
 * Design system (palettes, layout intent, chart guidance) is ported from the
 * MIT-licensed powerpoint-deck-designer skill; all rendering code here is new.
 */
const PptxGenJS = require('pptxgenjs');
const { getTheme, chartPalette, luminance } = require('./themes');
const { normalizeDeck } = require('./spec');

const W = 13.33;
const H = 7.5;
const M = 0.7; // side margin
const NOFILL_LINE = { type: 'none' };

/** White on a dark fill, otherwise the theme's own ink. */
function inkOn(bg, theme) {
  return luminance(bg) < 0.55 ? 'FFFFFF' : theme.colors.text;
}

function render(pptx, deck, theme) {
  const c = theme.colors;
  const F = theme.fonts;
  const S = theme.sizes;
  const palette = chartPalette(theme);
  const coverBg = theme.isDark ? c.surface : c.primary;
  const coverInk = inkOn(coverBg, theme);

  const bg = (slide, color) => { slide.background = { color }; };

  // Standard content header: kicker bar + title; returns the y below it.
  const header = (slide, title) => {
    bg(slide, c.background);
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.16, h: H, fill: { color: c.primary }, line: NOFILL_LINE });
    if (title) {
      slide.addText(title, { x: M, y: 0.45, w: W - M * 2, h: 0.9, fontSize: S.heading, bold: true, color: c.primary, fontFace: F.heading, valign: 'middle', fit: 'shrink' });
      slide.addShape(pptx.ShapeType.rect, { x: M, y: 1.33, w: 0.9, h: 0.06, fill: { color: c.accent }, line: NOFILL_LINE });
    }
    return 1.7;
  };

  const footer = (slide, idx) => {
    slide.addText(deck.title, { x: M, y: H - 0.5, w: W - 2.4, h: 0.33, fontSize: 9, color: c.muted, fontFace: F.body });
    slide.addText(String(idx + 1), { x: W - 1.5, y: H - 0.5, w: 0.8, h: 0.33, fontSize: 9, color: c.muted, fontFace: F.body, align: 'right' });
  };

  const bulletsText = (bullets, { size = S.body, color = c.text } = {}) =>
    bullets.map((b) => ({ text: b, options: { fontSize: size, color, fontFace: F.body, bullet: { code: '2022', indent: 20 }, paraSpaceAfter: 10, breakLine: true } }));

  // ---- layouts ----
  const layouts = {
    title(slide, s) {
      bg(slide, coverBg);
      slide.addShape(pptx.ShapeType.ellipse, { x: W - 4.2, y: -2, w: 6, h: 6, fill: { color: c.accent, transparency: 82 }, line: NOFILL_LINE });
      slide.addShape(pptx.ShapeType.rect, { x: M, y: 2.9, w: 1.2, h: 0.09, fill: { color: c.accent }, line: NOFILL_LINE });
      slide.addText(s.title || deck.title, { x: M, y: 1.3, w: W - 3.2, h: 1.5, fontSize: S.title, bold: true, color: coverInk, fontFace: F.heading, valign: 'bottom', fit: 'shrink' });
      if (s.subtitle) slide.addText(s.subtitle, { x: M, y: 3.15, w: W - 3.2, h: 1.2, fontSize: S.subtitle, color: coverInk, fontFace: F.body, valign: 'top', transparency: 10 });
      const meta = [s.author, s.date].filter(Boolean).join('   ·   ');
      if (meta) slide.addText(meta, { x: M, y: H - 1, w: W - M * 2, h: 0.5, fontSize: S.caption + 2, color: coverInk, fontFace: F.body, transparency: 20 });
    },
    section(slide, s) {
      bg(slide, c.primary);
      const ink = inkOn(c.primary, theme);
      slide.addShape(pptx.ShapeType.rect, { x: M, y: 3.1, w: 1.4, h: 0.1, fill: { color: c.accent }, line: NOFILL_LINE });
      slide.addText(s.title || '', { x: M, y: 2.0, w: W - M * 2, h: 1.1, fontSize: S.title - 2, bold: true, color: ink, fontFace: F.heading, valign: 'bottom', fit: 'shrink' });
      if (s.subtitle) slide.addText(s.subtitle, { x: M, y: 3.35, w: W - M * 2, h: 1, fontSize: S.subtitle, color: ink, fontFace: F.body, transparency: 15 });
    },
    content(slide, s) {
      const y = header(slide, s.title);
      if (s.bullets && s.bullets.length) {
        slide.addText(bulletsText(s.bullets), { x: M, y, w: W - M * 2, h: H - y - 0.7, valign: 'top', lineSpacingMultiple: 1.1 });
      } else if (s.body) {
        slide.addText(s.body, { x: M, y, w: W - M * 2, h: H - y - 0.7, fontSize: S.body + 2, color: c.text, fontFace: F.body, valign: 'top', lineSpacingMultiple: 1.15 });
      }
    },
    'two-column'(slide, s) {
      const y = header(slide, s.title);
      const colW = (W - M * 2 - 0.5) / 2;
      s.columns.forEach((col, i) => {
        const x = M + i * (colW + 0.5);
        slide.addShape(pptx.ShapeType.rect, { x, y, w: colW, h: H - y - 0.7, fill: { color: c.surface }, line: NOFILL_LINE });
        let yy = y + 0.25;
        if (col.title) { slide.addText(col.title, { x: x + 0.3, y: yy, w: colW - 0.6, h: 0.5, fontSize: S.body + 3, bold: true, color: c.primary, fontFace: F.heading }); yy += 0.6; }
        if (col.bullets && col.bullets.length) slide.addText(bulletsText(col.bullets, { size: S.body - 1 }), { x: x + 0.3, y: yy, w: colW - 0.6, h: H - yy - 0.9, valign: 'top' });
        else if (col.body) slide.addText(col.body, { x: x + 0.3, y: yy, w: colW - 0.6, h: H - yy - 0.9, fontSize: S.body, color: c.text, fontFace: F.body, valign: 'top' });
      });
    },
    cards(slide, s) {
      const y = header(slide, s.title);
      const cards = s.cards.length ? s.cards : [{ title: '', body: '' }];
      const perRow = cards.length <= 3 ? cards.length : (cards.length === 4 ? 2 : 3);
      const rows = Math.ceil(cards.length / perRow);
      const gap = 0.35;
      const cw = (W - M * 2 - gap * (perRow - 1)) / perRow;
      const ch = (H - y - 0.7 - gap * (rows - 1)) / rows;
      cards.forEach((card, i) => {
        const r = Math.floor(i / perRow);
        const cCol = i % perRow;
        const x = M + cCol * (cw + gap);
        const cy = y + r * (ch + gap);
        slide.addShape(pptx.ShapeType.roundRect, { x, y: cy, w: cw, h: ch, rectRadius: 0.08, fill: { color: c.surface }, line: { color: c.primary, width: 1, transparency: 55 } });
        slide.addShape(pptx.ShapeType.rect, { x, y: cy, w: cw, h: 0.08, fill: { color: c.accent }, line: NOFILL_LINE });
        if (card.title) slide.addText(card.title, { x: x + 0.25, y: cy + 0.22, w: cw - 0.5, h: 0.55, fontSize: S.body + 2, bold: true, color: c.primary, fontFace: F.heading, valign: 'top', fit: 'shrink' });
        if (card.body) slide.addText(card.body, { x: x + 0.25, y: cy + 0.85, w: cw - 0.5, h: ch - 1.05, fontSize: S.body - 3, color: c.text, fontFace: F.body, valign: 'top', fit: 'shrink' });
      });
    },
    agenda(slide, s) {
      const y = header(slide, s.title || 'Agenda');
      const items = s.items.length ? s.items : [''];
      const rowH = Math.min(0.9, (H - y - 0.7) / items.length);
      items.forEach((it, i) => {
        const ry = y + i * rowH;
        slide.addShape(pptx.ShapeType.ellipse, { x: M, y: ry + (rowH - 0.5) / 2, w: 0.5, h: 0.5, fill: { color: c.accent }, line: NOFILL_LINE });
        slide.addText(String(i + 1), { x: M, y: ry + (rowH - 0.5) / 2, w: 0.5, h: 0.5, fontSize: 15, bold: true, color: inkOn(c.accent, theme), fontFace: F.heading, align: 'center', valign: 'middle' });
        slide.addText(it, { x: M + 0.75, y: ry, w: W - M * 2 - 0.75, h: rowH, fontSize: S.body + 1, color: c.text, fontFace: F.body, valign: 'middle', fit: 'shrink' });
      });
    },
    quote(slide, s) {
      bg(slide, c.surface);
      slide.addText('“', { x: M - 0.1, y: 0.8, w: 2, h: 1.6, fontSize: 120, bold: true, color: c.accent, fontFace: F.heading });
      slide.addText(s.quote || '', { x: M + 0.2, y: 2.4, w: W - M * 2 - 0.4, h: 2.6, fontSize: 30, italic: true, color: c.text, fontFace: F.heading, valign: 'middle', fit: 'shrink' });
      if (s.attribution) slide.addText(`— ${s.attribution}`, { x: M + 0.2, y: H - 1.4, w: W - M * 2 - 0.4, h: 0.6, fontSize: S.subtitle - 4, color: c.muted, fontFace: F.body });
    },
    closing(slide, s) {
      bg(slide, coverBg);
      slide.addShape(pptx.ShapeType.rect, { x: M, y: 3.0, w: 1.2, h: 0.09, fill: { color: c.accent }, line: NOFILL_LINE });
      slide.addText(s.title || 'Thank you', { x: M, y: 1.6, w: W - M * 2, h: 1.3, fontSize: S.title, bold: true, color: coverInk, fontFace: F.heading, valign: 'bottom', fit: 'shrink' });
      if (s.subtitle) slide.addText(s.subtitle, { x: M, y: 3.25, w: W - M * 2, h: 1, fontSize: S.subtitle, color: coverInk, fontFace: F.body, transparency: 10 });
      if (s.contact) slide.addText(s.contact, { x: M, y: H - 1.1, w: W - M * 2, h: 0.6, fontSize: S.body, color: coverInk, fontFace: F.body, transparency: 15 });
    },
    chart(slide, s) {
      const y = header(slide, s.title);
      const ch = s.chart;
      if (!ch || !ch.categories.length || !ch.series.length) {
        slide.addText('No chart data provided.', { x: M, y, w: W - M * 2, h: 1, fontSize: S.body, color: c.muted, fontFace: F.body });
        return;
      }
      const data = ch.series.map((ser) => ({ name: ser.name, labels: ch.categories, values: ser.values }));
      const labelColor = theme.isDark ? 'FFFFFF' : c.text;
      const opts = {
        x: M, y: y + 0.1, w: W - M * 2, h: H - y - 0.8,
        chartColors: palette,
        showLegend: ch.show_legend && (ch.series.length > 1 || ch.type === 'pie' || ch.type === 'donut'),
        legendPos: 'b', legendColor: labelColor, legendFontFace: F.body, legendFontSize: 11,
        showTitle: false,
        catAxisLabelColor: labelColor, valAxisLabelColor: labelColor,
        catAxisLabelFontFace: F.body, valAxisLabelFontFace: F.body,
        dataLabelColor: (ch.type === 'pie' || ch.type === 'donut') ? 'FFFFFF' : labelColor,
        dataLabelFontFace: F.body, dataLabelFontSize: 10,
      };
      let type = pptx.ChartType.bar;
      if (ch.type === 'column') { type = pptx.ChartType.bar; opts.barDir = 'col'; }
      else if (ch.type === 'bar') { type = pptx.ChartType.bar; opts.barDir = 'bar'; }
      else if (ch.type === 'line') { type = pptx.ChartType.line; opts.lineDataSymbol = 'circle'; opts.lineSize = 2; }
      else if (ch.type === 'pie') { type = pptx.ChartType.pie; opts.showPercent = ch.show_data_labels; opts.showValue = false; }
      else if (ch.type === 'donut') { type = pptx.ChartType.doughnut; opts.holeSize = 55; opts.showPercent = ch.show_data_labels; }
      if ((ch.type === 'bar' || ch.type === 'column')) {
        opts.showValue = ch.show_data_labels;
        opts.barGrouping = ch.stacked === '100' ? 'percentStacked' : (ch.stacked ? 'stacked' : 'clustered');
      }
      slide.addChart(type, data, opts);
    },
  };

  deck.slides.forEach((s, idx) => {
    const slide = pptx.addSlide();
    (layouts[s.layout] || layouts.content)(slide, s);
    if (s.layout !== 'title' && s.layout !== 'section') footer(slide, idx);
    if (s.notes) slide.addNotes(s.notes);
  });
}

/**
 * Render a deck spec to a .pptx buffer.
 * @param {object} rawSpec  deck spec (will be normalised)
 * @param {{ theme?: string }} [opts]  force a theme slug
 * @returns {Promise<{ buffer: Buffer, deck: object, theme: string, warnings: string[], slideCount: number }>}
 */
async function renderDeck(rawSpec, opts = {}) {
  const { deck, warnings } = normalizeDeck(rawSpec, { theme: opts.theme });
  const theme = getTheme(deck.theme);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = deck.title;
  pptx.author = 'Aculyze Deck Designer';
  render(pptx, deck, theme);
  const buffer = await pptx.write({ outputType: 'nodebuffer' });
  return { buffer, deck, theme: deck.theme, warnings, slideCount: deck.slides.length };
}

module.exports = { renderDeck };
