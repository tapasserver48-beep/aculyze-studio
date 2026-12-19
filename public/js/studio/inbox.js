/**
 * Inbox: direct messages, the notifications bell, photos and voice notes, sending, and
 * "AI drafts a message for you" (you check it before it is sent).
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { agentAsk, inboxContacts, inboxDelete, inboxMessages, inboxRead, inboxSend, inboxThreads, streamChat } from '../api.js';
import { renderMarkdown } from '../markdown.js';
import { agentKey } from '../work-ui.js';
import { authState } from './auth.js';
import { chatUnsubscribe, closeChannelDetail, refreshChannels, renderChannelList, sendChannelMessage, sendTyping, setInboxMode } from './channels.js';
import { aiDraft, aiEls, chatState, els, inboxState, openAnyTask, setView, showAppConfirm, state, timeAgo, toast, views } from './core.js';
import { autoGrowTextarea } from './zara.js';
import { esc } from './sales-dashboard.js';

/* ---------- Inbox rendering ----------
   Uses the existing conversation-row classes (.inbox-who / .inbox-copy / .inbox-meta)
   so each row shows avatar, name, online status, last message, time and unread count. */
export function renderInboxList() {
  if (!els.inboxList) return;
  if (chatState.mode === 'channels') { renderChannelList(); return; }
  const users = inboxState.users;
  els.inboxList.innerHTML = '';

  if (!users || users.length === 0) {
    if (els.inboxEmpty) els.inboxEmpty.style.display = '';
    return;
  }

  if (els.inboxEmpty) els.inboxEmpty.style.display = 'none';

  for (const user of users) {
    const initial = String(user.avatar || user.name || '?').trim().charAt(0).toUpperCase() || '?';

    const li = document.createElement('li');
    li.className = 'inbox-row';
    li.dataset.userId = user.id;
    li.tabIndex = 0;
    if (inboxState.selectedUserId === user.id) li.classList.add('active');

    const who = document.createElement('span');
    who.className = 'inbox-who';
    who.textContent = initial;
    const agentKey = agentKeyOf(user);
    if (agentKey) who.dataset.agent = agentKey;

    const copy = document.createElement('span');
    copy.className = 'inbox-copy';

    const nameRow = document.createElement('span');
    nameRow.className = 'inbox-name-row';
    const name = document.createElement('strong');
    name.className = 'inbox-name';
    name.textContent = user.name || 'Unknown';
    nameRow.append(name);
    if (agentKey) {
      const tag = document.createElement('span');
      tag.className = 'inbox-chan-tag';
      tag.textContent = 'AI';
      nameRow.append(tag);
    }

    const preview = document.createElement('small');
    preview.className = 'inbox-preview';
    // Previews are plain text: drop markdown marks and task/report link tokens.
    preview.textContent = String(user.lastMessage || '')
      .replace(/\[(?:task|checkin):[^\]]+\]/g, '')
      .replace(/[*_`#>|]+/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'No messages yet';

    copy.append(nameRow, preview);

    const side = document.createElement('span');
    side.className = 'inbox-side';
    const time = document.createElement('span');
    time.className = 'inbox-meta';
    time.textContent = user.updatedAt ? timeAgo(user.updatedAt) : '';
    side.appendChild(time);

    if (Number(user.unread) > 0) {
      const unread = document.createElement('span');
      unread.className = 'inbox-unread';
      unread.textContent = String(user.unread);
      unread.setAttribute('aria-label', `${user.unread} unread`);
      side.appendChild(unread);
    }

    li.append(who, copy, side);
    li.addEventListener('click', () => selectInboxUser(user.id));
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectInboxUser(user.id);
      }
    });
    els.inboxList.appendChild(li);
  }
  filterInboxRows(); // a new message must not undo the search
}

/* ---------- Load inbox contacts: registered local accounts only ----------
 * The Inbox page lists people who can actually sign in and reply — LMS
 * employees were removed from this view (Phase 1); Command Centre still
 * shows the full LMS roster. */
export async function loadInboxUsers() {
  const [threadsRes, contactsRes] = await Promise.allSettled([
    inboxThreads(),
    inboxContacts(),
  ]);

  const contacts = contactsRes.status === 'fulfilled' ? (contactsRes.value.contacts || []) : [];
  const threads = threadsRes.status === 'fulfilled' ? (threadsRes.value.threads || []) : [];

  if (threadsRes.status === 'fulfilled' && threadsRes.value.me) {
    inboxState.meId = threadsRes.value.me;
  }
  const threadMap = {};
  for (const t of threads) threadMap[t.peerId] = t;
  inboxState.threads = threadMap;

  // Local accounts only — they can actually reply.
  const merged = [];
  const seen = new Set();
  const push = (u) => {
    if (!u || !u.id || seen.has(u.id)) return;
    seen.add(u.id);
    merged.push(u);
  };

  for (const c of contacts) {
    push({ id: c.id, name: c.name || 'Member', role: c.role || 'Local account', kind: 'account', status: 'offline', employee_code: c.employee_code || '' });
  }

  for (const u of merged) {
    const t = threadMap[u.id];
    if (!t) continue;
    u.lastMessage = t.preview || '';
    u.updatedAt = t.lastTs || 0;
    u.unread = t.unread || 0;
    // Only adopt a real stored name — a thread whose peerName is just the
    // peer id is an unknown name, not a better one than the contact list.
    if (t.peerName && t.peerName !== t.peerId && u.kind !== 'account') u.name = t.peerName;
  }

  // Someone wrote to us but isn't in the contact source yet. LMS peers
  // (`emp-*`) stay out of this page — they belong to Command Centre.
  for (const t of threads) {
    if (seen.has(t.peerId)) continue;
    if (String(t.peerId).startsWith('emp-')) continue;
    push({
      id: t.peerId,
      name: t.peerName || t.peerId,
      role: t.peerRole || (String(t.peerId).startsWith('usr-') ? 'Local account' : 'Contact'),
      kind: String(t.peerId).startsWith('usr-') ? 'account' : 'contact',
      status: 'offline',
      lastMessage: t.preview || '',
      updatedAt: t.lastTs || 0,
      unread: t.unread || 0,
    });
  }

  merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  inboxState.users = merged;
  renderInboxList();
}

/* ---------- Show inbox user detail (header + rendered history) ---------- */
export function showInboxUserDetail(userId) {
  if (!els.inboxDetail) return;

  els.inboxDetail.hidden = false;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = 'none';

  const user = inboxState.users.find((u) => u.id === userId);
  if (!user) return;

  if (els.inboxDetailName) els.inboxDetailName.textContent = user.name;
  if (els.inboxDetailRole) { // the role of an AI employee is usually its name again
    const role = user.role === 'Human employee' ? 'Team member' : user.role;
    els.inboxDetailRole.textContent = role && role !== user.name ? role : '';
  }
  if (els.inboxDetailAvatar) {
    els.inboxDetailAvatar.textContent = user.avatar || user.name.charAt(0).toUpperCase();
    const agentKey = agentKeyOf(user);
    if (agentKey) els.inboxDetailAvatar.dataset.agent = agentKey; else delete els.inboxDetailAvatar.dataset.agent;
    if (els.inboxMessages) { if (agentKey) els.inboxMessages.dataset.agent = agentKey; else delete els.inboxMessages.dataset.agent; }
  }
  if (els.inboxDetailStatusDot && els.inboxDetailStatusText) {
    const isAi = String(user.id || '').startsWith('emp-ai-');
    const isOnline = isAi || user.status === 'online';
    els.inboxDetailStatusDot.parentElement.hidden = !isOnline; // nobody reports being online, so "Offline" would say nothing
    els.inboxDetailStatusDot.className = `status-dot ${isOnline ? 'online' : 'offline'}`;
    els.inboxDetailStatusText.textContent = isAi ? 'AI employee, always available' : (isOnline ? 'Online' : 'Offline');
  }

  renderInboxMessages(userId);
}

/** Rebuild the message list for one peer from the local (server-backed) cache. */
export function renderInboxMessages(userId) {
  if (!els.inboxMessages) return;
  if (inboxState.selectedUserId !== userId) return;
  // 1:1 threads get the WhatsApp-style bubbles (time inside, tails, grouping);
  // the channels renderer drops this class and keeps its original layout.
  els.inboxMessages.classList.add('dm-thread');

  const messages = inboxState.messages[userId] || [];
  els.inboxMessages.innerHTML = '';

  if (!messages.length) {
    const empty = document.createElement('div');
    empty.className = 'inbox-thread-empty';
    empty.textContent = 'No messages yet. Say hello.';
    els.inboxMessages.appendChild(empty);
    return;
  }

  // Group messages by sender AND day so a run of one person's messages reads
  // as a single block: tight gaps, one visible timestamp, WhatsApp-style
  // corner radii (first bubble of a run keeps its top corner, the last one
  // gets the tail).
  let lastDate = messages.length ? new Date(messages[0].timestamp).toLocaleDateString() : null;
  let lastSender = null;

  stopActiveVoice(); // a re-render tears the old <audio> elements down

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const msgDate = new Date(msg.timestamp);
    const dateStr = msgDate.toLocaleDateString();
    const role = msg.role === 'assistant' ? 'agent' : 'user';

    if (dateStr !== lastDate && i > 0) {
      const dateDiv = document.createElement('div');
      dateDiv.className = 'msg-date';
      dateDiv.textContent = dateStr;
      els.inboxMessages.appendChild(dateDiv);
      lastDate = dateStr;
      lastSender = null; // a new day restarts the run
    }

    const next = messages[i + 1];
    const nextRole = next ? (next.role === 'assistant' ? 'agent' : 'user') : null;
    const nextDay = next ? new Date(next.timestamp).toLocaleDateString() : null;
    const runStart = lastSender !== role;
    const runEnd = !next || nextRole !== role || nextDay !== dateStr;

    const msgEl = document.createElement('div');
    const isGenerated = !!msg.generated;
    const atts = Array.isArray(msg.attachments) ? msg.attachments : [];
    const deleted = !!msg.deleted;
    const hasImage = atts.some((a) => a && a.kind === 'image');
    msgEl.className = `msg ${role}`
      + (isGenerated && !deleted ? ' generated' : '')
      + (runStart ? ' msg-first' : ' msg-grouped')
      + (runEnd ? ' msg-last' : '')
      + (deleted ? ' deleted' : '');
    msgEl.dataset.timestamp = msg.timestamp;
    if (msg.id) msgEl.dataset.messageId = msg.id;

    const timeStr = msgDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const mediaHtml = deleted ? '' : renderAttachmentHtml(atts);
    // [task:<id>] tokens posted by AI employees become an "Open task" button.
    const textHtml = deleted || !msg.content ? '' : renderMarkdown(msg.content)
      .replace(/\[task:([\w-]{4,64})\]/g, '<button type="button" class="msg-task-link" data-open-task="$1">Open task</button>')
      .replace(/\[checkin:([\w-]{4,64}):(\d{4}-\d{2}-\d{2})\]/g, (m, cid, day) => (['founder', 'admin', 'manager'].includes(authState.user && authState.user.role)
        ? `<span class="msg-report-links"><button type="button" class="msg-task-link" data-open-checkin="${cid}" data-day="${day}">Open report</button><button type="button" class="msg-task-link" data-xlsx-checkin="${cid}" data-day="${day}">Download Excel</button></span>`
        : ''));
    const aiThread = String(userId || '').startsWith('emp-ai-');
    // Giving work to AI employees is for managers, admins and founders (Tasks redesign stage 1).
    const canMakeTask = aiThread && role === 'user' && !deleted && !!msg.content && msg.content.trim().length >= 3
      && ['founder', 'admin', 'manager'].includes(authState.user && authState.user.role);
    const inner = deleted
      ? `<div class="msg-content msg-deleted"><svg class="tomb-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg><span>Message deleted</span></div>`
      : `<div class="msg-content">${mediaHtml}${textHtml ? `<div class="msg-text">${textHtml}</div>` : ''}</div>`;

    // The ⋯ button is a sibling of the bubble, not a child: inside .msg-body
    // its 44px row inflated every bubble (the "misaligned" look). The CSS
    // places it in the gutter beside the bubble via flex `order`.
    // Inline SVG (not the Material ligature) so it renders even if the
    // icon webfont never loads.
    msgEl.innerHTML = `
      <div class="msg-body${atts.length ? ' has-media' : ''}${deleted ? ' deleted' : ''}">
        ${isGenerated && !deleted && !aiThread ? '<span class="msg-ai-tag">AI drafted</span>' : ''}
        ${inner}
        ${!deleted ? `<span class="msg-time">${timeStr}</span>` : ''}
        ${canMakeTask ? '<button type="button" class="msg-make-task" data-make-task title="Create a task from this message and start working on it">Make this a task</button>' : ''}
      </div>
      <button class="msg-act" type="button" aria-label="Message options" title="Message options" aria-haspopup="menu">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
      </button>
    `;
    msgEl._attachments = atts;
    msgEl._message = msg;
    els.inboxMessages.appendChild(msgEl);
    wireAudioPlayers(msgEl, atts);
    wireMessageActions(msgEl, msg);
    lastSender = role;
  }

  // "Typing…" while an AI employee is composing its chat reply.
  const typing = inboxState.aiTyping;
  if (typing && typing.peer === userId) {
    const replied = messages.some((m) => m.role === 'assistant' && (m.timestamp || 0) >= typing.since);
    if (replied || Date.now() - typing.since > 25000) {
      inboxState.aiTyping = null;
    } else {
      // Re-check when the wait runs out, so the dots never linger if no reply comes.
      clearTimeout(inboxState.aiTypingTimer);
      inboxState.aiTypingTimer = setTimeout(() => renderInboxMessages(userId), 25000 - (Date.now() - typing.since) + 50);
      const t = document.createElement('div');
      t.className = 'msg agent msg-first msg-last msg-typing';
      t.innerHTML = '<div class="msg-body"><div class="msg-content"><span class="chat-typing-dots" aria-label="Typing"><i></i><i></i><i></i></span></div></div>';
      els.inboxMessages.appendChild(t);
    }
  }
  els.inboxMessages.scrollTop = els.inboxMessages.scrollHeight;

  // A lazy photo resolves after the scroll above and grows the list, which
  // left the thread parked above the newest messages (hidden behind the
  // composer). Re-pin to the bottom once each pending image has a size.
  els.inboxMessages.querySelectorAll('.msg-img').forEach((img) => {
    if (img.complete) return;
    img.addEventListener('load', () => {
      if (inboxState.selectedUserId === userId) {
        els.inboxMessages.scrollTop = els.inboxMessages.scrollHeight;
      }
    }, { once: true });
  });
}

/* ---------- Message attachments: photos + voice notes ---------- */

/** Conversation-list preview for an attachment-only send — mirrors the
 *  server's previewOf() so the row and the thread agree. */
export function attachmentPreview(attachments) {
  const atts = attachments || [];
  if (atts.some((a) => a && a.kind === 'image')) return 'Photo';
  if (atts.length) return 'Voice message';
  return '';
}

export function fmtClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** HTML for a message's attachments. Audio keeps only an index here — the
 *  data URL is handed to the <audio> element in wireAudioPlayers() instead of
 *  being re-parsed out of a megabyte-scale attribute. */
export function renderAttachmentHtml(attachments) {
  return (attachments || []).map((a, i) => {
    if (!a || !a.data) return '';
    if (a.kind === 'image') {
      return `<img class="msg-img" src="${a.data}" alt="${a.name ? esc(a.name) : 'Photo'}" loading="lazy" decoding="async">`;
    }
    if (a.kind !== 'audio') return '';
    const durSec = Number(a.dur) || 0;
    // Inline SVG icons instead of Material ligature text: a ligature renders
    // as the literal word ("play"/"pause") whenever the icon webfont is slow
    // or blocked. The .playing class on .msg-audio swaps which SVG shows.
    return `
      <div class="msg-audio" data-att="${i}">
        <button class="audio-play" type="button" aria-label="Play voice message">
          <svg class="ico-play" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z"/></svg>
          <svg class="ico-pause" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>
        </button>
        <div class="audio-track" role="slider" tabindex="0" aria-label="Seek voice message"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="audio-fill"></div>
        </div>
        <span class="audio-time">${fmtClock(durSec)}</span>
      </div>`;
  }).join('');
}

/** Only one voice note plays at a time (and a re-render stops it). */
export let activeVoice = null;

export function stopActiveVoice() {
  if (!activeVoice) return;
  try { activeVoice.audio.pause(); } catch { /* already gone */ }
  activeVoice = null;
}

export function wireAudioPlayers(root, attachments) {
  const atts = attachments || root._attachments || [];
  root.querySelectorAll('.msg-audio').forEach((wrap) => {
    const a = atts[Number(wrap.dataset.att) || 0];
    if (!a || !a.data || a.kind !== 'audio') return;

    const btn = wrap.querySelector('.audio-play');
    const track = wrap.querySelector('.audio-track');
    const fill = wrap.querySelector('.audio-fill');
    const timeEl = wrap.querySelector('.audio-time');
    const durSec = Number(a.dur) || 0;

    // `audio/webm;codecs=opus` would break the data URL's own parameter
    // parsing — the stored blob type is already parameter-free.
    const audio = new Audio(a.data);
    audio.preload = 'metadata';

    const total = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durSec);
    const paint = () => {
      const d = total();
      const pct = d ? Math.min(100, (audio.currentTime / d) * 100) : 0;
      if (fill) fill.style.width = `${pct}%`;
      if (track) track.setAttribute('aria-valuenow', String(Math.round(pct)));
      // Duration while idle, elapsed position once playback has started —
      // the time is always visible (never collapsed).
      if (timeEl) timeEl.textContent = fmtClock(audio.currentTime > 0 ? audio.currentTime : d);
    };

    audio.addEventListener('timeupdate', paint);
    audio.addEventListener('loadedmetadata', paint);
    audio.addEventListener('play', () => {
      if (activeVoice && activeVoice.audio !== audio) stopActiveVoice();
      activeVoice = { audio, wrap };
      wrap.classList.add('playing'); // CSS swaps the play/pause SVG
      if (btn) btn.setAttribute('aria-label', 'Pause voice message');
    });
    // Pause AND natural end both settle back to the idle state.
    const settle = () => {
      wrap.classList.remove('playing');
      if (btn) btn.setAttribute('aria-label', 'Play voice message');
      if (activeVoice && activeVoice.audio === audio) activeVoice = null;
    };
    audio.addEventListener('pause', settle);
    audio.addEventListener('ended', () => { audio.currentTime = 0; settle(); paint(); });

    btn?.addEventListener('click', () => {
      if (audio.paused) {
        audio.play().catch(() => toast('Could not play this voice note', 'error'));
      } else {
        audio.pause();
      }
    });
    track?.addEventListener('click', (e) => {
      const d = total();
      if (!d) return;
      const r = track.getBoundingClientRect();
      audio.currentTime = Math.max(0, Math.min(d, ((e.clientX - r.left) / r.width) * d));
      paint();
    });
    track?.addEventListener('keydown', (e) => {
      const d = total();
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); btn?.click(); return; }
      if (!d) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); audio.currentTime = Math.min(d, audio.currentTime + 5); paint(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); audio.currentTime = Math.max(0, audio.currentTime - 5); paint(); }
    });
  });
}

