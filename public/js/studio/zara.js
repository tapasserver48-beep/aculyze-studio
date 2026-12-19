/**
 * The Zara panel: conversation list, pin and delete, documents (PDF, Word, PowerPoint), web research,
 * answer actions (copy, share, regenerate), the writing box, sending, the thinking indicator,
 * connected-app steps, attachments, web research switch and voice.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { chatMessages, documentsConvert, documentsCreate, documentsExtract, executeIntegration, memoryCommand, memoryContext, memoryLearn, resolveIntegrations, streamChat, webResearch } from '../api.js';
import { renderMarkdown } from '../markdown.js';
import { uid } from '../store.js';
import { appsState, refreshApps } from './apps.js';
import { autoTitleConversation, chatOnScreen, els, generateConversationId, isPlaceholderTitle, salesState, saveConversationCache, savePrefs, saveSalesConversationCache, showAppConfirm, state, SYSTEM_PROMPTS, timeAgo, toast, toMillis, truncate, wideZaraMq } from './core.js';
import { renderSalesConversationList, sendSalesMessage, showSalesConversationDetail, stopSales } from './sales-agent.js';
import { esc } from './sales-dashboard.js';
import { openSettings } from './settings.js';

/* ---------- Conversation list rendering ---------- */
export function renderConversationList() {
  if (!els.conversationList) return;
  // Build list from conversationCache
  const cache = state.conversationCache;
  // NOTE: this wipes the container, which DETACHES #conversationEmpty — it
  // lives inside it in the markup. Keep the node and re-attach it (setListEmpty)
  // rather than discarding it: every other call site holds a reference to it,
  // and writing style.display to a detached node is a silent no-op. That is why
  // "No conversations yet" could never actually render.
  els.conversationList.innerHTML = '';

  if (!cache || cache.length === 0) {
    setListEmpty('No chats yet. Choose New to start one.');
    return;
  }

  const query = String(state.conversationQuery || '').trim();
  // Pinned conversations first, then most recently updated. The filter runs
  // before the sort so matches keep that order.
  const sorted = cache
    .filter((c) => conversationMatches(c, query.toLowerCase()))
    .sort((a, b) => {
      const pin = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pin) return pin;
      return toMillis(b.updatedAt) - toMillis(a.updatedAt);
    });

  if (!sorted.length) {
    setListEmpty(`No conversations match "${query}".`);
    return;
  }

  if (els.conversationEmpty) els.conversationEmpty.style.display = 'none';

  const ul = document.createElement('ul');
  ul.className = 'conversation-row-list';

  for (const conv of sorted) {
    const li = document.createElement('li');
    // The open conversation stays marked so reopening the panel to the list
    // still shows where you were — resuming costs one click.
    const isOpen = conv.id === state.selectedConversationId;
    li.className = 'conversation-row has-actions' + (isOpen ? ' active' : '');
    if (isOpen) li.setAttribute('aria-current', 'true');
    li.dataset.conversationId = conv.id;
    li.innerHTML = `
      <button type="button" class="conversation-details">
        <span class="conversation-title">${esc(conv.title || 'New conversation')}</span>
        ${conv.lastMessage ? `<span class="conversation-preview">${esc(plainPreview(conv.lastMessage))}</span>` : ''}
      </button>
      <div class="conversation-meta">
        ${conv.pinned ? '<span class="material-symbols-outlined row-pin-ico" title="Pinned">push_pin</span>' : ''}
        <span class="conversation-time">${timeAgo(conv.updatedAt)}</span>
      </div>
      <div class="conversation-row-actions">
        <button class="row-act" data-act="pin" type="button" aria-label="${conv.pinned ? 'Unpin' : 'Pin'} conversation" title="${conv.pinned ? 'Unpin' : 'Pin'}">
          <span class="material-symbols-outlined"${conv.pinned ? ' data-on="1"' : ''}>push_pin</span>
        </button>
        <button class="row-act danger" data-act="delete" type="button" aria-label="Delete conversation" title="Delete">
          <span class="material-symbols-outlined">delete</span>
        </button>
      </div>
    `;
    li.querySelector('[data-act="pin"]').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePinConversation(conv.id);
    });
    li.querySelector('[data-act="delete"]').addEventListener('click', (e) => {
      e.stopPropagation();
      deleteConversation(conv.id);
    });
    li.addEventListener('click', () => selectConversation(conv.id));
    ul.appendChild(li);
  }
  
  els.conversationList.appendChild(ul);
}

/**
 * Show the conversation HISTORY (search + list) and hide the detail panel.
 *
 * The single source of truth for "the panel is showing the list" — this block
 * used to be copy-pasted at nine call sites, which is exactly how the panel
 * grew three different landing states: a blank one (both sections hidden), the
 * detail view, and the list. Dispatches on the active agent because Zara and
 * Sales keep separate caches behind the same DOM.
 */
export function showConversationList() {
  if (els.conversationDetail) els.conversationDetail.hidden = true;
  if (els.zaraConversations) els.zaraConversations.hidden = false;
  if (state.activeAgent === 'sales') { renderSalesConversationList(); return; }
  renderConversationList();
  if (!wideZara()) return;
  // Zara's own page has room for the list and the chat next to each other.
  if (state.conversationCache.some((c) => c.id === state.selectedConversationId)) showConversationDetail(state.selectedConversationId);
  else showNewChat({ focus: false });
}

/** True when the Zara page shows its list and the open chat side by side. */
export function wideZara() { return state.activeView === 'zara' && wideZaraMq.matches; }

/** An empty chat with something to start from. It is saved once the first message is sent. */
export function chatStartHtml(agent) {
  const starters = {
    zara: ['Write a polite reminder for a late payment', 'Explain this month\'s GST changes in simple words', 'Plan a half-day team meeting', 'Compare two suppliers for me'],
    sales: ['What was our best month this year?', 'Who sold the most this month?', 'Which open leads are hot?'],
  };
  return `<div class="chat-start conversation-empty">
    <h3>${agent === 'sales' ? 'Ask about your sales' : 'How can I help?'}</h3>
    <p>${agent === 'sales' ? 'Answers come from the Aculyze LMS.' : 'Ask a question, attach a file, or turn on Web for answers with sources.'}</p>
    <div class="chat-starters">${starters[agent].map((s) => `<button type="button" data-starter="${esc(s)}">${esc(s)}</button>`).join('')}</div>
  </div>`;
}

export function showNewChat({ focus = true } = {}) {
  if (!els.conversationDetail) return;
  const sales = state.activeAgent === 'sales';
  if (sales) salesState.selectedConversationId = null; else state.selectedConversationId = null;
  if (sales) renderSalesConversationList(); else renderConversationList();
  els.zaraConversations.hidden = !wideZara();
  els.conversationDetail.hidden = false;
  els.conversationTitle.textContent = 'New chat';
  setChatTime(null);
  els.conversationMessages.innerHTML = chatStartHtml(sales ? 'sales' : 'zara');
  if (els.backToListings) els.backToListings.onclick = showConversationList;
  if (focus) els.zaraInput?.focus();
}

export function setChatTime(ts) {
  const el = document.getElementById('conversationLastUpdated');
  if (el) el.textContent = ts ? timeAgo(ts) : '';
}

