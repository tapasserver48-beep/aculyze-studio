/**
 * Deck Designer page (Phase 05.1): describe a deck, the AI designs it (themed
 * layouts + native charts), preview the slide outline, pick a theme, and
 * download an editable .pptx. Saved decks are listed for reopen / re-download /
 * delete.
 */
import { deckThemes, deckDraft, deckRender, deckList, deckGet, deckDelete } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const LAYOUT_LABEL = {
  title: 'Title', section: 'Section', content: 'Content', 'two-column': 'Two-column',
  cards: 'Cards', agenda: 'Agenda', quote: 'Quote', closing: 'Closing', chart: 'Chart',
};

export function initDeckView({ toast, confirm }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-deck');
  if (!root) return { onOpen: () => {} };

  const state = { running: false, abort: null, themes: null, theme: '', current: null, lastInput: null };

  /* ---------- themes ---------- */
  async function ensureThemes() {
    if (state.themes) return state.themes;
    try { state.themes = (await deckThemes()).themes || []; } catch { state.themes = []; }
    renderThemes();
    return state.themes;
  }
  function renderThemes() {
    const box = $('deckThemes');
    if (!box) return;
    const chip = (slug, name, bg, primary, accent) =>
      `<button type="button" class="deck-theme" role="radio" aria-checked="${state.theme === slug}" data-theme="${esc(slug)}" title="${esc(name)}">
         <span class="deck-theme-sw" style="background:${esc(bg)}"><i style="background:${esc(primary)}"></i><i style="background:${esc(accent)}"></i></span>
         <span class="deck-theme-name">${esc(name)}</span>
       </button>`;
    const auto = `<button type="button" class="deck-theme" role="radio" aria-checked="${state.theme === ''}" data-theme="" title="Let the AI choose">
         <span class="deck-theme-sw deck-theme-auto"><span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span></span><span class="deck-theme-name">Auto</span></button>`;
    box.innerHTML = auto + (state.themes || []).map((t) => chip(t.slug, t.name, t.background, t.primary, t.accent)).join('');
    box.querySelectorAll('.deck-theme').forEach((b) => b.addEventListener('click', () => {
      state.theme = b.dataset.theme || '';
      box.querySelectorAll('.deck-theme').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.theme === state.theme)));
    }));
  }

  /* ---------- generate ---------- */
  function readInput() {
    return {
      topic: $('deckTopic').value.trim(),
      audience: $('deckAudience').value.trim(),
      tone: $('deckTone').value.trim(),
      slideCount: Number($('deckCount').value) || 8,
      source: $('deckSource').value.trim(),
      theme: state.theme || undefined,
    };
  }

  function step(text, cls) {
    const li = document.createElement('li');
    li.className = cls || '';
    li.textContent = text;
    $('deckSteps').appendChild(li);
  }

  async function generate(input) {
    if (state.running) return;
    const err = $('deckError');
    err.hidden = true;
    if (!input.topic) { err.textContent = 'Describe what the deck is about.'; err.hidden = false; return; }
    state.running = true;
    state.lastInput = input;
    state.abort = new AbortController();
    const btn = $('deckRun');
    btn.disabled = true; btn.textContent = 'Designing…';
    $('deckResult').hidden = true;
    const trail = $('deckTrail');
    trail.hidden = false;
    $('deckSteps').innerHTML = '';
    $('deckTrailTitle').textContent = 'Designing your deck…';
    try {
      const r = await deckDraft(input, {
        signal: state.abort.signal,
        onProgress: (p) => { if (p && p.text) step(p.text, p.stage === 'done' ? 'is-done' : ''); },
      });
      $('deckTrailTitle').textContent = `Designed · ${Math.max(1, Math.round((r.tookMs || 0) / 1000))}s`;
      showResult(r.record, { theme: r.theme, warnings: r.warnings, outline: r.outline });
      loadSaved();
    } catch (ex) {
      if (!(ex && ex.name === 'AbortError')) { trail.classList.add('is-failed'); step(ex.message || 'Could not design the deck', 'is-error'); }
    } finally {
      state.running = false;
      btn.disabled = false; btn.textContent = 'Design the deck';
    }
  }

  /* ---------- result ---------- */
  function themeName(slug) {
    const t = (state.themes || []).find((x) => x.slug === slug);
    const words = t ? t.name : String(slug || '').replace(/-/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  function showResult(record, extra = {}) {
    state.current = record;
    const theme = extra.theme || record.theme || '';
    state.theme = theme;
    const warnings = extra.warnings || record.warnings || [];
    const outline = extra.outline || record.outline || (record.deck && record.deck.slides) || [];
    $('deckResultTitle').textContent = record.title || (record.deck && record.deck.title) || 'Deck';
    $('deckResultTheme').textContent = themeName(theme);
    $('deckRegen').hidden = !state.lastInput; // only a deck designed in this visit can be designed again
    const w = $('deckWarnings');
    if (warnings.length) { w.hidden = false; w.innerHTML = warnings.map((x) => `<li>${esc(x)}</li>`).join(''); }
    else { w.hidden = true; w.innerHTML = ''; }
    $('deckOutline').innerHTML = outline.map((s, i) => `
      <li class="deck-slide">
        <span class="deck-slide-n">${i + 1}</span>
        <span class="deck-slide-badge">${esc(LAYOUT_LABEL[s.layout] || s.layout || '')}</span>
        <span class="deck-slide-title">${esc(s.title || (s.layout === 'quote' ? 'Quote' : 'No title'))}</span>
      </li>`).join('');
    $('deckResult').hidden = false;
    renderThemes();
  }

  async function download() {
    if (!state.current) return;
    const btn = $('deckDownload');
    btn.disabled = true; btn.textContent = 'Rendering…';
    try {
      const blob = await deckRender({ id: state.current.id, theme: state.theme || undefined });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(state.current.title || 'deck').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'deck'}.pptx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast && toast('Deck downloaded');
    } catch (ex) {
      toast && toast(ex.message || 'Could not render the deck', 'error');
    } finally {
      btn.disabled = false; btn.textContent = 'Download PowerPoint';
    }
  }

  /* ---------- saved decks ---------- */
  async function loadSaved() {
    const list = $('deckList');
    if (!list) return;
    try {
      const decks = (await deckList()).decks || [];
      if (!decks.length) { list.innerHTML = '<li class="work-empty">No decks yet. Design your first one above.</li>'; return; }
      await ensureThemes();
      list.innerHTML = decks.map((d) => `
        <li class="rp-card" data-id="${esc(d.id)}">
          <button type="button" class="rp-open deck-card-open" data-id="${esc(d.id)}">
            <span class="rp-card-title">${esc(d.title || 'Untitled deck')}</span>
            <span class="rp-card-meta">${d.slideCount} slides${d.theme ? ` · ${esc(themeName(d.theme))}` : ''} · ${esc(relativeTime(d.createdAt))}</span>
          </button>
          <div class="rp-card-actions">
            <button type="button" class="icon-btn ghost deck-card-dl" data-id="${esc(d.id)}" title="Download" aria-label="Download ${esc(d.title || 'this deck')}"><span class="material-symbols-outlined" aria-hidden="true">download</span></button>
            <button type="button" class="icon-btn ghost deck-card-del" data-id="${esc(d.id)}" data-title="${esc(d.title || 'this deck')}" title="Delete" aria-label="Delete ${esc(d.title || 'this deck')}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
          </div>
        </li>`).join('');
      list.querySelectorAll('.deck-card-open').forEach((b) => b.addEventListener('click', () => openDeck(b.dataset.id)));
      list.querySelectorAll('.deck-card-dl').forEach((b) => b.addEventListener('click', async () => {
        try { const blob = await deckRender({ id: b.dataset.id }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'deck.pptx'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000); }
        catch (ex) { toast && toast(ex.message || 'Render failed', 'error'); }
      }));
      list.querySelectorAll('.deck-card-del').forEach((b) => b.addEventListener('click', async () => {
        const ok = await confirm({ title: 'Delete this deck?', detail: `"${b.dataset.title}" will be permanently deleted.`, okLabel: 'Delete' });
        if (!ok) return;
        try { await deckDelete(b.dataset.id); if (state.current && state.current.id === b.dataset.id) { state.current = null; $('deckResult').hidden = true; } loadSaved(); }
        catch (ex) { toast && toast(ex.message || 'Delete failed', 'error'); }
      }));
    } catch { list.innerHTML = '<li class="work-empty">Could not load saved decks.</li>'; }
  }

  async function openDeck(id) {
    try {
      const rec = (await deckGet(id)).record;
      showResult(rec);
      $('deckResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (ex) { toast && toast(ex.message || 'Could not open the deck', 'error'); }
  }

  /* ---------- wiring ---------- */
  $('deckForm')?.addEventListener('submit', (e) => { e.preventDefault(); generate(readInput()); });
  $('deckRegen')?.addEventListener('click', () => { if (state.lastInput) generate({ ...state.lastInput, theme: state.theme || undefined }); });
  $('deckDownload')?.addEventListener('click', download);

  let opened = false;
  return {
    onOpen() {
      ensureThemes();
      if (!opened) { opened = true; loadSaved(); }
    },
  };
}