/* ---------- Per-message actions (⋯ → delete) ---------- */

export function closeMessageMenus() {
  document.querySelectorAll('.msg-menu').forEach((m) => m.remove());
}

/** Identity colour key for an AI employee contact (see theme-aurora.css --agent-*). */
export function agentKeyOf(user) {
  return String(user?.id || '').startsWith('emp-ai-') ? agentKey(user.name) : '';
}

export function wireMessageActions(msgEl, msg) {
  const act = msgEl.querySelector('.msg-act');
  if (!act) return;
  act.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasOpen = !!msgEl.querySelector('.msg-menu');
    closeMessageMenus();
    if (wasOpen) return; // second click closes it again
    openMessageMenu(msgEl, msg);
  });
}

export function openMessageMenu(msgEl, msg) {
  const menu = document.createElement('div');
  menu.className = 'msg-menu';
  menu.setAttribute('role', 'menu');
  const mine = msg.role === 'user';
  const items = [{ act: 'me', label: 'Delete for me' }];
  if (mine && !msg.deleted) items.push({ act: 'all', label: 'Delete for everyone' });
  menu.innerHTML = items
    .map((it) => `<button type="button" role="menuitem" data-act="${it.act}">${it.label}</button>`)
    .join('');
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const scope = b.dataset.act === 'all' ? 'everyone' : 'me';
    closeMessageMenus();
    deleteInboxMessage(msg, scope);
  });
  msgEl.appendChild(menu);
  menu.querySelector('button')?.focus();
}