/** One readable line from a stored answer: no markdown signs. */
export function plainPreview(text) {
  return truncate(String(text || '').replace(/```|\*\*|__|[`|]/g, '').replace(/^\s*(#+|>|[-*])\s+/gm, '').replace(/\s+/g, ' ').trim(), 60);
}

/**
 * The history's empty message — one node, re-used for both "nothing stored"
 * and "nothing matches the search". #conversationEmpty lives INSIDE the list
 * container, so showing it always means re-attaching it: see the note in
 * renderConversationList() for why a detached node silently swallowed this.
 */
export function setListEmpty(text) {
  if (!els.conversationEmpty || !els.conversationList) return;
  els.conversationEmpty.textContent = text;
  els.conversationEmpty.style.display = '';
  els.conversationList.appendChild(els.conversationEmpty);
}

/** Case-insensitive match against a conversation's title and last message. */
export function conversationMatches(conv, q) {
  if (!q) return true;
  return `${conv.title || ''} ${conv.lastMessage || ''}`.toLowerCase().includes(q);
}

/* ---------- Pin / delete conversation ---------- */
export function togglePinConversation(id) {
  const conv = state.conversationCache.find((c) => c.id === id);
  if (!conv) return;
  conv.pinned = !conv.pinned;
  saveConversationCache();
  renderConversationList();
  toast(conv.pinned ? 'Pinned to top' : 'Unpinned');
}

export async function deleteConversation(id) {
  const conv = state.conversationCache.find((c) => c.id === id);
  if (!conv) return;
  const ok = await showAppConfirm({
    title: 'Delete conversation',
    detail: `Delete "${conv.title || 'this conversation'}"? This cannot be undone.`,
    okLabel: 'Delete',
    cancelLabel: 'Cancel',
  });
  if (!ok) return;
  state.conversationCache = state.conversationCache.filter((c) => c.id !== id);
  const wasOpen = state.selectedConversationId === id;
  // If the deleted conversation is the one showing, drop it: the detail panel
  // must not keep rendering something that no longer exists.
  if (wasOpen) {
    state.selectedConversationId = null;
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Zara Gen AI';
  }
  saveConversationCache();
  if (wasOpen) showConversationList(); // closes the detail and re-renders
  else renderConversationList(); // some other conversation's detail stays open
  toast('Conversation deleted');
}

/* ---------- Show conversation detail ---------- */
/** Render one stored message body.
 *  content may be a plain string OR an array of content parts (text + image_url)
 *  when the message carried image attachments — renderMarkdown() only takes strings. */
export function renderMessageBody(msg) {
  const content = msg && msg.content;
  const atts = Array.isArray(msg && msg.attachments) ? msg.attachments : [];
  const fileChips = atts.filter((a) => a && a.kind === 'file').map(fileChipHtml).join('');
  const docCard = (msg && msg.file ? docCardHtml(msg.file) : '') + (msg && msg.memoryNote ? memoryNoteHtml(msg.memoryNote) : '');
  if (Array.isArray(content)) {
    let html = '';
    for (const part of content) {
      if (!part) continue;
      if (part.type === 'image_url' && part.image_url && part.image_url.url) {
        html += `<img class="msg-att" src="${part.image_url.url}" alt="Attached image">`;
      } else if (part.type === 'text' && part.text) {
        html += `<div class="msg-content">${renderMarkdown(String(part.text))}</div>`;
      }
    }
    return (html + fileChips + docCard) || '<div class="msg-content"></div>';
  }
  const text = content ? String(content) : '';
  const research = msg && msg.research;
  const textHtml = text ? `<div class="msg-content">${research ? linkCitations(renderMarkdown(text), research) : renderMarkdown(text)}</div>${research ? researchSourcesHtml(research) : ''}` : '';
  const attHtml = atts
    .map((a) => (a && a.kind !== 'file' && a.dataUrl ? `<img class="msg-att" src="${a.dataUrl}" alt="Attached image">` : ''))
    .join('');
  return (textHtml + attHtml + fileChips + docCard) || '<div class="msg-content"></div>';
}

/* ---------- Zara documents: PDF / DOCX / PPTX ---------- */
export const DOC_LABEL = { pdf: 'PDF document', docx: 'Word document', pptx: 'PowerPoint presentation' };
export const DOC_BADGE = { pdf: 'PDF', docx: 'DOC', pptx: 'PPT', txt: 'TXT', md: 'MD', csv: 'CSV', html: 'HTM' };
// Generated files too big for localStorage stay here for this page session.
export const docFileMemory = new Map();
export const DOC_PERSIST_MAX_CHARS = 700_000; // ~500 KB file

export function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function fileExt(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}
export function formatBytes(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
export function docBadgeHtml(ext) {
  const key = ext === 'markdown' ? 'md' : ext === 'htm' ? 'html' : ext;
  return `<span class="doc-badge doc-${escHtml(key)}">${escHtml(DOC_BADGE[key] || (key || 'FILE').toUpperCase().slice(0, 4))}</span>`;
}
export function fileChipHtml(a) {
  return `<div class="msg-file-chip">${docBadgeHtml(fileExt(a.name))}<span>${escHtml(a.name)}</span></div>`;
}
export function docCardHtml(f) {
  return `<div class="doc-card">
    ${docBadgeHtml(f.format)}
    <div class="doc-card-meta"><strong>${escHtml(f.name)}</strong><small>${escHtml(DOC_LABEL[f.format] || 'File')}${f.size ? ' · ' + formatBytes(f.size) : ''}</small></div>
    <button type="button" class="doc-card-dl" data-doc-download="${escHtml(f.id)}">Download</button>
  </div>`;
}

export function downloadDataUrl(dataUrl, name) {
  const [head, b64] = String(dataUrl).split(',');
  const mime = (head.match(/^data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name || 'document';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** API result → file record stored on the assistant message. */
export function fileFromResult(r) {
  const id = uid();
  const dataUrl = `data:${r.mime};base64,${r.data}`;
  docFileMemory.set(id, dataUrl);
  const file = { id, name: r.filename, format: r.format, size: r.size, title: r.title };
  if (dataUrl.length <= DOC_PERSIST_MAX_CHARS) file.dataUrl = dataUrl;
  return file;
}

export function downloadStoredFile(file) {
  const dataUrl = (file && (file.dataUrl || docFileMemory.get(file.id))) || null;
  if (!dataUrl) {
    toast('This file is no longer saved in the browser. Ask Zara to create it again.', 'error');
    return;
  }
  downloadDataUrl(dataUrl, file.name);
}

export const DOC_FORMATS = [
  ['pptx', /\b(pptx?|power\s?points?|slides?|slide\s?decks?|decks?|presentations?)\b/i],
  ['docx', /\b(docx?|docs|word\s+(?:docs?|documents?|files?)|ms\s+word|word)\b/i],
  ['pdf', /\bpdfs?\b/i],
];
export const DOC_TARGET_RE = /\b(?:to|into|as|in)\s+(?:an?\s+|the\s+)?(pdfs?|docx?|docs|word|ms\s+word|pptx?|power\s?points?|slides?|slide\s?decks?|decks?|presentations?)\b/i;
export const DOC_VERB_RE = /\b(create|make|generate|build|write|prepare|draft|design|produce|convert|turn|export|save|download|change|transform|give|need|want|send)\b/i;
export const DOC_CONVERT_RE = /\b(convert|turn|export|save|download|change|transform)\b/i;
export const DOC_QUESTION_RE = /^(how|what|why|when|where|which|who|is|are|does|explain)\b/i;
export const DOC_PREV_RE = /\b(above|previous|last|that|this)\b[\s\w]{0,20}\b(answer|response|reply|message|output|content|text|chat|conversation|summary|explanation|plan)\b|\b(make|turn|convert|export|save|change|put)\s+(this|that|it|the above)\b/i;
// Explicit memory commands go to /api/memory/command (it decides for sure).
export const MEMORY_COMMAND_RE = /^\s*(please\s+)?(zara,?\s+)?(remember|forget|note that|keep in mind|don'?t forget|what (do|did) you (remember|know) about me|what('s| is) in your memory|show (me )?(my|your) memor)/i;

/** Small "Memory updated" note under a reply, linking to Settings → Memory. */
export function memoryNoteHtml(note) {
  return note ? `<button type="button" class="mem-note" data-open-memory><span class="material-symbols-outlined" aria-hidden="true">psychology</span>${escHtml(note)}</button>` : '';
}

export const DOC_FILE_EXTS = ['pdf', 'docx', 'pptx', 'txt', 'md', 'markdown', 'csv', 'html', 'htm'];

export function docFormatOf(word) {
  const w = String(word || '').toLowerCase();
  for (const [fmt, re] of DOC_FORMATS) if (re.test(w)) return fmt;
  return null;
}

/**
 * Decide whether a Zara message asks for a document file.
 * → null, or { mode: 'create' | 'convertFile' | 'convertText' | 'convertPrev', format, ... }
 */
export function detectDocumentRequest(text, attachments, conv) {
  const t = String(text || '').trim();
  const firstLine = t.split('\n')[0];
  const files = (attachments || []).filter((a) => a.kind === 'file');
  const head = firstLine.slice(0, 300);

  // Target format: "... to/as/into <format>" wins, else the first format named
  // that isn't just the attached file's own type.
  let format = null;
  const target = head.match(DOC_TARGET_RE);
  if (target) format = docFormatOf(target[1]);
  if (!format) {
    const fileExts = files.map((f) => fileExt(f.name));
    const named = DOC_FORMATS
      .map(([fmt, re]) => ({ fmt, at: head.search(re) }))
      .filter((x) => x.at >= 0 && !fileExts.includes(x.fmt))
      .sort((a, b) => a.at - b.at);
    if (named.length) format = named[0].fmt;
  }
  if (!format) return null;
  // "word" alone is too common ("in a word", "word count") — only when asked to make one.
  if (format === 'docx' && !/\b(docx?|docs|word\s+(docs?|documents?|files?)|ms\s+word|(to|into|as|in)\s+(a\s+)?word)\b/i.test(head)) return null;
  if (DOC_QUESTION_RE.test(head) && !files.length) return null;
  if (!DOC_VERB_RE.test(head) && !files.length) return null;

  if (files.length) {
    const asIs = DOC_CONVERT_RE.test(head) || head.split(/\s+/).length <= 3;
    return { mode: asIs ? 'convertFile' : 'createFromFile', format, file: files[0] };
  }

  // Inline text after a colon or on the following lines: convert that text as-is.
  const colon = t.indexOf(':');
  const inline = t.includes('\n') ? t.slice(t.indexOf('\n') + 1).trim()
    : colon > 0 && colon < 120 ? t.slice(colon + 1).trim() : '';
  if (inline.length >= 40 && DOC_CONVERT_RE.test(head)) return { mode: 'convertText', format, text: inline };

  const prev = conv ? [...conv.messages].reverse().find((m) => m.role === 'assistant' && !m.file && messagePlainText(m).trim()) : null;
  if (prev && DOC_PREV_RE.test(head)) return { mode: 'convertPrev', format, markdown: messagePlainText(prev) };

  return { mode: 'create', format };
}

/** Run a detected document request and add Zara's reply with the file card. */
export async function runDocumentJob(job, conv, text) {
  const label = DOC_LABEL[job.format];
  const signal = state.abortCtrl?.signal;
  const history = conv ? conv.messages.slice(0, -1).slice(-8).map((m) => ({ role: m.role, content: messagePlainText(m) })) : [];
  const titleHint = conv && conv.title && conv.title !== 'New conversation' ? conv.title : undefined;
  let r;
  if (job.mode === 'convertFile' && fileExt(job.file.name) === job.format) {
    const other = job.format === 'pdf' ? 'Word or PowerPoint' : job.format === 'docx' ? 'PDF or PowerPoint' : 'PDF or Word';
    appendZaraReply(conv, { role: 'assistant', content: `**${job.file.name}** is already a ${DOC_BADGE[job.format]} file. I can convert it to ${other}, or summarise it for you.` });
    return;
  }
  try {
    if (job.mode === 'convertFile') {
      setThinking(`Converting ${job.file.name} to ${job.format.toUpperCase()}…`);
      r = await documentsConvert({ format: job.format, file: { name: job.file.name, dataUrl: job.file.dataUrl }, signal });
    } else if (job.mode === 'createFromFile') {
      setThinking(`Reading ${job.file.name}…`);
      const ex = await documentsExtract({ name: job.file.name, dataUrl: job.file.dataUrl });
      setThinking(`Writing your ${label}…`);
      r = await documentsCreate({ format: job.format, prompt: text, history, sourceText: ex.markdown, signal });
    } else if (job.mode === 'convertText') {
      setThinking(`Making your ${label}…`);
      r = await documentsConvert({ format: job.format, text: job.text, title: titleHint, signal });
    } else if (job.mode === 'convertPrev' && job.format !== 'pptx') {
      setThinking(`Making your ${label}…`);
      r = await documentsConvert({ format: job.format, markdown: job.markdown, title: titleHint || 'Zara answer', signal });
    } else if (job.mode === 'convertPrev') {
      setThinking('Turning it into slides…');
      r = await documentsCreate({ format: 'pptx', prompt: 'Turn the source material into a presentation.', sourceText: job.markdown, signal });
    } else {
      setThinking(`Writing your ${label}…`);
      r = await documentsCreate({ format: job.format, prompt: text, history, signal });
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    const reason = String(err.message || 'something went wrong').replace(/\.\s*$/, '');
    const reply = `I couldn't create the ${label}: ${reason}.`;
    appendZaraReply(conv, { role: 'assistant', content: reply });
    toast(err.message || 'Document failed', 'error');
    return;
  }
  const file = fileFromResult(r);
  appendZaraReply(conv, { role: 'assistant', content: `Here is your ${label}: **${r.title}**.`, file });
  toast(`${DOC_BADGE[r.format]} ready: ${r.filename}`);
}

/**
 * After a Zara answer: ask the server to learn lasting facts. When something
 * changed, put a "Memory updated" note under that answer.
 */
export function learnFromTurn(conv, userText, assistantText) {
  if (!userText || userText.split(/\s+/).length < 4) return; // the server filters too
  // Called just before the reply is pushed, so the reply's index is the current length.
  const idx = conv ? conv.messages.length : -1;
  memoryLearn(userText, assistantText).then((r) => {
    if (!r || !r.changed) return;
    const first = (r.added && r.added[0]) || (r.updated && r.updated[0]);
    const note = first ? `Remembered: ${first.text}` : 'Memory updated';
    if (conv && conv.messages[idx] && conv.messages[idx].role === 'assistant') {
      conv.messages[idx].memoryNote = note;
      saveConversationCache();
    }
    if (!chatOnScreen(conv)) return;
    const bubble = els.conversationMessages?.querySelector(`.msg.agent[data-idx="${idx}"] .msg-body`);
    if (bubble && !bubble.querySelector('.mem-note')) bubble.insertAdjacentHTML('beforeend', memoryNoteHtml(note));
  }).catch(() => { /* learning is best effort */ });
}

/* ---------- Web research in the Zara panel (Phase 04.4 Stage C) ---------- */
// Kept in sync with NEEDS_WEB in src/research/deepResearch.js.
export const NEEDS_WEB_RE = new RegExp([
  '\\b(search|look ?up|google|browse|find online|on the (web|internet)|web search)\\b',
  '\\b(latest|current(ly)?|today|tonight|yesterday|this (week|month|year)|right now|recent(ly)?|up ?to ?date|news|breaking|trend(ing|s)?)\\b',
  '\\b(weather|forecast|score|fixture|result|stock price|share price|market cap|exchange rate)\\b',
  '\\b(price|pricing|cost|cheapest|how much (is|are|does|do)|release date|released?|launch(ed|ing)?|availab)\\b',
  '\\b(who (is|was|are|were|won|owns|runs|founded)|where (is|are|was|can)|when (is|was|did|does|will)|how (many|much|old|tall|far|big))\\b',
  '\\b(ceo|founder|co-?founder|headquarter|revenue|valuation|net worth|funding|population|capital of|located|address|phone number|contact details|website of|reviews?|rating|ratings)\\b',
  '\\b(compare|comparison|versus|\\bvs\\b|alternatives? to|competitors?|best .* (for|in|under|to)|top \\d+)\\b',
  '\\b20(2[5-9]|3\\d)\\b',
].join('|'), 'i');
/** Time-sensitive or explicitly "search" questions (the server has the same rule). */
export function needsWebResearch(text) {
  const t = String(text || '');
  return t.length >= 8 && NEEDS_WEB_RE.test(t);
}

/** Numbered sources under a researched answer; [n] in the text links to them. */
export function researchSourcesHtml(research) {
  const src = (research && research.sources) || [];
  if (!src.length) return '';
  const items = src.map((s) => `<li><span class="rs-n">${s.n}</span><a href="${escHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escHtml(s.title || s.site)}</a><span class="rs-site">${escHtml(s.site || '')}</span></li>`).join('');
  const meta = research.pagesRead ? `Searched ${research.queries ? research.queries.length : 1} ${research.queries && research.queries.length === 1 ? 'query' : 'queries'}, read ${research.pagesRead} page${research.pagesRead === 1 ? '' : 's'}` : 'Web sources';
  return `<details class="research-sources" open><summary>${escHtml(meta)}</summary><ol>${items}</ol></details>`;
}
export function linkCitations(html, research) {
  const src = (research && research.sources) || [];
  if (!src.length) return html;
  return html.replace(/\[(\d{1,2})\]/g, (m, n) => {
    const s = src[Number(n) - 1];
    return s ? `<a class="cite" href="${escHtml(s.url)}" target="_blank" rel="noopener noreferrer" title="${escHtml(s.title || s.site)}">${n}</a>` : m;
  });
}

/**
 * Research the web and stream the answer into the conversation.
 * @returns {Promise<true|'stopped'|string>} true when answered, 'stopped', or the failure reason
 */
export async function runWebResearch(conv, text) {
  const trail = document.createElement('div');
  trail.className = 'research-trail';
  trail.innerHTML = '<div class="rt-head"><span class="material-symbols-outlined" aria-hidden="true">travel_explore</span><span class="rt-title">Researching the web</span></div><ul class="rt-steps" aria-live="polite"></ul>';
  removeThinking();
  const visible = chatOnScreen(conv);
  if (visible) { els.conversationMessages.appendChild(trail); els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight; }
  const steps = trail.querySelector('.rt-steps');
  const addStep = (t, cls = '') => {
    const li = document.createElement('li');
    li.className = cls;
    li.textContent = t;
    steps.appendChild(li);
    if (trail.isConnected) els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  };
  let bubble = null;
  const history = conv ? conv.messages.slice(0, -1).slice(-6).map((m) => ({ role: m.role, content: messagePlainText(m) })) : [];
  try {
    const r = await webResearch(text, {
      history,
      signal: state.abortCtrl && state.abortCtrl.signal,
      onProgress: (p) => {
        if (p.stage === 'plan') addStep('Planning the search', 'is-plan');
        else if (p.stage === 'search') addStep(p.query ? `Searching “${p.query}”` : p.text, 'is-search');
        else if (p.stage === 'read') addStep(p.text, 'is-read');
        else if (p.stage === 'write') addStep(p.text, 'is-write');
      },
      onToken: (full) => {
        if (!chatOnScreen(conv)) return;
        removeThinking();
        if (!bubble || !bubble.isConnected) {
          bubble = document.createElement('div');
          bubble.className = 'msg agent streaming';
          bubble.innerHTML = '<div class="msg-body"><div class="msg-content"></div></div>';
          els.conversationMessages.appendChild(bubble);
        }
        bubble.querySelector('.msg-content').innerHTML = renderMarkdown(full);
        els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
      },
    });
    trail.classList.add('is-done');
    trail.querySelector('.rt-title').textContent = `Researched the web · ${Math.max(1, Math.round((r.tookMs || 0) / 1000))}s`;
    if (bubble) bubble.remove();
    const research = { queries: r.queries, sources: r.sources, pagesRead: r.pagesRead, grounded: r.grounded };
    learnFromTurn(conv, text, r.answer); // before the push: it uses the reply's future index
    appendZaraReply(conv, { role: 'assistant', content: r.answer, research, sources: (r.sources || []).map((s) => ({ title: s.title, url: s.url })) });
    return true;
  } catch (err) {
    if (bubble) bubble.remove();
    if (state.abortCtrl && state.abortCtrl.signal.aborted) { trail.classList.add('is-done'); addStep('Stopped', 'is-error'); toast('Message stopped'); return 'stopped'; }
    trail.classList.add('is-done', 'is-failed');
    trail.querySelector('.rt-title').textContent = 'Web research failed';
    addStep(err.message || 'Unknown error', 'is-error');
    showThinking('Answering without the web…');
    return err.message || 'unknown error';
  }
}

/** Save an assistant message and show it in the open conversation. */
export function appendZaraReply(conv, message) {
  removeThinking();
  if (conv) {
    conv.messages.push(message);
    conv.updatedAt = Date.now();
    // A new chat that made a file is named after the document, not "Here is your…".
    if (message.file && message.file.title && isPlaceholderTitle(conv.title)) {
      conv.title = message.file.title;
      if (els.conversationTitle && chatOnScreen(conv)) els.conversationTitle.textContent = conv.title;
    }
    autoTitleConversation(conv);
    saveConversationCache();
    renderConversationList();
  }
  if (chatOnScreen(conv)) {
    const bubble = document.createElement('div');
    bubble.className = 'msg agent';
    bubble.innerHTML = `<div class="msg-body">${renderMessageBody(message)}</div>`;
    els.conversationMessages.appendChild(bubble);
    if (conv) attachAnswerActions(bubble, conv.messages.length - 1);
    els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

/** Answer action: turn one answer into a file and download it straight away. */
export async function exportAnswer(msg, format, title) {
  const text = messagePlainText(msg);
  if (!text.trim()) { toast('Nothing to export', 'error'); return; }
  toast(`Making ${DOC_BADGE[format]}…`);
  try {
    const r = format === 'pptx'
      ? await documentsCreate({ format, prompt: 'Turn the source material into a presentation.', sourceText: text })
      : await documentsConvert({ format, markdown: text, title: title || 'Zara answer' });
    downloadDataUrl(`data:${r.mime};base64,${r.data}`, r.filename);
    toast(`Downloaded ${r.filename}`);
  } catch (err) {
    toast(err.message || 'Export failed', 'error');
  }
}

/* ---------- Answer actions: copy / share / regenerate ---------- */
export const ANSWER_ICONS = {
  copy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>',
  share: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v14"/></svg>',
  regenerate: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 11v6"/><path d="m9 14 3 3 3-3"/></svg>',
};

/** Copy / Share on every answer; Regenerate only on the latest one. */
export function answerActionsHtml(isLatest) {
  const btn = (act, label) => `<button type="button" class="msg-action" data-msg-act="${act}" aria-label="${label}" title="${label}">${ANSWER_ICONS[act]}</button>`;
  const exportMenu = `<span class="msg-export"><button type="button" class="msg-action" data-msg-act="export" aria-haspopup="menu" aria-label="Download as file" title="Download as PDF, Word or PowerPoint">${ANSWER_ICONS.download}</button><span class="msg-export-menu" role="menu" hidden><button type="button" role="menuitem" data-export-fmt="pdf">PDF</button><button type="button" role="menuitem" data-export-fmt="docx">Word</button><button type="button" role="menuitem" data-export-fmt="pptx">PowerPoint</button></span></span>`;
  return `<div class="msg-actions" role="group" aria-label="Answer actions">${btn('copy', 'Copy')}${btn('share', 'Share')}${exportMenu}${isLatest ? btn('regenerate', 'Regenerate') : ''}</div>`;
}

/** Plain text of a stored message (content may be a string or text/image parts). */
export function messagePlainText(msg) {
  const c = msg && msg.content;
  if (Array.isArray(c)) return c.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n\n');
  return c ? String(c) : '';
}

/** Conversation currently open in the detail panel (Zara or Sales). */
export function activeChatContext() {
  const sales = state.activeAgent === 'sales';
  const cache = sales ? salesState.conversationCache : state.conversationCache;
  const id = sales ? salesState.selectedConversationId : state.selectedConversationId;
  const busy = sales ? !!salesState.activeRequest : !!(state.activeRequest || state.abortCtrl);
  return { sales, conv: cache.find((c) => c.id === id) || null, busy };
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/** Put the action bar on a finished answer; only the newest keeps Regenerate. */
export function attachAnswerActions(bubble, index) {
  if (!bubble || index < 0) return;
  bubble.dataset.idx = String(index);
  bubble.querySelector('.msg-actions')?.remove();
  els.conversationMessages?.querySelectorAll('[data-msg-act="regenerate"]').forEach((b) => b.remove());
  bubble.insertAdjacentHTML('beforeend', answerActionsHtml(true));
}

export function showConversationDetail(conversationId) {
  if (!els.conversationDetail) return;
  
  // Show the conversation; the list stays next to it on Zara's own page
  els.zaraConversations.hidden = !wideZara();
  els.conversationDetail.hidden = false;
  
  // Find the conversation in cache
  const conv = state.conversationCache.find((c) => c.id === conversationId);
  if (!conv) return;
  
  // Update title
  if (els.conversationTitle) {
    els.conversationTitle.textContent = conv.title || 'New conversation';
  }
  setChatTime(conv.updatedAt);
  
  // Update last updated
  if (els.conversationMessages) {
    els.conversationMessages.innerHTML = '';
    if (conv.messages && conv.messages.length > 0) {
      // Render messages
      const messagesEl = document.createElement('div');
      messagesEl.className = 'conversation-message-list';
      const lastAnswer = conv.messages.map((m) => m.role).lastIndexOf('assistant');
      conv.messages.forEach((msg, i) => {
        const msgEl = document.createElement('div');
        msgEl.className = `msg ${msg.role === 'assistant' ? 'agent' : msg.role}`;
        if (msg.role === 'assistant') msgEl.dataset.idx = String(i);
        msgEl.innerHTML = `
          <div class="msg-body">
            ${renderMessageBody(msg)}
          </div>
          ${msg.role === 'assistant' ? answerActionsHtml(i === lastAnswer && i === conv.messages.length - 1) : ''}
        `;
        messagesEl.appendChild(msgEl);
      });
      els.conversationMessages.appendChild(messagesEl);
    } else els.conversationMessages.innerHTML = chatStartHtml('zara');
    if (state.replyConv === conv) showThinking('Thinking…'); // its reply is still being written
  }
  
  // Update back button
  if (els.backToListings) {
    els.backToListings.onclick = () => {
      // Explicitly leaving the conversation, so the resume pointer goes too.
      state.selectedConversationId = null;
      showConversationList();
      if (els.workspaceTitle) els.workspaceTitle.textContent = 'Zara Gen AI';
    };
  }
  
  // Scroll to bottom
  if (els.conversationMessages) {
    els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

/* ---------- Select conversation ---------- */
export function selectConversation(conversationId) {
  // Toggle-close only applies when that conversation's DETAIL is actually on
  // screen. Reopening the panel lands on the history with the open row
  // highlighted — treating that highlight as "already open" here would force
  // two clicks to resume instead of one.
  const detailOpen = !!els.conversationDetail && !els.conversationDetail.hidden;
  if (detailOpen && conversationId === state.selectedConversationId) {
    if (wideZara()) return; // already open next to the list
    // Deselect
    state.selectedConversationId = null;
    showConversationList();
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Zara Gen AI';
    }
    return;
  }
  
  // Select conversation
  state.selectedConversationId = conversationId;
  
  // Update cache: mark as recent
  const cache = state.conversationCache;
  const conv = cache.find((c) => c.id === conversationId);
  if (conv) {
    conv.accessedAt = Date.now();
    saveConversationCache();
  }
  
  renderConversationList();
  showConversationDetail(conversationId);
  
  // Center workspace title
  if (els.workspaceTitle) {
    els.workspaceTitle.textContent = 'Zara Gen AI';
  }
}

/* ---------- New conversation ---------- */
export function newConversation() {
  // Create new conversation object
  const conv = {
    id: generateConversationId(),
    agent: 'zara',
    title: 'New conversation',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  };
  
  // Add to cache
  state.conversationCache.unshift(conv);
  saveConversationCache();
  renderConversationList();
  
  // Select the new conversation
  selectConversation(conv.id);
  
  // Focus the composer
  if (els.zaraInput) {
    els.zaraInput.focus();
  }
  
}

/* ---------- Zara composer — auto-grow textarea ---------- */
export function autoGrowTextarea() {
  if (!els.zaraInput) return;
  els.zaraInput.style.height = 'auto';
  els.zaraInput.style.height = Math.min(els.zaraInput.scrollHeight, 220) + 'px';
}

/** Send is enabled when there is text OR a pending image, and nothing is in flight. */
export function syncSendButton() {
  if (!els.zaraSend) return;
  if (state.abortCtrl || state.activeRequest) { els.zaraSend.disabled = true; return; }
  const hasText = !!els.zaraInput?.value.trim();
  const hasAtt = !!(state.attachments && state.attachments.length);
  const hasImages = hasAtt && state.attachments.some(a => a.dataUrl && a.dataUrl.startsWith('data:image/'));

  // Images require a vision model. Disable send if we have images but no vision.
  if (hasImages && !state.vision?.available) {
    els.zaraSend.disabled = true;
    els.zaraSend.title = 'Images need a vision model (currently unavailable)';
    return;
  }

  els.zaraSend.disabled = !(hasText || hasAtt);
  if (els.zaraSend.title) els.zaraSend.title = '';
}

/** Render a tool step ("✓ Found 5 emails") in the open conversation. */
export function addToolStep(text) {
  if (!chatOnScreen(state.replyConv)) return;
  const empty = els.conversationMessages.querySelector('.conversation-empty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = 'tool-step';
  el.textContent = text;
  els.conversationMessages.appendChild(el);
  els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
}

/* ---------- Live "thinking / fetching" indicator shown while awaiting a reply ----------
   One request at a time, so a single module-level bubble is enough. */
export let thinkingEl = null;
export let thinkingTimer = null;
export let thinkingReasonAcc = '';

export function showThinking(label = 'Thinking') {
  removeThinking();
  if (!chatOnScreen(state.replyConv)) return;
  const empty = els.conversationMessages.querySelector('.conversation-empty');
  if (empty) empty.remove();
  thinkingEl = document.createElement('div');
  thinkingEl.className = 'msg agent thinking';
  thinkingEl.innerHTML = `
    <div class="msg-body">
      <div class="thinking-row">
        <span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="thinking-text">${label}</span>
        <span class="thinking-elapsed">0s</span>
      </div>
      <div class="thinking-reason" hidden></div>
    </div>`;
  els.conversationMessages.appendChild(thinkingEl);
  const startedAt = Date.now();
  thinkingTimer = setInterval(() => {
    if (!thinkingEl) return;
    const el = thinkingEl.querySelector('.thinking-elapsed');
    if (el) el.textContent = `${Math.round((Date.now() - startedAt) / 1000)}s`;
  }, 1000);
  els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
}

/** Update the label, and/or append a chunk of live reasoning text. */
export function setThinking(label, reason) {
  if (!thinkingEl) return;
  if (label != null) {
    const t = thinkingEl.querySelector('.thinking-text');
    if (t) t.textContent = label;
  }
  if (reason != null) {
    thinkingReasonAcc += reason;
    const r = thinkingEl.querySelector('.thinking-reason');
    if (r) {
      r.hidden = false;
      // keep only the tail so a long CoT never balloons the bubble
      r.textContent = thinkingReasonAcc.length > 700
        ? '…' + thinkingReasonAcc.slice(-700)
        : thinkingReasonAcc;
    }
    if (els.conversationMessages) els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

export function removeThinking() {
  if (thinkingTimer) { clearInterval(thinkingTimer); thinkingTimer = null; }
  if (thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
  thinkingReasonAcc = '';
}

/**
 * Build user message content with optional image attachments.
 * Attachments limited to 4 images max.
 */
export function buildUserContent(text, attachments = []) {
  // Document attachments are read separately; only images become content parts.
  if (!attachments || !attachments.some((a) => a && a.kind !== 'file' && String(a.dataUrl || '').startsWith('data:image/'))) {
    return { role: 'user', content: text || '' };
  }

  const parts = [];

  // Add text first if present
  if (text && text.trim()) {
    parts.push({ type: 'text', text: text.trim() });
  }

  // Add up to 4 image attachments
  const imageAttachments = attachments.slice(0, 4).filter(a => a.dataUrl && a.dataUrl.startsWith('data:image/'));
  for (const att of imageAttachments) {
    parts.push({
      type: 'image_url',
      image_url: { url: att.dataUrl },
    });
  }

  // If only images, provide a default text
  if (parts.length === 0 || (parts.length === imageAttachments.length && !text.trim())) {
    parts.push({ type: 'text', text: 'Image attachment' });
  }

  return { role: 'user', content: parts };
}

export async function sendZaraMessage() {
  if (!els.zaraInput) return;
  const text = els.zaraInput.value.trim();
  const hasAtt = state.attachments && state.attachments.length > 0;
  if (state.activeRequest || state.abortCtrl) return; // a reply is already in flight
  if (!text && !hasAtt) return;
  state.activeRequest = true;

  // One outer try/catch/finally for the WHOLE send so the composer always
  // recovers (button, stop control, thinking bubble) even if setup throws.
  let conv = null; // hoisted: the catch below needs it
  try {
  els.zaraInput.value = '';
  els.zaraInput.style.height = 'auto';
  if (els.zaraSend) els.zaraSend.disabled = true;
  if (els.zaraStop) els.zaraStop.hidden = false;

  const convId = state.selectedConversationId || null;
  if (!convId) {
    // Auto-create a conversation if none selected
    newConversation();
  }

  const finalConvId = state.selectedConversationId;
  conv = state.conversationCache.find((c) => c.id === finalConvId);

  // Add user message to cache
  if (conv) {
    const userContent = buildUserContent(text, state.attachments);
    conv.messages.push({
      role: 'user',
      content: userContent.content,
      // Documents keep only their name in history (their bytes would fill localStorage).
      attachments: state.attachments.slice(0, 4).map((a) => (a.kind === 'file' ? { kind: 'file', name: a.name, type: a.type } : a)),
    });
    conv.updatedAt = Date.now();
    saveConversationCache();
    renderConversationList();
  }

  // Show in conversation detail if open
  if (els.conversationDetail && !els.conversationDetail.hidden) {
    const msgEl = document.createElement('div');
    msgEl.className = 'msg user';
    msgEl.innerHTML = `<div class="msg-body">${renderMessageBody({ content: text, attachments: state.attachments })}</div>`;
    if (els.conversationMessages) {
      const empty = els.conversationMessages.querySelector('.conversation-empty');
      if (empty) empty.remove();
      els.conversationMessages.appendChild(msgEl);
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  }

  state.replyConv = conv;
  // Live status: show a "thinking" bubble right away so the wait is visible
  showThinking('Thinking…');

  // ---- Memory commands: "remember that …", "forget …", "what do you remember about me?"
  if (MEMORY_COMMAND_RE.test(text) && !(state.attachments || []).length) {
    try {
      const mc = await memoryCommand(text);
      if (mc && mc.handled) {
        // Name a new chat after the request, not after "Got it. I'll remember…".
        if (conv && isPlaceholderTitle(conv.title)) {
          conv.title = truncate(text, 48);
          if (els.conversationTitle && chatOnScreen(conv)) els.conversationTitle.textContent = conv.title;
        }
        appendZaraReply(conv, { role: 'assistant', content: mc.reply, memoryNote: mc.changed ? 'Memory updated' : '' });
        return; // finally{} restores the composer
      }
    } catch { /* not handled: answer normally */ }
  }
  // What Zara remembers about this person, fetched alongside the rest of the setup.
  const memoryPromise = memoryContext(text).then((r) => (r && r.context) || '').catch(() => '');

  // ---- Documents: "create a PDF / Word doc / PowerPoint", "convert this to PDF",
  //      or an attached .docx/.pptx/.txt to convert. Handled without the chat stream.
  const docJob = detectDocumentRequest(text, state.attachments, conv);
  if (docJob) {
    state.abortCtrl = new AbortController();
    await runDocumentJob(docJob, conv, text);
    clearAttachments();
    return; // finally{} restores the composer
  }

  // Attached documents (not images) on a normal question: read them so Zara can answer about them.
  let fileContext = null;
  const docAtts = state.attachments.filter((a) => a.kind === 'file' && a.dataUrl);
  if (docAtts.length) {
    setThinking(`Reading ${docAtts.map((a) => a.name).join(', ')}…`);
    const parts = [];
    for (const a of docAtts) {
      try {
        const ex = await documentsExtract({ name: a.name, dataUrl: a.dataUrl });
        const full = String(ex.markdown);
        const LIMIT = 40000;
        const cut = full.length > LIMIT;
        parts.push(`=== ${a.name}${ex.pages ? ` (${ex.pages} pages)` : ''} ===\n${full.slice(0, LIMIT)}${cut ? `\n[… file cut here: only the first ${Math.round((LIMIT / full.length) * 100)}% was included. Say so if the answer may be in the rest.]` : ''}`);
        addToolStep(`Read ${a.name}${ex.pages ? ` · ${ex.pages} pages` : ''}${cut ? ' (first part)' : ''}`);
      } catch (err) {
        addToolStep(`Could not read ${a.name}: ${err.message}`);
      }
    }
    if (parts.length) fileContext = `The user attached these files. Use their content to answer:\n\n${parts.join('\n\n')}`;
  }

  // ---- Connected apps (Gmail, Calendar, LMS…): plan tools, run reads,
  //      confirm writes (§10–§12). Never silent — write actions need approval.
  let integrationSystem = null;   // prepended as ephemeral system message
  let integrationSources = [];
  // appsState loads lazily (only when the Apps page opens) — fetch once here
  // if we've never seen it, so a fresh session still gets app-aware answers.
  if (!appsState.apps.length) {
    try { await refreshApps(); } catch { /* non-fatal: answer without app context */ }
  }
  if (appsState.apps.some((a) => a.status === 'connected')) {
    setThinking('Checking connected apps…');
    try {
      const r = await resolveIntegrations(text);
      if (r.confirm) {
        const ok = await showAppConfirm({
          title: r.confirm.title,
          detail: r.confirm.detail,
          preview: r.confirm.preview,
          okLabel: r.confirm.verb || 'Confirm',
          cancelLabel: 'Cancel',
        });
        if (!ok) {
          addToolStep('Action cancelled — nothing was sent');
          toast('Action cancelled');
          integrationSystem =
            'The user CANCELLED the action they were asked to confirm. Tell them briefly that nothing was sent or created. Do not perform the action.';
        } else {
          addToolStep(`${r.confirm.icon} ${r.confirm.appName} — ${r.confirm.verb}…`);
          try {
            const ex = await executeIntegration({ tool: r.confirm.tool, args: r.confirm.args, confirm: true });
            if (ex.step) addToolStep(ex.step.text);
            if (ex.context) integrationSystem = ex.context;
            if (ex.sources) integrationSources = ex.sources;
            toast(`${r.confirm.icon} ${ex.summary || 'Done'}`);
          } catch (execErr) {
            addToolStep(`✗ ${execErr.message || 'Action failed'}`);
            toast(execErr.message || 'Action failed', 'error');
            integrationSystem = `The action FAILED: ${execErr.message}. Tell the user briefly and do not claim the action succeeded.`;
          }
        }
      } else if (r.notice) {
        addToolStep(r.notice);
        toast(r.notice);
        integrationSystem = `NOTE FOR THE ANSWER: ${r.notice} If it matters to the user's request, mention it naturally in your reply.`;
      } else if (r.context) {
        (r.steps || []).forEach((s) => addToolStep(s.text));
        integrationSystem = r.context;
        integrationSources = r.sources || [];
      }
    } catch (err) {
      // Non-fatal: answer without app context
      addToolStep(err.message || 'Connected apps unavailable');
    }
  }

  // ---- Web research: the Web toggle is on, or the question needs fresh facts.
  //      Not when a connected app or an attached file already answers it.
  let webNote = null;
  const hasImages = (state.attachments || []).some((a) => a.kind !== 'file');
  if (!integrationSystem && !fileContext && !hasImages && (state.prefs.webResearch || needsWebResearch(text))) {
    state.abortCtrl = new AbortController();
    const done = await runWebResearch(conv, text);
    if (done === true) { clearAttachments(); return; } // finally{} restores the composer
    if (done === 'stopped') return;
    webNote = `NOTE: A web search was attempted for this message but failed (${done}). Answer from general knowledge, say clearly that you could not check the web just now, and do not claim to have searched or cite sources.`;
  }

  // Build user message content including image attachments
  const userMessageContent = buildUserContent(text, state.attachments);

  // Stream response from API
  setThinking('Thinking…');
  state.abortCtrl = new AbortController();
  let acc = '';
    // Build messages with proper image serialization
    const memoryText = await memoryPromise;
    const chatMessages = [
      { role: 'system', content: SYSTEM_PROMPTS.zara },
      ...(memoryText ? [{ role: 'system', content: memoryText }] : []),
      ...(webNote ? [{ role: 'system', content: webNote }] : []),
      ...(integrationSystem ? [{ role: 'system', content: integrationSystem }] : []),
      ...(fileContext ? [{ role: 'system', content: fileContext }] : []),
    ];

    // Add history with proper content format
    if (conv) {
      for (const m of conv.messages.slice(-12)) {
        if (m.attachments && m.attachments.length > 0) {
          // Convert stored content back to proper format with image parts
          const content = m.content;
          chatMessages.push({
            role: m.role,
            content: Array.isArray(content) ? content : content,
          });
        } else {
          chatMessages.push({ role: m.role, content: m.content });
        }
      }
    }

    chatMessages.push(userMessageContent);

    const res = await streamChat({
      messages: chatMessages,
      signal: state.abortCtrl.signal,
      onReasoning: (chunk) => {
        // Surface the model's real reasoning stream while it thinks
        setThinking('Thinking…', chunk);
      },
      onToken: (tok, full) => {
        acc = full;
        removeThinking(); // first token: the answer has started
        if (chatOnScreen(conv)) {
          // Update or create assistant bubble
          let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
          if (!bubble) {
            bubble = document.createElement('div');
            bubble.className = 'msg agent streaming';
            bubble.innerHTML = '<div class="msg-body"><div class="msg-content"></div></div>';
            if (els.conversationMessages) els.conversationMessages.appendChild(bubble);
          }
          const contentDiv = bubble.querySelector('.msg-content');
          if (contentDiv) contentDiv.innerHTML = renderMarkdown(acc);
          els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
        }
      },
    });
    const finalText = res.content || acc || '(no response)';

    // Learn lasting facts from this turn in the background (never blocks the reply).
    learnFromTurn(conv, text, finalText);

    // Save assistant message to cache
    if (conv) {
      const srcs = [...(res.sources || []), ...integrationSources];
      conv.messages.push({ role: 'assistant', content: finalText, sources: srcs });
      conv.updatedAt = Date.now();
      autoTitleConversation(conv); // first answer names the conversation
      saveConversationCache();
      renderConversationList();
    }

    // Clear attachments after successful send
    clearAttachments();

    // Final render in detail panel
    if (chatOnScreen(conv)) {
      let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
      if (bubble) {
        bubble.classList.remove('streaming');
        const contentDiv = bubble.querySelector('.msg-content');
        if (contentDiv) contentDiv.innerHTML = renderMarkdown(finalText);
        if (conv) attachAnswerActions(bubble, conv.messages.length - 1);
      } else if (conv) showConversationDetail(conv.id); // opened again just as the reply ended
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  } catch (err) {
    if (state.abortCtrl?.signal.aborted) {
      toast('Message stopped');
    } else {
      toast('Error: ' + (err?.message || 'Something went wrong'), 'error');
      if (conv) conv.messages.pop(); // remove the unanswered user turn
      // Clear attachments even on error
      clearAttachments();
    }
  } finally {
    removeThinking();
    state.abortCtrl = null;
    state.activeRequest = null;
    state.replyConv = null;
    syncSendButton();
    if (els.zaraStop) els.zaraStop.hidden = true;
    autoGrowTextarea();
  }
}

/** Clear pending attachments after sending */
export function clearAttachments() {
  if (state.attachments && state.attachments.length > 0) {
    state.attachments = [];
    if (els.zaraAttachments) els.zaraAttachments.hidden = true;
  }
}

/* ---------- Stop Zara ---------- */
export function stopZara() {
  if (state.abortCtrl) {
    state.abortCtrl.abort();
  }
  if (els.zaraStop) els.zaraStop.hidden = true;
  syncSendButton();
}

/* ---------- File attachment (shared by picker, paste and drag-drop) ---------- */
export const MAX_ATTACHMENTS = 4;

/** Add a chip to the composer for one already-decoded image. */
export function appendAttachmentChip(att) {
  state.attachments.push(att);
  if (!els.zaraAttachments) return;
  els.zaraAttachments.hidden = false;
  const chip = document.createElement('div');
  chip.className = att.kind === 'file' ? 'chip-image chip-file' : 'chip-image';
  chip.innerHTML = att.kind === 'file'
    ? `${docBadgeHtml(fileExt(att.name))}<small></small><button class="chip-del" type="button" aria-label="Remove attachment">&times;</button>`
    : `<img src="${att.dataUrl}" alt=""><small></small><button class="chip-del" type="button" aria-label="Remove attachment">&times;</button>`;
  chip.querySelector('small').textContent = att.name;
  chip.querySelector('.chip-del')?.addEventListener('click', () => {
    state.attachments = state.attachments.filter((a) => a !== att);
    chip.remove();
    if (state.attachments.length === 0) els.zaraAttachments.hidden = true;
    syncSendButton();
  });
  els.zaraAttachments.appendChild(chip);
}

/** Read a list of File objects, keeping images only (max 4 per message). */
export function addImageFiles(files) {
  const all = Array.from(files || []).filter(Boolean);
  const images = all.filter((f) => f.type.startsWith('image/'));
  let added = addDocumentFiles(all.filter((f) => !f.type.startsWith('image/')));
  if (!images.length) return added;
  for (const file of images) {
    if (state.attachments.length >= MAX_ATTACHMENTS) {
      toast(`Up to ${MAX_ATTACHMENTS} images per message`, 'error');
      break;
    }
    added++;
    const reader = new FileReader();
    reader.onload = (ev) => {
      appendAttachmentChip({ name: file.name || 'image', type: file.type, dataUrl: ev.target.result });
      syncSendButton(); // an image alone is enough to allow sending
    };
    reader.onerror = () => toast(`Could not read ${file.name}`, 'error');
    reader.readAsDataURL(file);
  }
  return added;
}

/** Documents (.docx/.pptx/.txt/.md/.csv/.html) to read or convert. */
export const MAX_DOC_BYTES = 15 * 1024 * 1024;
export function addDocumentFiles(files) {
  let added = 0;
  for (const file of files) {
    const ext = fileExt(file.name);
    if (!DOC_FILE_EXTS.includes(ext)) {
      toast(`Can't attach .${ext || '?'} files. Use PDF, Word, PowerPoint, text, Markdown or CSV.`, 'error');
      continue;
    }
    if (file.size > MAX_DOC_BYTES) { toast(`${file.name} is larger than 15 MB`, 'error'); continue; }
    if (state.attachments.length >= MAX_ATTACHMENTS) { toast(`Up to ${MAX_ATTACHMENTS} attachments per message`, 'error'); break; }
    added++;
    const reader = new FileReader();
    reader.onload = (ev) => {
      appendAttachmentChip({ kind: 'file', name: file.name, type: file.type || ext, dataUrl: ev.target.result });
      // "Convert a file…" prefilled "Convert to PDF": a PDF goes to Word instead.
      if (ext === 'pdf' && els.zaraInput && els.zaraInput.value.trim() === 'Convert to PDF') els.zaraInput.value = 'Convert to Word';
      syncSendButton();
    };
    reader.onerror = () => toast(`Could not read ${file.name}`, 'error');
    reader.readAsDataURL(file);
  }
  return added;
}

/* Drag & drop images onto the chat panel / composer.
   The composer lives INSIDE the detail panel, so every handler stops
   propagation — otherwise one drop would bubble and attach each image twice. */
export function wireImageDrop(el) {
  if (!el) return;
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');

  el.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth++;
    el.classList.add('drag-over');
  });
  el.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  });
  // dragleave may report no `types` in some browsers — don't gate on it
  el.addEventListener('dragleave', (e) => {
    e.stopPropagation();
    depth = Math.max(0, depth - 1);
    if (!depth) el.classList.remove('drag-over');
  });
  el.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    el.classList.remove('drag-over');
    const added = addImageFiles(e.dataTransfer.files);
    if (added) toast(added === 1 ? 'File attached' : `${added} files attached`);
    else toast('Drop images, or .docx, .pptx, .txt, .md or .csv files', 'error');
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startZaraConversations() {
  wideZaraMq.addEventListener?.('change', (e) => {
    if (state.activeView !== 'zara') return;
    if (!e.matches && state.selectedConversationId) els.zaraConversations.hidden = true; // keep the open chat
    else showConversationList();
  });

  els.conversationMessages?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-starter]');
    if (!b || !els.zaraInput) return;
    els.zaraInput.value = b.dataset.starter; // filled in, not sent: the person can finish it first
    els.zaraInput.dispatchEvent(new Event('input', { bubbles: true }));
    els.zaraInput.focus();
  });

  els.conversationMessages?.addEventListener('click', async (e) => {
    // "Remembered: …" note → Settings → Memory
    if (e.target.closest('[data-open-memory]')) { openSettings('memory'); return; }
    // Generated document: Download button on the file card
    const dl = e.target.closest('[data-doc-download]');
    if (dl) {
      const { conv } = activeChatContext();
      const id = dl.dataset.docDownload;
      const msg = conv && conv.messages.find((m) => m.file && m.file.id === id);
      if (msg) downloadStoredFile(msg.file);
      return;
    }
    // Export menu: PDF / Word / PowerPoint of this answer
    const exp = e.target.closest('[data-export-fmt]');
    if (exp) {
      const bubble = exp.closest('.msg');
      const idx = Number(bubble && bubble.dataset.idx);
      const { conv, sales } = activeChatContext();
      const msg = conv && Number.isInteger(idx) ? conv.messages[idx] : null;
      exp.closest('.msg-export-menu').hidden = true;
      if (msg) exportAnswer(msg, exp.dataset.exportFmt, (conv && conv.title) || (sales ? 'Sales Agent answer' : 'Zara answer'));
      return;
    }
    const btn = e.target.closest('[data-msg-act]');
    if (!btn) return;
    if (btn.dataset.msgAct === 'export') {
      const menu = btn.parentElement.querySelector('.msg-export-menu');
      const open = menu.hidden;
      els.conversationMessages.querySelectorAll('.msg-export-menu').forEach((m) => { m.hidden = true; });
      menu.hidden = !open;
      return;
    }
    const bubble = btn.closest('.msg');
    const idx = Number(bubble && bubble.dataset.idx);
    const { sales, conv, busy } = activeChatContext();
    const msg = conv && Number.isInteger(idx) ? conv.messages[idx] : null;
    if (!msg) return;
    const text = messagePlainText(msg);
    const act = btn.dataset.msgAct;

    if (act === 'copy') {
      if (await copyText(text)) {
        btn.innerHTML = ANSWER_ICONS.check;
        btn.classList.add('is-done');
        setTimeout(() => { btn.innerHTML = ANSWER_ICONS.copy; btn.classList.remove('is-done'); }, 1500);
        toast('Copied');
      } else {
        toast('Could not copy. Select the text and copy it manually.', 'error');
      }
      return;
    }

    if (act === 'share') {
      const title = (conv && conv.title) || (sales ? 'Sales Agent answer' : 'Zara answer');
      if (navigator.share) {
        try { await navigator.share({ title, text }); } catch (err) { if (err && err.name !== 'AbortError') toast('Could not open sharing', 'error'); }
        return;
      }
      if (await copyText(text)) toast('Copied. Paste it anywhere to share.');
      else toast('Sharing is not available in this browser', 'error');
      return;
    }

    if (act === 'regenerate') {
      if (busy) { toast('Wait for the current answer to finish'); return; }
      if (idx !== conv.messages.length - 1) return;
      let u = idx - 1;
      while (u >= 0 && conv.messages[u].role !== 'user') u -= 1;
      if (u < 0) return;
      const userMsg = conv.messages[u];
      // Drop the question and its answer; sending re-adds the question.
      conv.messages.splice(u);
      conv.updatedAt = Date.now();
      if (sales) {
        saveSalesConversationCache();
        showSalesConversationDetail(conv.id);
      } else {
        saveConversationCache();
        showConversationDetail(conv.id);
        state.attachments = Array.isArray(userMsg.attachments) ? userMsg.attachments.filter((a) => a && a.dataUrl).slice(0, 4) : [];
      }
      if (els.zaraInput) els.zaraInput.value = messagePlainText(userMsg);
      if (sales) sendSalesMessage(); else sendZaraMessage();
    }
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startZaraComposer() {
  /* ---------- Composer event listeners (dispatch by active agent) ---------- */
  els.zaraSend?.addEventListener('click', () => {
    if (state.activeAgent === 'sales') {
      sendSalesMessage();
    } else {
      sendZaraMessage();
    }
  });
  els.zaraStop?.addEventListener('click', () => {
    if (state.activeAgent === 'sales') {
      stopSales();
    } else {
      stopZara();
    }
  });

  els.zaraInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (state.activeAgent === 'sales') {
        sendSalesMessage();
      } else {
        sendZaraMessage();
      }
    }
    autoGrowTextarea();
  });

  els.zaraInput?.addEventListener('input', () => {
    autoGrowTextarea();
    syncSendButton();
  });

  els.zaraAttach?.addEventListener('click', () => {
    els.zaraFileInput?.click();
  });

  /* Create menu in the composer: prefill a document request or pick a file to convert */
  els.zaraDocTools?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = els.zaraDocMenu.hidden;
    els.zaraDocMenu.hidden = !open;
    els.zaraDocTools.setAttribute('aria-expanded', String(open));
  });
  els.zaraDocMenu?.addEventListener('click', (e) => {
    const item = e.target.closest('button');
    if (!item) return;
    els.zaraDocMenu.hidden = true;
    els.zaraDocTools.setAttribute('aria-expanded', 'false');
    if (item.dataset.docAttach) {
      if (els.zaraInput && !els.zaraInput.value.trim()) els.zaraInput.value = 'Convert to PDF';
      els.zaraFileInput?.click();
      return;
    }
    if (els.zaraInput) {
      els.zaraInput.value = item.dataset.docPrefill || '';
      els.zaraInput.focus();
      els.zaraInput.setSelectionRange(els.zaraInput.value.length, els.zaraInput.value.length);
      autoGrowTextarea();
      syncSendButton();
    }
  });
  document.addEventListener('click', (e) => {
    if (els.zaraDocMenu && !els.zaraDocMenu.hidden && !e.target.closest('.doc-tools')) {
      els.zaraDocMenu.hidden = true;
      els.zaraDocTools?.setAttribute('aria-expanded', 'false');
    }
    if (!e.target.closest('.msg-export')) {
      document.querySelectorAll('.msg-export-menu').forEach((m) => { m.hidden = true; });
    }
  });

  els.zaraFileInput?.addEventListener('change', (e) => {
    addImageFiles(e.target.files);
    e.target.value = '';
  });

  /* Paste an image from the clipboard straight into the composer */
  els.zaraInput?.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    // Screenshots usually land in .files; some browsers only expose .items
    let files = Array.from(dt.files || []);
    if (!files.length && dt.items) {
      files = Array.from(dt.items)
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter(Boolean);
    }
    if (!files.length) return; // plain text — let the browser handle it
    const added = addImageFiles(files);
    if (added) {
      e.preventDefault();
      toast(added === 1 ? 'Image pasted' : `${added} images pasted`);
    }
  });
  wireImageDrop(document.querySelector('.composer.zara-composer'));
  wireImageDrop(els.conversationDetail);

  /* ---------- Web research toggle ---------- */
  els.zaraWebToggle?.addEventListener('click', (e) => {
    const pressed = els.zaraWebToggle.getAttribute('aria-pressed') === 'true';
    els.zaraWebToggle.setAttribute('aria-pressed', String(!pressed));
    els.zaraWebToggle.classList.toggle('active', !pressed);
    state.prefs.webResearch = !pressed;
    savePrefs();
    toast('Web research ' + (!pressed ? 'on' : 'off'));
  });

  /* ---------- Mic / voice ---------- */
  els.zaraMic?.addEventListener('click', (e) => {
    const pressed = els.zaraMic.getAttribute('aria-pressed') === 'true';
    els.zaraMic.setAttribute('aria-pressed', String(!pressed));
    els.zaraMic.classList.toggle('listening', !pressed);
    toast(!pressed ? 'Listening...' : 'Microphone off');
  });
}