/** Delete locally + on the server. "Everyone" leaves a tombstone both sides
 *  render as "Message deleted"; "me" only drops this account's copy. */
export async function deleteInboxMessage(msg, scope) {
  const peerId = inboxState.selectedUserId;
  if (!peerId) return;
  if (!msg.id) { toast('That message cannot be deleted', 'error'); return; }

  const ok = await showAppConfirm({
    title: scope === 'everyone' ? 'Delete for everyone' : 'Delete for me',
    detail: scope === 'everyone'
      ? 'This message is removed for both of you. The other person will see "Message deleted".'
      : 'This message is removed from your conversation only. The other person keeps it.',
    okLabel: 'Delete',
    cancelLabel: 'Cancel',
  });
  if (!ok) return;

  try {
    await inboxDelete({ id: msg.id, scope });
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'unauthenticated')) {
      toast('Your session ended — sign in again', 'error');
    } else {
      toast(err?.message || 'Could not delete that message', 'error');
    }
    return;
  }

  const list = inboxState.messages[peerId] || [];
  if (scope === 'everyone') {
    const target = list.find((m) => m.id === msg.id);
    if (target) {
      target.deleted = true;
      target.content = '';
      target.attachments = [];
    }
    applyThreadPreview(peerId, 'Message deleted', msg.timestamp || Date.now());
  } else {
    inboxState.messages[peerId] = list.filter((m) => m.id !== msg.id);
  }
  renderInboxMessages(peerId);
  renderInboxList();
  toast(scope === 'everyone' ? 'Message deleted for everyone' : 'Message deleted');
}

/* ---------- Select inbox user ---------- */
export async function selectInboxUser(userId) {
  if (userId === inboxState.selectedUserId) return;

  if (aiDraft.peer !== userId) closeAiDraft();
  inboxState.selectedUserId = userId;
  renderInboxList();
  showInboxUserDetail(userId);
  await loadInboxHistory(userId);
}

/* ---------- Server-backed helpers: history, merge, read receipts ---------- */

/** Wire message → the shape the bubble renderer already understands. */
export function toClientMessage(m) {
  return {
    id: m.id,
    role: m.from === inboxState.meId ? 'user' : 'assistant',
    content: m.body || '',
    timestamp: m.ts,
    generated: !!m.generated,
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    deleted: !!m.deleted || !!m.deletedAt,
  };
}

/** Merge server messages into the local cache (dedupe by id), oldest first.
 *  A message we already hold can still arrive again as a TOMBSTONE — the
 *  `since` cursor only moves forward on ts, so a delete-for-everyone of an
 *  older message is re-delivered with deleted_at > since. Refresh in place
 *  instead of skipping, or the other side would never see "Message deleted". */
export function mergeMessages(peerId, incoming) {
  const list = inboxState.messages[peerId] || (inboxState.messages[peerId] = []);
  const seen = new Set(list.map((m) => m.id).filter(Boolean));
  let added = 0;
  for (const raw of incoming || []) {
    if (!raw || !raw.id) continue;
    if (seen.has(raw.id)) {
      const idx = list.findIndex((m) => m.id === raw.id);
      if (idx >= 0 && !list[idx].deleted && (raw.deleted || raw.deletedAt)) {
        list[idx] = toClientMessage(raw);
        added += 1;
      }
      continue;
    }
    seen.add(raw.id);
    list.push(toClientMessage(raw));
    added += 1;
  }
  list.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  return added;
}

/** Newest timestamp we already hold for a peer — the `since` poll cursor. */
export function latestTs(peerId) {
  let max = (inboxState.threads[peerId] && inboxState.threads[peerId].lastTs) || 0;
  const list = inboxState.messages[peerId] || [];
  for (const m of list) if ((m.timestamp || 0) > max) max = m.timestamp;
  return max;
}

/** Keep the cached thread summary + the list row in sync after a change. */
export function applyThreadPreview(peerId, preview, lastTs) {
  const t = inboxState.threads[peerId] ||
    (inboxState.threads[peerId] = { peerId, preview: '', lastTs: 0, unread: 0, readTs: 0 });
  t.preview = preview;
  t.lastTs = lastTs;
  const user = inboxState.users.find((u) => u.id === peerId);
  if (user) {
    user.lastMessage = preview;
    user.updatedAt = lastTs;
  }
}

/** Opening a thread (or seeing its message arrive while open) clears it. */
export function markThreadRead(peerId) {
  const t = inboxState.threads[peerId];
  const user = inboxState.users.find((u) => u.id === peerId);
  const hadUnread = (t && t.unread > 0) || (user && user.unread > 0);
  if (t) {
    t.unread = 0;
    t.readTs = Date.now();
  }
  if (user) user.unread = 0;
  clearPeerNotifications(peerId); // it is on screen → the bell stops announcing it
  if (hadUnread) renderInboxList();
  if (authState.user) inboxRead(peerId).catch(() => { /* best-effort receipt */ });
}

/* ---------- Top-bar notifications (the header bell) ---------- */

/** Badge = unread entries in the notification feed. */
export function updateNotifyBadge() {
  const badge = els.notifyBadge;
  if (!badge) return;
  const n = inboxState.notifications.filter((x) => !x.read).length;
  badge.hidden = n === 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  const btn = document.getElementById('btnNotify');
  if (btn) btn.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
}

export function renderNotifyPanel() {
  const list = els.notifyList;
  if (!list) return;
  if (!inboxState.notifications.length) {
    list.innerHTML = '<p class="notify-empty">No notifications.</p>';
    updateNotifyBadge();
    return;
  }
  list.innerHTML = inboxState.notifications.map((n) => `
    <button type="button" class="notify-row${n.read ? '' : ' unread'}" data-peer="${esc(n.peerId)}">
      <span class="notify-row-who">${esc(n.name)}</span>
      <span class="notify-row-body">${esc(n.preview)}</span>
      <span class="notify-row-time">${new Date(n.ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
    </button>`).join('');
  list.querySelectorAll('.notify-row').forEach((row) => {
    row.addEventListener('click', () => openPeerConversation(row.dataset.peer));
  });
  updateNotifyBadge();
}

/**
 * Announce a new direct message. One entry per conversation — a newer message
 * from the same person replaces (and re-lights) theirs instead of stacking.
 */
export function pushNotification(peerId, name, preview, ts) {
  if (!peerId) return;
  const when = Number(ts) > 0 ? Number(ts) : Date.now();
  const list = inboxState.notifications;
  const i = list.findIndex((n) => n.peerId === peerId);
  const entry = {
    id: `${peerId}-${when}`,
    peerId,
    name: String(name || 'Someone'),
    preview: String(preview || 'New message'),
    ts: when,
    read: false,
  };
  if (i >= 0) list[i] = entry; else list.unshift(entry);
  list.sort((a, b) => b.ts - a.ts);
  if (list.length > 30) list.length = 30;
  renderNotifyPanel();
}

/** Reading a conversation removes its notification. Returns true if it did. */
export function clearPeerNotifications(peerId) {
  const before = inboxState.notifications.length;
  inboxState.notifications = inboxState.notifications.filter((n) => n.peerId !== peerId);
  if (inboxState.notifications.length === before) return false;
  renderNotifyPanel();
  return true;
}

export function openNotifyPanel(open) {
  const panel = els.notifyPanel;
  if (!panel) return;
  panel.hidden = !open;
  document.getElementById('btnNotify')?.setAttribute('aria-expanded', String(open));
  if (open) renderNotifyPanel();
}

/** Bell → open that conversation, wherever I am in the app. */
export async function openPeerConversation(peerId) {
  if (!peerId) return;
  openNotifyPanel(false);
  if (state.activeView !== 'inbox') setView('inbox');
  if (chatState.mode === 'channels') setInboxMode('direct');
  clearPeerNotifications(peerId);
  try { await loadInboxUsers(); } catch { /* list refresh is best-effort */ }
  if (inboxState.selectedUserId !== peerId) await selectInboxUser(peerId);
}

/** Full history for one peer, then mark it read. */
export async function loadInboxHistory(peerId) {
  if (!authState.user || !peerId) return;
  try {
    const data = await inboxMessages({ peer: peerId });
    if (inboxState.selectedUserId !== peerId) return; // user switched away
    if (Array.isArray(data.messages)) mergeMessages(peerId, data.messages);
    renderInboxMessages(peerId);
    markThreadRead(peerId);
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'unauthenticated')) return;
    toast('Could not load this conversation', 'error');
  }
}

/* ---------- Receive: polling with a `since` cursor ---------- */

export function pollInboxMessages() {
  if (!authState.user || state.activeView !== 'inbox') return;
  const peer = inboxState.selectedUserId;
  if (!peer || inboxState.activeRequest || inboxState.polling) return;

  inboxState.polling = true;
  inboxMessages({ peer, since: latestTs(peer) })
    .then((data) => {
      if (inboxState.selectedUserId !== peer) return;
      if (!Array.isArray(data.messages) || !data.messages.length) return;
      const added = mergeMessages(peer, data.messages);
      if (!added) return;
      const list = inboxState.messages[peer] || [];
      const last = list[list.length - 1];
      applyThreadPreview(peer, last.content, last.timestamp);
      if (last.role !== 'user') markThreadRead(peer); // it's on screen → read
      renderInboxMessages(peer);
      renderInboxList();
    })
    .catch(() => { /* transient — the next tick retries */ })
    .finally(() => { inboxState.polling = false; });
}

export function pollInboxThreads() {
  // No `activeView` guard on purpose: the header bell must learn about a new
  // message even when the Inbox page is not the one on screen.
  if (!authState.user || inboxState.threadsBusy) return;
  inboxState.threadsBusy = true;
  inboxThreads()
    .then((data) => {
      if (!Array.isArray(data.threads)) return;
      if (data.me) inboxState.meId = data.me;
      const map = {};
      for (const t of data.threads) map[t.peerId] = t;
      const prev = inboxState.threads;
      inboxState.threads = map;

      // A rising unread count is a message that arrived while I was elsewhere —
      // exactly what the bell announces. (The first poll of the session also
      // lights up for anything seeded and still unread.)
      for (const t of data.threads) {
        const before = prev[t.peerId] ? (prev[t.peerId].unread || 0) : 0;
        const after = t.unread || 0;
        if (after > before) pushNotification(t.peerId, t.peerName, t.preview, t.lastTs);
      }

      // New conversation appeared — but LMS peers (`emp-*`) never render on
      // this page, so they must not trigger a reload loop.
      const unknown = data.threads.some((t) =>
        !String(t.peerId).startsWith('emp-') &&
        !inboxState.users.some((u) => u.id === t.peerId));
      if (unknown) { loadInboxUsers(); return; } // a new conversation appeared

      let changed = false;
      for (const user of inboxState.users) {
        const t = map[user.id];
        const unread = t ? (t.unread || 0) : 0;
        const preview = t ? (t.preview || '') : (user.lastMessage || '');
        const lastTs = t ? (t.lastTs || 0) : (user.updatedAt || 0);
        if ((user.unread || 0) !== unread || (user.lastMessage || '') !== preview || (user.updatedAt || 0) !== lastTs) {
          changed = true;
        }
        user.unread = unread;
        user.lastMessage = preview;
        user.updatedAt = lastTs;
      }
      if (changed) renderInboxList();
    })
    .catch(() => { /* transient */ })
    .finally(() => { inboxState.threadsBusy = false; });
}

export function startInboxPolling() {
  if (!authState.user) return;
  if (!inboxState.pollTimer) inboxState.pollTimer = setInterval(pollInboxMessages, 2500);
  startThreadPolling();
}

/**
 * Thread previews + the bell run whenever an account is signed in — not only
 * while the Inbox view is open, so a new message is announced on any screen.
 */
export function startThreadPolling() {
  if (!authState.user) return;
  if (!inboxState.threadTimer) {
    inboxState.threadTimer = setInterval(pollInboxThreads, 5000);
    pollInboxThreads(); // light the bell immediately for anything already unread
  }
}

export function stopInboxPolling() {
  if (inboxState.pollTimer) { clearInterval(inboxState.pollTimer); inboxState.pollTimer = null; }
  if (inboxState.threadTimer) { clearInterval(inboxState.threadTimer); inboxState.threadTimer = null; }
}

/** (Re)load contacts + threads, then keep them fresh while the view is open. */
export async function refreshInbox() {
  await loadInboxUsers();
  startInboxPolling();
  const peer = inboxState.selectedUserId;
  if (peer) await loadInboxHistory(peer);
  // Channels tab keeps its own data fresh too (cheap: one request).
  if (chatState.mode === 'channels') refreshChannels();
}

/* ---------- Photos + voice notes: choose, preview, record ---------- */

/** Client-side caps (the server enforces its own, stricter copies). */
export const MAX_PENDING_FILES = 6;
export const PHOTO_CAP_BYTES = 2 * 1024 * 1024; // 2 MB per photo
export const VOICE_CAP_MS = 120000; // 2 minutes, then the recording stops itself
export const VOICE_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

/** Live recorder state (null when not recording). */
export let voiceRecorder = null;
export let voiceChunks = [];
export let voiceStartedAt = 0;
export let voiceTicker = null;

/** Send is enabled when there is text OR at least one pending attachment. */
export function updateSendEnabled() {
  if (!els.inboxSend) return;
  const text = (els.inboxInput?.value || '').trim();
  els.inboxSend.disabled = !!inboxState.activeRequest || (!text && !inboxState.pending.length);
}

export function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('Could not read that file.'));
    fr.readAsDataURL(file);
  });
}

/** Thumbnails / voice chips for files chosen but not sent yet. */
export function renderPendingAttachments() {
  const wrap = els.inboxPending;
  if (!wrap) return;
  if (!inboxState.pending.length) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    updateSendEnabled();
    return;
  }
  wrap.hidden = false;
  wrap.innerHTML = inboxState.pending.map((p, i) => {
    const remove = `<button type="button" class="pending-remove" data-i="${i}" aria-label="Remove attachment"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>`;
    if (p.kind === 'image') {
      return `<div class="pending-chip"><img src="${p.data}" alt="${esc(p.name || 'Photo')}">${remove}</div>`;
    }
    return `<div class="pending-chip voice"><span class="material-symbols-outlined" aria-hidden="true">mic</span><span class="pending-dur">${fmtClock(p.dur)}</span>${remove}</div>`;
  }).join('');
  wrap.querySelectorAll('button.pending-remove').forEach((b) => {
    b.addEventListener('click', () => {
      inboxState.pending.splice(Number(b.dataset.i) || 0, 1);
      renderPendingAttachments();
    });
  });
  updateSendEnabled();
}

/* ---- recording ---- */

export function setMicRecording(on) {
  const btn = els.inboxMic;
  if (!btn) return;
  btn.classList.toggle('recording', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? 'Stop recording' : 'Voice message — tap to record, tap again to stop';
}

/** The red "Recording 0:12" strip above the composer while the mic runs. */
export function showRecordingChip(on) {
  let chip = document.getElementById('inboxRec');
  if (!on) { chip?.remove(); return; }
  if (chip) return;
  chip = document.createElement('div');
  chip.id = 'inboxRec';
  chip.className = 'inbox-rec';
  chip.setAttribute('role', 'status');
  chip.innerHTML = `
    <span class="rec-dot" aria-hidden="true"></span>
    <span class="rec-label">Recording</span>
    <span class="rec-time" id="inboxRecTime">0:00</span>
    <button type="button" class="rec-stop" aria-label="Stop recording">
      <span class="material-symbols-outlined" aria-hidden="true">stop</span>
    </button>`;
  chip.querySelector('.rec-stop')?.addEventListener('click', stopVoiceRecording);
  els.inboxPending?.parentNode?.insertBefore(chip, els.inboxPending);
}

export function stopVoiceTicker() {
  if (voiceTicker) { clearInterval(voiceTicker); voiceTicker = null; }
}

export function startVoiceTicker() {
  stopVoiceTicker();
  voiceTicker = setInterval(() => {
    const el = document.getElementById('inboxRecTime');
    const secs = Math.floor((Date.now() - voiceStartedAt) / 1000);
    if (el) el.textContent = fmtClock(secs);
    if (Date.now() - voiceStartedAt >= VOICE_CAP_MS) stopVoiceRecording();
  }, 500);
}

/** Mic button: tap to record, tap again to stop (WhatsApp behaviour). */
export async function toggleVoiceRecording() {
  if (voiceRecorder) { stopVoiceRecording(); return; }
  if (chatState.mode === 'channels') { toast('Voice notes can be sent in direct messages', 'info'); return; }
  if (!authState.user) { toast('Sign in to send voice notes', 'error'); return; }
  if (!inboxState.selectedUserId) { toast('Select a conversation first', 'error'); return; }
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Voice notes are not supported in this browser', 'error');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = VOICE_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    voiceChunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) voiceChunks.push(e.data); };
    rec.onstop = () => finishVoiceRecording(rec, stream);
    rec.start();
    voiceRecorder = rec;
    voiceStartedAt = Date.now();
    setMicRecording(true);
    showRecordingChip(true);
    startVoiceTicker();
  } catch {
    toast('Microphone unavailable — check browser permissions', 'error');
    setMicRecording(false);
    showRecordingChip(false);
  }
}

export function stopVoiceRecording() {
  if (!voiceRecorder) return;
  try { voiceRecorder.stop(); } catch { /* already stopped */ }
}

/** Turn the finished recording into a pending voice-note attachment. */
export function finishVoiceRecording(rec, stream) {
  const durSec = Math.max(1, Math.round(Math.min(VOICE_CAP_MS, Date.now() - voiceStartedAt) / 1000));
  try { stream.getTracks().forEach((t) => t.stop()); } catch { /* stream gone */ }
  if (voiceRecorder === rec) voiceRecorder = null;
  voiceChunks = voiceChunks || [];
  setMicRecording(false);
  showRecordingChip(false);
  stopVoiceTicker();

  const mime = String((rec && rec.mimeType) || voiceChunks[0] && voiceChunks[0].type || 'audio/webm').split(';')[0];
  const blob = new Blob(voiceChunks, { type: mime });
  voiceChunks = [];
  if (!blob.size) { toast('Nothing was recorded', 'error'); return; }

  const fr = new FileReader();
  fr.onload = () => {
    inboxState.pending.push({
      kind: 'audio',
      mime: blob.type || 'audio/webm',
      data: String(fr.result || ''),
      name: 'Voice message',
      dur: durSec,
    });
    renderPendingAttachments();
  };
  fr.onerror = () => toast('Could not read the recording', 'error');
  fr.readAsDataURL(blob);
}

/* ---------- Send inbox message (delivered + persisted server-side) ---------- */
export async function sendInboxMessage() {
  // Channels mode posts to the open channel instead of a 1:1 peer.
  if (chatState.mode === 'channels') { await sendChannelMessage(); return; }
  if (!els.inboxInput) return;
  const text = els.inboxInput.value.trim();
  const attachments = inboxState.pending.slice();
  // Attachment-only sends (a photo with no caption, or a voice note) are valid.
  if ((!text && !attachments.length) || inboxState.activeRequest) return;

  if (!authState.user) {
    toast('Sign in to send messages', 'error');
    return;
  }
  const userId = inboxState.selectedUserId;
  if (!userId) return;
  const user = inboxState.users.find((u) => u.id === userId);

  els.inboxInput.value = '';
  els.inboxInput.style.height = 'auto';
  inboxState.pending = [];
  renderPendingAttachments(); // clears the chips and disables Send

  inboxState.activeRequest = true;
  try {
    const { message } = await inboxSend({
      to: userId,
      body: text,
      attachments,
      toName: user ? user.name : '',
      toRole: user ? user.role : '',
    });
    mergeMessages(userId, [message]);
    if (String(userId).startsWith('emp-ai-') && text) inboxState.aiTyping = { peer: userId, since: message.ts || Date.now() };
    applyThreadPreview(userId, text || attachmentPreview(attachments), message.ts);
    markThreadRead(userId); // sending counts as reading that thread
    renderInboxMessages(userId);
    renderInboxList();
  } catch (err) {
    // Put the text AND the attachments back so nothing the user made is lost.
    if (els.inboxInput) { els.inboxInput.value = text; els.inboxInput.style.height = 'auto'; }
    inboxState.pending = attachments;
    renderPendingAttachments();
    if (err && (err.status === 401 || err.code === 'unauthenticated')) {
      toast('Your session ended — sign in again', 'error');
    } else {
      toast(err?.message || 'Message failed to send', 'error');
    }
  } finally {
    inboxState.activeRequest = null;
    updateSendEnabled();
    autoGrowTextarea();
  }
}

export function setAiDraftState(text, busy) {
  if (aiEls.state) aiEls.state.textContent = text || '';
  if (aiEls.send) aiEls.send.disabled = !!busy || !aiDraft.text;
  if (aiEls.regen) aiEls.regen.disabled = !!busy;
}

export function setAiDraftText(text) {
  aiDraft.text = text || '';
  if (aiEls.body) aiEls.body.textContent = aiDraft.text;
  if (aiEls.editBox) aiEls.editBox.value = aiDraft.text;
  if (aiEls.send) aiEls.send.disabled = !aiDraft.text || aiDraft.busy;
}

export function showAiDraftPanel(show) {
  if (aiEls.panel) aiEls.panel.hidden = !show;
}

export function setAiDraftEditing(editing) {
  aiDraft.editing = editing;
  if (aiEls.body) aiEls.body.hidden = editing;
  if (aiEls.editBox) {
    aiEls.editBox.hidden = !editing;
    if (editing) { aiEls.editBox.value = aiDraft.text; aiEls.editBox.focus(); }
  }
  if (aiEls.edit) aiEls.edit.textContent = editing ? 'Done' : 'Edit';
}

export function closeAiDraft() {
  if (aiDraft.abort) {
    try { aiDraft.abort.abort(); } catch { /* noop */ }
    aiDraft.abort = null;
  }
  aiDraft.busy = false;
  aiDraft.instruction = '';
  setAiDraftEditing(false);
  setAiDraftText('');
  showAiDraftPanel(false);
  if (aiEls.state) aiEls.state.textContent = 'Writing…';
}

export async function generateAiDraft() {
  const peer = aiDraft.peer;
  if (!peer || !aiDraft.instruction) return;
  const user = inboxState.users.find((u) => u.id === peer);

  // Vision model required but not available.
  const hasImages = state.attachments && state.attachments.some(a => a.dataUrl && a.dataUrl.startsWith('data:image/'));
  if (hasImages && !state.vision?.available) {
    toast('Images need a vision model for AI analysis — ask admin to load one in LM Studio', 'error');
    return;
  }

  aiDraft.busy = true;
  setAiDraftEditing(false);
  setAiDraftText('');
  setAiDraftState('Writing…', true);
  aiDraft.abort = new AbortController();

  const history = (inboxState.messages[peer] || [])
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'Me' : (user ? user.name : 'Them')}: ${m.content}`)
    .join('\n');

  const system = [
    'You draft a short outgoing chat message on behalf of the user of a local messaging app.',
    `Recipient: ${user ? user.name : 'the contact'}${user && user.role ? ` (${user.role})` : ''}.`,
    history ? `Conversation so far:\n${history}` : 'This is a brand new conversation — there are no previous messages.',
    'Output ONLY the message text that will be sent to the recipient. No quotation marks, no preamble, no subject line, no sign-off unless the instruction asks for one.',
    'Keep it natural, concise and in the language of the instruction.',
  ].join('\n\n');

  try {
    const res = await streamChat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: aiDraft.instruction },
      ],
      signal: aiDraft.abort.signal,
      onToken: (tok, full) => {
        if (!aiDraft.abort || aiDraft.abort.signal.aborted) return;
        setAiDraftText(full);
      },
    });
    if (!aiDraft.abort || aiDraft.abort.signal.aborted) return; // cancelled mid-stream
    const finalText = String(res.content || '').trim();
    setAiDraftText(finalText);
    setAiDraftState(finalText ? 'Review before sending' : 'No draft produced — hit Regenerate', false);
    if (!finalText) toast('The model returned an empty draft.', 'error');
  } catch (err) {
    if (aiDraft.abort && aiDraft.abort.signal.aborted) return; // user cancelled
    setAiDraftState('Draft failed', false);
    toast(err?.message || 'Could not draft a message', 'error');
  } finally {
    aiDraft.busy = false;
    aiDraft.abort = null;
    if (aiEls.send) aiEls.send.disabled = !aiDraft.text;
    if (aiEls.regen) aiEls.regen.disabled = false;
  }
}

/** Composer text is the INSTRUCTION; the draft lands in the preview panel. */
export async function startAiDraft() {
  if (!authState.user) {
    toast('Sign in to use the inbox', 'error');
    return;
  }
  if (!inboxState.selectedUserId) {
    toast('Select a conversation first', 'error');
    return;
  }
  const instruction = (els.inboxInput?.value || '').trim();
  if (!instruction) {
    els.inboxInput?.focus();
    toast('Type what the message should say, then tap the AI button', 'info');
    return;
  }

  if (els.inboxInput) { els.inboxInput.value = ''; els.inboxInput.style.height = 'auto'; }
  updateSendEnabled(); // pending attachments may still be waiting to go out

  if (aiDraft.peer !== inboxState.selectedUserId) closeAiDraft();
  aiDraft.peer = inboxState.selectedUserId;
  aiDraft.instruction = instruction;
  showAiDraftPanel(true);
  await generateAiDraft();
}

/** Confirm: the reviewed draft is delivered as a `generated: true` message. */
export async function sendAiDraft() {
  const peer = aiDraft.peer;
  const text = String(aiDraft.editing ? (aiEls.editBox?.value || '') : aiDraft.text).trim();
  if (!peer || !text || aiDraft.busy) return;

  const user = inboxState.users.find((u) => u.id === peer);
  aiDraft.busy = true;
  if (aiEls.send) aiEls.send.disabled = true;
  if (aiEls.regen) aiEls.regen.disabled = true;
  setAiDraftState('Sending…', true);

  try {
    const { message } = await inboxSend({
      to: peer,
      body: text,
      generated: true,
      toName: user ? user.name : '',
      toRole: user ? user.role : '',
    });
    mergeMessages(peer, [message]);
    applyThreadPreview(peer, text, message.ts);
    markThreadRead(peer);
    renderInboxMessages(peer);
    renderInboxList();
    closeAiDraft();
    toast('Message sent (drafted by AI)', 'info');
  } catch (err) {
    setAiDraftState('Could not send', false);
    toast(err?.message || 'Message failed to send', 'error');
  } finally {
    aiDraft.busy = false;
    if (aiEls.send) aiEls.send.disabled = !aiDraft.text;
    if (aiEls.regen) aiEls.regen.disabled = false;
  }
}

/* ---------- Inbox search + back + attach listeners ---------- */
export function filterInboxRows() {
  const q = els.inboxSearch.value.trim().toLowerCase();
  const rows = els.inboxList?.querySelectorAll('.inbox-row') || [];
  rows.forEach((row) => {
    const name = row.querySelector('.inbox-name')?.textContent?.toLowerCase() || '';
    row.style.display = name.includes(q) ? '' : 'none';
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startInbox() {
  // Inbox ↔ AI employees (Phase 04.1b): open task links, "Make this a task".
  els.inboxMessages?.addEventListener('click', async (e) => {
    const report = e.target.closest('[data-open-checkin]');
    if (report) {
      setView('executive');
      if (views.executiveView) views.executiveView.openReport(report.dataset.openCheckin, report.dataset.day);
      return;
    }
    const xlsx = e.target.closest('[data-xlsx-checkin]');
    if (xlsx) {
      if (views.executiveView) views.executiveView.downloadExcel(xlsx.dataset.xlsxCheckin, xlsx.dataset.day);
      return;
    }
    const link = e.target.closest('[data-open-task]');
    if (link) {
      openAnyTask(link.dataset.openTask);
      return;
    }
    const make = e.target.closest('[data-make-task]');
    if (!make) return;
    const msgEl = make.closest('.msg');
    const msg = msgEl && msgEl._message;
    const peer = inboxState.selectedUserId;
    if (!msg || !peer) return;
    make.disabled = true;
    make.textContent = 'Creating task…';
    try {
      await agentAsk({ text: msg.content, employeeId: peer, source: 'inbox' });
      make.textContent = 'Task created ✓';
      toast('Task created. Progress and the result will appear in this chat.', 'success');
      pollInboxMessages();
    } catch (err) {
      make.disabled = false;
      make.textContent = 'Make this a task';
      toast(err.message || 'Could not create the task', 'error');
    }
  });

  document.getElementById('btnNotify')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openNotifyPanel(!els.notifyPanel || els.notifyPanel.hidden);
  });
  els.notifyClear?.addEventListener('click', () => {
    const peers = inboxState.notifications.filter((n) => !n.read).map((n) => n.peerId);
    inboxState.notifications.forEach((n) => { n.read = true; });
    renderNotifyPanel();
    // "Mark all as read" is a real receipt, not just a local clear.
    for (const peer of new Set(peers)) {
      const t = inboxState.threads[peer];
      if (t) t.unread = 0;
      const u = inboxState.users.find((x) => x.id === peer);
      if (u) u.unread = 0;
      inboxRead(peer).catch(() => { /* best-effort receipt */ });
    }
    renderInboxList();
  });
  document.addEventListener('click', (e) => {
    if (!els.notifyPanel || els.notifyPanel.hidden) return;
    if (e.target && e.target.closest && e.target.closest('.notify-wrap')) return;
    openNotifyPanel(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeMessageMenus();
    openNotifyPanel(false);
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startInboxComposer() {
  els.inboxAttach?.addEventListener('click', () => {
    if (chatState.mode === 'channels') { toast('Photos can be sent in direct messages', 'info'); return; }
    els.inboxFile?.click();
  });

  els.inboxFile?.addEventListener('change', async () => {
    const files = Array.from(els.inboxFile.files || []);
    els.inboxFile.value = ''; // allow re-picking the same file later
    if (chatState.mode === 'channels') return; // channels do not carry attachments
    for (const file of files) {
      if (inboxState.pending.length >= MAX_PENDING_FILES) {
        toast(`You can attach up to ${MAX_PENDING_FILES} files per message`, 'error');
        break;
      }
      if (!String(file.type).startsWith('image/')) {
        toast('Photos only — use the microphone button for voice notes', 'error');
        continue;
      }
      if (file.size > PHOTO_CAP_BYTES) {
        toast('That photo is over 2 MB', 'error');
        continue;
      }
      try {
        const data = await readFileDataUrl(file);
        inboxState.pending.push({ kind: 'image', mime: file.type, data, name: file.name || 'Photo', dur: 0 });
      } catch {
        toast('Could not read that photo', 'error');
      }
    }
    renderPendingAttachments();
  });

  els.inboxMic?.addEventListener('click', () => { toggleVoiceRecording(); });

  aiEls.btn?.addEventListener('click', startAiDraft);
  aiEls.regen?.addEventListener('click', () => { if (!aiDraft.busy && aiDraft.instruction) generateAiDraft(); });
  aiEls.cancel?.addEventListener('click', closeAiDraft);
  aiEls.close?.addEventListener('click', closeAiDraft);
  aiEls.send?.addEventListener('click', sendAiDraft);
  aiEls.edit?.addEventListener('click', () => {
    if (!aiDraft.editing && !aiDraft.text) return;
    if (aiDraft.editing) {
      setAiDraftText((aiEls.editBox?.value || aiDraft.text).trim());
      setAiDraftEditing(false);
      setAiDraftState(aiDraft.text ? 'Review before sending' : 'Draft is empty', false);
    } else {
      setAiDraftEditing(true);
      setAiDraftState('Editing', false);
    }
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startInboxSend() {
  /* ---------- Inbox composer event listeners ---------- */
  els.inboxSend?.addEventListener('click', sendInboxMessage);
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startInboxKeys() {
  els.inboxAi?.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!authState.user) {
      toast('Sign in to use AI drafting', 'info');
      return;
    }
    if (!els.inboxInput?.value?.trim()) {
      if (els.inboxMessages) {
        const lastMsg = els.inboxMessages.lastElementChild;
        const lastContent = lastMsg?.querySelector('.msg-content')?.textContent;
        if (lastContent) els.inboxInput.value = `Respond to: ${lastContent.slice(0, 100)}...`;
      }
    }
    await draftInboxWithAi();
  });
  els.inboxInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendInboxMessage();
    }
    autoGrowTextarea();
  });
  els.inboxInput?.addEventListener('input', () => {
    autoGrowTextarea();
    updateSendEnabled();
    // Live "is typing…" heartbeat (throttled inside) while composing in a channel.
    if (chatState.mode === 'channels' && chatState.selectedChannelId) sendTyping(true);
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startInboxSearch() {
  els.inboxSearch?.addEventListener('input', filterInboxRows);
  els.inboxBack?.addEventListener('click', () => {
    if (chatState.mode === 'channels') {
      closeChannelDetail();
      chatUnsubscribe();
      renderInboxList();
      return;
    }
    inboxState.selectedUserId = null;
    closeAiDraft();
    if (els.inboxDetail) els.inboxDetail.hidden = true;
    if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = '';
    renderInboxList();
  });
}
