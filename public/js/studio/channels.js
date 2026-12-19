/**
 * Channels: group messages, typing dots, read ticks, the member picker and creating a channel.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { chatAddMember, chatChannel, chatChannels, chatCreateChannel, chatDepartments, chatFind, chatJoinDepartment, chatLeaveChannel, chatMessages, chatPeople, chatRead, chatRemoveMember, chatSend } from '../api.js';
import { renderMarkdown } from '../markdown.js';
import { uid } from '../store.js';
import { authState } from './auth.js';
import { chatState, els, inboxState, setInboxFocus, state, timeAgo, toast, views } from './core.js';
import { autoGrowTextarea } from './zara.js';
import { closeAiDraft, filterInboxRows, renderInboxList, renderPendingAttachments, stopVoiceRecording, voiceRecorder } from './inbox.js';
import { esc } from './sales-dashboard.js';

/* ==========================================================================
   CHANNELS — Slack-style group messaging (Direct / Channels tab switch)
   ========================================================================== */

export function setInboxMode(mode) {
  const next = mode === 'channels' || mode === 'customers' ? mode : 'direct';
  if (chatState.mode === next) return;
  const prev = chatState.mode;
  chatState.mode = next;

  // Attachments belong to direct messages — never carry a half-composed photo
  // or an armed recorder across the tab switch.
  if (next !== 'direct') {
    if (voiceRecorder) stopVoiceRecording();
    if (inboxState.pending.length) { inboxState.pending = []; renderPendingAttachments(); }
  }

  for (const [id, m] of [['inboxTabDirect', 'direct'], ['inboxTabChannels', 'channels'], ['inboxTabCustomers', 'customers']]) {
    const tab = document.getElementById(id);
    if (!tab) continue;
    tab.classList.toggle('active', next === m);
    tab.setAttribute('aria-selected', String(next === m));
  }

  // Leaving channels mode tears down the socket subscription + timers.
  if (prev === 'channels') {
    chatUnsubscribe();
    stopChannelPolling();
    closeChannelDetail();
  }
  if (next === 'channels') {
    refreshChannels();
    startChannelPolling();
    connectChatSocket();
  }
  applyInboxModeDom();
  if (next !== 'customers') renderInboxList();
}

/** Show/hide the pieces that only belong to one mode. */
export function applyInboxModeDom() {
  const isChannels = chatState.mode === 'channels';
  // Customers tab: its own panes + search replace the direct/channel ones.
  const isCustomers = chatState.mode === 'customers';
  const body = document.querySelector('#view-inbox .inbox-body');
  const search = document.querySelector('#view-inbox .inbox-search-wrap');
  if (body) body.hidden = isCustomers;
  if (search) search.hidden = isCustomers;
  if (typeof views.customersView !== 'undefined' && views.customersView) {
    if (isCustomers && state.activeView === 'inbox') views.customersView.show();
    else views.customersView.hide();
  }
  setInboxFocus(isCustomers && state.activeView === 'inbox');
  const newBtn = document.getElementById('inboxNewChannel');
  const depts = document.getElementById('inboxDepts');
  const form = document.getElementById('inboxNewChannelForm');
  if (newBtn) newBtn.hidden = !isChannels;
  if (depts) depts.hidden = !isChannels;
  if (form) form.hidden = true; // always start closed on a switch
  const empty = document.getElementById('inboxEmpty');
  if (empty && isChannels) empty.style.display = 'none';
}

/** Load my channels + departments, then re-render the list pane. */
export async function refreshChannels() {
  if (!authState.user || chatState.loading) return;
  chatState.loading = true;
  try {
    const [chRes, depRes] = await Promise.allSettled([chatChannels(), chatDepartments()]);
    if (chRes.status === 'fulfilled' && Array.isArray(chRes.value.channels)) {
      chatState.channels = chRes.value.channels;
    }
    if (depRes.status === 'fulfilled' && Array.isArray(depRes.value.departments)) {
      chatState.departments = depRes.value.departments;
    }
    if (chatState.mode === 'channels') {
      renderChannelList();
      renderDepartments();
    }
    renderChannelBadge();
  } finally {
    chatState.loading = false;
  }
}

/** Unread total across channels → tab badge. */
export function renderChannelBadge() {
  const badge = document.getElementById('inboxChannelsBadge');
  if (!badge) return;
  const total = chatState.channels.reduce((n, c) => n + (Number(c.unread) || 0), 0);
  badge.hidden = total <= 0;
  badge.textContent = String(total > 99 ? '99+' : total);
}

/** Row builder shared by channel rows (mirrors .inbox-row from direct). */
export function buildRow({ id, avatarText, avatarClass, name, tag, preview, ts, unread, active }) {
  const li = document.createElement('li');
  li.className = 'inbox-row';
  li.dataset.channelId = id;
  li.tabIndex = 0;
  if (active) li.classList.add('active');

  const who = document.createElement('span');
  who.className = `inbox-who ${avatarClass || ''}`;
  who.textContent = avatarText;

  const copy = document.createElement('span');
  copy.className = 'inbox-copy';

  const nameRow = document.createElement('span');
  nameRow.className = 'inbox-name-row';
  if (tag) {
    const tagEl = document.createElement('span');
    tagEl.className = 'inbox-chan-tag';
    tagEl.textContent = tag;
    nameRow.appendChild(tagEl);
  }
  const nameEl = document.createElement('strong');
  nameEl.className = 'inbox-name';
  nameEl.textContent = name;
  nameRow.appendChild(nameEl);

  const prev = document.createElement('small');
  prev.className = 'inbox-preview';
  prev.textContent = preview || 'No messages yet';

  copy.append(nameRow, prev);

  const side = document.createElement('span');
  side.className = 'inbox-side';
  const time = document.createElement('span');
  time.className = 'inbox-meta';
  time.textContent = ts ? timeAgo(ts) : '';
  side.appendChild(time);
  if (Number(unread) > 0) {
    const badge = document.createElement('span');
    badge.className = 'inbox-unread';
    badge.textContent = String(unread);
    badge.setAttribute('aria-label', `${unread} unread`);
    side.appendChild(badge);
  }

  li.append(who, copy, side);
  return li;
}

export function renderChannelList() {
  if (!els.inboxList) return;
  if (chatState.mode !== 'channels') return;
  els.inboxList.innerHTML = '';

  const empty = document.getElementById('inboxEmpty');
  if (!chatState.channels.length) {
    if (empty) {
      empty.style.display = '';
      empty.querySelector('p').textContent = 'No channels yet';
      const sub = empty.querySelector('.inbox-empty-sub');
      if (sub) sub.textContent = 'Create a channel or join a department above.';
    }
    return;
  }
  if (empty) empty.style.display = 'none';

  for (const ch of chatState.channels) {
    const li = buildRow({
      id: ch.id,
      avatarText: '#',
      avatarClass: 'channel',
      name: ch.name,
      tag: ch.type === 'department' ? 'dept' : 'group',
      preview: ch.lastBody || '',
      ts: ch.lastTs || ch.createdAt,
      unread: ch.unread,
      active: chatState.selectedChannelId === ch.id,
    });
    li.addEventListener('click', () => selectChannel(ch.id));
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectChannel(ch.id); }
    });
    els.inboxList.appendChild(li);
  }
  filterInboxRows(); // a new message must not undo the search
}

export function renderDepartments() {
  const wrap = document.getElementById('inboxDepts');
  const list = document.getElementById('inboxDeptsList');
  if (!wrap || !list) return;
  if (chatState.mode !== 'channels') { wrap.hidden = true; return; }
  wrap.hidden = false;
  list.innerHTML = '';

  wrap.hidden = !chatState.departments.length;

  for (const dep of chatState.departments) {
    const row = document.createElement('div');
    row.className = 'inbox-dept-row';

    const ico = document.createElement('span');
    ico.className = 'material-symbols-outlined';
    ico.setAttribute('aria-hidden', 'true');
    ico.textContent = 'corporate_fare';

    const name = document.createElement('span');
    name.className = 'inbox-dept-name';
    name.textContent = dep.name;

    const count = document.createElement('span');
    count.className = 'inbox-dept-count';
    count.textContent = `${dep.memberCount || 0} member${dep.memberCount === 1 ? '' : 's'}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `inbox-dept-join${dep.joined ? ' joined' : ''}`;
    btn.textContent = dep.joined ? 'Joined' : 'Join';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (dep.joined) return;
      try {
        await chatJoinDepartment(dep.id);
        toast(`Joined ${dep.name}`, 'success');
        await refreshChannels();
        // Department join creates/enters its channel — open it right away.
        const chan = chatState.channels.find((c) => c.type === 'department' && c.departmentId === dep.id);
        if (chan) selectChannel(chan.id);
      } catch (err) {
        toast(err?.message || 'Could not join department', 'error');
      }
    });

    row.append(ico, name, count, btn);
    list.appendChild(row);
  }
}

/* ---------- Open a channel: header + history + live subscription ---------- */

export async function selectChannel(id) {
  if (chatState.selectedChannelId === id) return;
  closeAiDraft();
  closeMembersPanel(); // panel belongs to the previous channel
  chatState.selectedChannelId = id;
  chatUnsubscribe(); // socket follows the open channel
  renderTypingLine(); // re-evaluated against the new channel's bucket
  renderChannelList();
  showChannelDetail(id);
  await loadChannelHistory(id);
  chatSubscribe(id);
}

export function closeChannelDetail() {
  chatState.selectedChannelId = null;
  chatState.channelDetail = null;
  closeMembersPanel();
  const membersBtn = document.getElementById('inboxMembersBtn');
  if (membersBtn) membersBtn.hidden = true;
  const typing = document.getElementById('chatTyping');
  if (typing) typing.hidden = true;
  if (els.inboxDetail) els.inboxDetail.hidden = true;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = '';
}

/** Header for a channel: # avatar, name, member roster instead of status. */
export async function showChannelDetail(id) {
  if (!els.inboxDetail) return;
  const ch = chatState.channels.find((c) => c.id === id);
  if (!ch) return;

  els.inboxDetail.hidden = false;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = 'none';

  if (els.inboxDetailAvatar) {
    els.inboxDetailAvatar.textContent = '#';
    els.inboxDetailAvatar.className = 'inbox-detail-avatar';
  }
  if (els.inboxDetailName) els.inboxDetailName.textContent = ch.name;
  if (els.inboxDetailRole) {
    els.inboxDetailRole.textContent = ch.type === 'department' ? 'Department channel' : 'Group channel';
  }

  const leaveBtn = document.getElementById('inboxLeaveChannel');
  if (leaveBtn) leaveBtn.hidden = false;
  const membersBtn = document.getElementById('inboxMembersBtn');
  if (membersBtn) membersBtn.hidden = false;
  const statusText = els.inboxDetailStatusText;
  const statusDot = els.inboxDetailStatusDot;
  if (statusDot) statusDot.parentElement.hidden = false;
  if (statusText) statusText.textContent = 'Connecting…';
  if (statusDot) statusDot.className = 'status-dot offline';

  // Full detail (member roster) — failures leave the header as-is.
  try {
    const data = await chatChannel(id);
    if (chatState.selectedChannelId !== id) return;
    chatState.channelDetail = data.channel;
    seedReadFromDetail(data.channel); // ✓ ticks know who already read
    updateChannelSubtitle();
    if (chatState.membersOpen) renderMembersPanel();
    if (statusText) statusText.textContent = chatState.wsReady ? 'Live' : 'Polling';
    if (statusDot) statusDot.className = `status-dot ${chatState.wsReady ? 'online' : 'offline'}`;
  } catch { /* header stays on the cached row data */ }
}

/** Full history for one channel, then mark it read. */
export async function loadChannelHistory(id) {
  if (!authState.user || !id) return;
  try {
    const data = await chatMessages(id, { limit: 100 });
    if (chatState.selectedChannelId !== id) return;
    mergeChannelMessages(id, data.messages);
    renderChannelMessages(id);
    markChannelRead(id);
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'unauthenticated')) return;
    toast('Could not load this channel', 'error');
  }
}

/** Merge server messages into the local cache (dedupe by id), oldest first. */
export function mergeChannelMessages(channelId, incoming) {
  const list = chatState.messages[channelId] || (chatState.messages[channelId] = []);
  const seen = new Set(list.map((m) => m.id));
  let added = 0;
  for (const m of incoming || []) {
    if (!m || m.id === undefined || seen.has(m.id)) continue;
    seen.add(m.id);
    list.push(m);
    added += 1;
  }
  list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return added;
}

/** Bubbles for a channel — sender names shown above each author's run. */
export function renderChannelMessages(id) {
  if (!els.inboxMessages) return;
  if (chatState.selectedChannelId !== id) return;
  els.inboxMessages.classList.remove('dm-thread');
  const messages = chatState.messages[id] || [];
  els.inboxMessages.innerHTML = '';

  if (!messages.length) {
    const empty = document.createElement('div');
    empty.className = 'inbox-thread-empty';
    empty.textContent = 'No messages yet. Say hello.';
    els.inboxMessages.appendChild(empty);
    return;
  }

  let lastFrom = null;
  let lastDate = null;
  const meUid = authState.user && authState.user.id;

  for (const msg of messages) {
    const d = new Date(msg.ts || 0);
    const dateStr = d.toLocaleDateString();
    if (dateStr !== lastDate) {
      const div = document.createElement('div');
      div.className = 'msg-date';
      div.textContent = dateStr;
      els.inboxMessages.appendChild(div);
      lastDate = dateStr;
      lastFrom = null; // new day → always re-announce the sender
    }

    const mine = msg.from === meUid;
    const grouped = lastFrom === msg.from;
    const seen = mine && isMessageSeen(id, msg);
    const el = document.createElement('div');
    el.className = `msg ${mine ? 'user' : 'agent'}${grouped ? ' msg-grouped' : ''}${seen ? ' seen' : ''}`;

    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    // My messages carry ✓ (sent) / ✓✓ Seen once any other member read up to them.
    const ticks = mine
      ? `<span class="msg-ticks" title="${seen ? 'Seen' : 'Sent'}">${seen ? '✓✓' : '✓'}</span>${seen ? '<span class="msg-seen">Seen</span>' : ''}`
      : '';
    el.innerHTML = `
      ${mine || grouped ? '' : `<div class="msg-sender">${esc(msg.fromName || 'Member')}</div>`}
      <div class="msg-body"><div class="msg-content">${renderMarkdown(msg.body || '')}</div></div>
      <span class="msg-meta"><span class="msg-time">${timeStr}</span>${ticks}</span>
    `;
    els.inboxMessages.appendChild(el);
    lastFrom = msg.from;
  }
  els.inboxMessages.scrollTop = els.inboxMessages.scrollHeight;
}

/** Opening a channel (or seeing a message arrive while open) clears it. */
export function markChannelRead(id) {
  const ch = chatState.channels.find((c) => c.id === id);
  const hadUnread = ch && Number(ch.unread) > 0;
  if (ch) {
    ch.unread = 0;
    ch.lastReadTs = Date.now();
  }
  if (hadUnread) renderChannelBadge();
  if (!authState.user) return;
  // Prefer the WS frame — server persists AND broadcasts the watermark so
  // everyone's ✓ ticks update live. REST covers the not-subscribed gap.
  if (chatState.wsReady && chatState.subscribedId === id && chatState.ws) {
    try {
      chatState.ws.send(JSON.stringify({ type: 'read', channel: id, ts: Date.now() }));
    } catch { chatRead(id).catch(() => { /* best-effort */ }); }
  } else {
    chatRead(id).catch(() => { /* best-effort */ });
  }
}

/** Append one live message (WS push or REST echo) and refresh the row. */
export function receiveChannelMessage(message) {
  if (!message || message.channel === undefined) return;
  const id = Number(message.channel);
  const added = mergeChannelMessages(id, [message]);
  const ch = chatState.channels.find((c) => c.id === id);

  if (chatState.selectedChannelId === id) {
    if (added) renderChannelMessages(id);
    markChannelRead(id);
    if (ch) { ch.lastBody = message.body; ch.lastTs = message.ts; }
  } else if (added && ch) {
    // Not looking at it → bump the badge + preview.
    ch.unread = (Number(ch.unread) || 0) + 1;
    ch.lastBody = message.body;
    ch.lastTs = message.ts;
    if (chatState.mode === 'channels') renderChannelList();
    renderChannelBadge();
  }
}

/* ---------- Send ---------- */

export async function sendChannelMessage() {
  if (!els.inboxInput) return;
  const text = els.inboxInput.value.trim();
  const id = chatState.selectedChannelId;
  if (!text || !id || chatState.busy) return;
  if (!authState.user) { toast('Sign in to send messages', 'error'); return; }

  // Channel messages are text-only (attachments are Zara chat only).
  // Clear any lingering attachments to avoid vision errors on Render.
  if (state.attachments && state.attachments.length > 0) {
    state.attachments = [];
  }

  els.inboxInput.value = '';
  els.inboxInput.style.height = 'auto';
  if (els.inboxSend) els.inboxSend.disabled = true;
  chatState.busy = true;
  try {
    const { message } = await chatSend(id, text);
    sendTyping(false); // I stopped composing — clear my "typing" flag
    receiveChannelMessage(message);
    const ch = chatState.channels.find((c) => c.id === id);
    if (ch) { ch.lastBody = message.body; ch.lastTs = message.ts; }
    renderChannelList();
  } catch (err) {
    if (els.inboxInput) { els.inboxInput.value = text; els.inboxInput.style.height = 'auto'; }
    if (err && (err.status === 401 || err.code === 'unauthenticated')) {
      toast('Your session ended — sign in again', 'error');
    } else if (err && /image/i.test(err.message || '')) {
      toast('Images need a vision model — use Zara chat (which supports image analysis)', 'info');
    } else {
      toast(err?.message || 'Message failed to send', 'error');
    }
  } finally {
    chatState.busy = false;
    if (els.inboxSend) els.inboxSend.disabled = !els.inboxInput.value.trim();
    autoGrowTextarea();
  }
}

/* ---------- Live: WebSocket with polling fallback ---------- */

export function chatWsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws/chat`;
}

export function connectChatSocket() {
  if (!authState.user) return;
  if (chatState.ws && (chatState.ws.readyState === WebSocket.OPEN || chatState.ws.readyState === WebSocket.CONNECTING)) return;

  let ws;
  try { ws = new WebSocket(chatWsUrl()); } catch { scheduleReconnect(); return; }
  chatState.ws = ws;
  chatState.wsReady = false;

  ws.addEventListener('open', () => {
    chatState.wsReady = true;
    chatState.reconnectTries = 0;
    // Re-enter the channel we were watching (if any) and refresh the list.
    if (chatState.mode === 'channels' && chatState.selectedChannelId) chatSubscribe(chatState.selectedChannelId);
    refreshChannels();
    updateChannelLiveStatus();
  });

  ws.addEventListener('message', (ev) => {
    let frame;
    try { frame = JSON.parse(ev.data); } catch { return; }
    if (frame.type === 'message' && frame.message) receiveChannelMessage(frame.message);
    else if (frame.type === 'typing') receiveTypingFrame(frame);
    else if (frame.type === 'read') receiveReadFrame(frame);
    else if (frame.type === 'members') receiveMembersFrame(frame);
    else if (frame.type === 'error' && frame.code === 'permission' && frame.channel) {
      // Membership revoked while subscribed — drop out of the channel.
      if (chatState.selectedChannelId === Number(frame.channel)) {
        toast(frame.error || 'You left this channel', 'info');
        closeChannelDetail();
        renderChannelList();
      }
    }
  });

  const onDown = () => {
    chatState.wsReady = false;
    chatState.ws = null;
    chatState.subscribedId = null;
    updateChannelLiveStatus();
    scheduleReconnect();
  };
  ws.addEventListener('close', onDown);
  ws.addEventListener('error', () => { try { ws.close(); } catch { /* already down */ } });
}

export function scheduleReconnect() {
  if (!authState.user || chatState.reconnectTimer) return;
  chatState.reconnectTries += 1;
  const delay = Math.min(30000, 1500 * (2 ** Math.min(chatState.reconnectTries, 4)));
  chatState.reconnectTimer = setTimeout(() => {
    chatState.reconnectTimer = null;
    if (chatState.mode === 'channels') connectChatSocket();
  }, delay);
}

export function chatSubscribe(id) {
  chatState.subscribedId = id;
  if (chatState.ws && chatState.ws.readyState === WebSocket.OPEN) {
    chatState.ws.send(JSON.stringify({ type: 'subscribe', channel: id }));
  }
  // Sweep expired "is typing" entries so the line clears itself.
  if (!chatState.typingTimer) {
    chatState.typingTimer = setInterval(() => {
      if (chatState.selectedChannelId) renderTypingLine();
    }, 1500);
  }
  // No socket → the polling fallback covers us.
  startChannelPolling();
}

export function chatUnsubscribe() {
  if (chatState.ws && chatState.ws.readyState === WebSocket.OPEN && chatState.subscribedId) {
    try { chatState.ws.send(JSON.stringify({ type: 'unsubscribe', channel: chatState.subscribedId })); } catch { /* closing */ }
  }
  chatState.subscribedId = null;
  if (chatState.typingTimer) { clearInterval(chatState.typingTimer); chatState.typingTimer = null; }
  const typing = document.getElementById('chatTyping');
  if (typing) typing.hidden = true;
}

export function updateChannelLiveStatus() {
  if (chatState.mode !== 'channels' || !chatState.selectedChannelId) return;
  const statusText = els.inboxDetailStatusText;
  const statusDot = els.inboxDetailStatusDot;
  if (statusText) statusText.textContent = chatState.wsReady ? 'Live' : 'Polling';
  if (statusDot) statusDot.className = `status-dot ${chatState.wsReady ? 'online' : 'offline'}`;
}

/* Polling fallback: keeps previews fresh without WS, and receives messages
   for the open channel when the socket is down. */
export function startChannelPolling() {
  if (!authState.user) return;
  if (!chatState.listTimer) chatState.listTimer = setInterval(pollChannelList, 6000);
  if (!chatState.msgTimer) chatState.msgTimer = setInterval(pollChannelMessages, 3000);
}

export function stopChannelPolling() {
  if (chatState.listTimer) { clearInterval(chatState.listTimer); chatState.listTimer = null; }
  if (chatState.msgTimer) { clearInterval(chatState.msgTimer); chatState.msgTimer = null; }
}

export function pollChannelList() {
  if (!authState.user || chatState.mode !== 'channels' || chatState.loading) return;
  refreshChannels();
}

export function pollChannelMessages() {
  // WS already delivers these — only poll when it is down.
  if (chatState.wsReady) return;
  if (!authState.user || chatState.mode !== 'channels') return;
  const id = chatState.selectedChannelId;
  if (!id || chatState.busy) return;
  const list = chatState.messages[id] || [];
  const since = list.length ? list[list.length - 1].ts : 0;
  chatMessages(id, { since })
    .then((data) => {
      if (chatState.selectedChannelId !== id) return;
      if (mergeChannelMessages(id, data.messages)) {
        renderChannelMessages(id);
        markChannelRead(id);
      }
    })
    .catch(() => { /* transient — next tick retries */ });
}

/** Tear everything down on sign-out / view leave. */
export function teardownChannels() {
  chatUnsubscribe();
  stopChannelPolling();
  if (chatState.reconnectTimer) { clearTimeout(chatState.reconnectTimer); chatState.reconnectTimer = null; }
  if (chatState.ws) { try { chatState.ws.close(); } catch { /* already closed */ } chatState.ws = null; }
  closeMembersPanel();
  chatState.wsReady = false;
  chatState.selectedChannelId = null;
  chatState.messages = {};
  chatState.channels = [];
  chatState.departments = [];
  chatState.channelDetail = null;
  chatState.typing = {};
  chatState.readBy = {};
  chatState.people = null;
  chatState.mode = 'direct';
}

/* ==========================================================================
   PHASE 3 — member picker + AI find + typing + read receipts
   ========================================================================== */

/* ---------- Typing indicators ---------- */

/** Throttled heartbeat so others see "X is typing…" while I compose. */
export function sendTyping(active) {
  if (!chatState.wsReady || !chatState.subscribedId || !authState.user) return;
  const now = Date.now();
  if (active) {
    if (now - chatState.lastTypingSent < 1500) return; // at most every 1.5s
    chatState.lastTypingSent = now;
  }
  try {
    chatState.ws.send(JSON.stringify({ type: 'typing', channel: chatState.subscribedId, active }));
  } catch { /* socket died mid-send — next keystroke retries */ }
}

export function receiveTypingFrame(frame) {
  const id = Number(frame.channel);
  if (!id) return;
  const bucket = chatState.typing[id] || (chatState.typing[id] = {});
  if (frame.active === false) delete bucket[frame.uid];
  else bucket[frame.uid] = { name: frame.name || 'Someone', ts: Date.now() };
  if (chatState.selectedChannelId === id) renderTypingLine();
}

/** Show the typing line for the open channel; sweeps entries older than 4.5s. */
export function renderTypingLine() {
  const el = document.getElementById('chatTyping');
  if (!el) return;
  const id = chatState.selectedChannelId;
  const bucket = (id && chatState.typing[id]) || {};
  const now = Date.now();
  const names = [];
  for (const uid of Object.keys(bucket)) {
    if (now - bucket[uid].ts > 4500) { delete bucket[uid]; continue; }
    names.push(bucket[uid].name);
  }
  if (!names.length) { el.hidden = true; return; }
  const label = names.length === 1
    ? `${names[0]} is typing`
    : names.length === 2
      ? `${names[0]} and ${names[1]} are typing`
      : `${names.length} people are typing`;
  el.innerHTML = `<span class="chat-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(label)}</span>`;
  el.hidden = false;
}

/* ---------- Read receipts (✓ ticks on my messages) ---------- */

/** Adopt the watermarks already stored on the roster when a channel opens. */
export function seedReadFromDetail(channel) {
  if (!channel) return;
  const map = chatState.readBy[channel.id] || (chatState.readBy[channel.id] = {});
  for (const m of channel.members || []) {
    if (m.lastReadTs) map[m.uid] = Math.max(Number(map[m.uid]) || 0, Number(m.lastReadTs) || 0);
  }
}

export function receiveReadFrame(frame) {
  const id = Number(frame.channel);
  if (!id || !frame.uid) return;
  const map = chatState.readBy[id] || (chatState.readBy[id] = {});
  const ts = Number(frame.ts) || Date.now();
  if ((Number(map[frame.uid]) || 0) >= ts) return;
  map[frame.uid] = ts;
  if (chatState.selectedChannelId === id) renderChannelMessages(id);
}

/** Has ANY other member read this message yet? */
export function isMessageSeen(channelId, msg) {
  const map = chatState.readBy[channelId];
  if (!map) return false;
  const meUid = authState.user && authState.user.id;
  for (const uid of Object.keys(map)) {
    if (uid === meUid) continue;
    if (Number(map[uid]) >= Number(msg.ts)) return true;
  }
  return false;
}

/* ---------- Member picker + AI find ---------- */

export async function ensureChatPeople() {
  if (chatState.people && chatState.people.length) return chatState.people;
  try {
    const data = await chatPeople();
    chatState.people = Array.isArray(data.people) ? data.people : [];
  } catch { chatState.people = chatState.people || []; }
  return chatState.people;
}

export function updateChannelSubtitle() {
  const det = chatState.channelDetail;
  if (!det || !els.inboxDetailRole) return;
  const n = (det.members || []).length;
  const names = (det.members || []).slice(0, 3).map((m) => m.name).join(', ');
  els.inboxDetailRole.textContent = `${n} member${n === 1 ? '' : 's'}${names ? ` · ${names}` : ''}`;
}

export function openMembersPanel() {
  const panel = document.getElementById('chatMembers');
  if (!panel || !chatState.selectedChannelId) return;
  chatState.membersOpen = true;
  panel.hidden = false;
  const input = document.getElementById('chatMemberSearch');
  if (input) input.value = '';
  hideFindAnswer();
  renderMembersPanel();
  renderMemberResults();
  input?.focus();
}

export function closeMembersPanel() {
  chatState.membersOpen = false;
  const panel = document.getElementById('chatMembers');
  if (panel) panel.hidden = true;
}

export function showFindAnswer(text) {
  const el = document.getElementById('chatFindAnswer');
  if (!el) return;
  el.innerHTML = text;
  el.hidden = false;
}
export function hideFindAnswer() {
  const el = document.getElementById('chatFindAnswer');
  if (el) { el.hidden = true; el.innerHTML = ''; }
}

/** Roster inside the panel: name, role badge, remove/leave. */
export function renderMembersPanel() {
  const list = document.getElementById('chatMembersList');
  const count = document.getElementById('chatMembersCount');
  const det = chatState.channelDetail;
  if (!list || !det) return;
  const members = det.members || [];
  if (count) count.textContent = String(members.length);
  list.innerHTML = '';

  const meUid = authState.user && authState.user.id;
  const iAmOwner = det.myRole === 'owner';

  for (const m of members) {
    const isSelf = m.uid === meUid;
    const row = document.createElement('div');
    row.className = 'chat-person-row';

    const ava = document.createElement('span');
    ava.className = 'chat-person-ava';
    ava.textContent = String(m.name || '?').trim().charAt(0).toUpperCase() || '?';

    const copy = document.createElement('span');
    copy.className = 'chat-person-copy';
    const name = document.createElement('span');
    name.className = `chat-person-name${m.uid === meUid ? ' chat-member-you' : ''}`;
    name.textContent = m.uid === meUid ? `${m.name} (you)` : m.name;
    const role = document.createElement('span');
    role.className = 'chat-person-role';
    role.textContent = m.role === 'owner' ? (isSelf ? 'You' : 'Owner') : 'Member';
    copy.append(name, role);

    row.append(ava, copy);

    if (m.role === 'owner') {
      const badge = document.createElement('span');
      badge.className = 'chat-member-owner';
      badge.textContent = 'Owner';
      row.appendChild(badge);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chat-member-remove';
    btn.textContent = isSelf ? 'Leave' : 'Remove';
    // Only owners may remove others; anyone may remove themselves.
    if (!isSelf && !iAmOwner) {
      btn.disabled = true;
      btn.title = 'Only channel owners can remove people';
    }
    btn.addEventListener('click', () => removeMemberFromChannel(m));
    row.appendChild(btn);

    list.appendChild(row);
  }
}

export async function removeMemberFromChannel(m) {
  const id = chatState.selectedChannelId;
  if (!id) return;
  const meUid = authState.user && authState.user.id;
  const isSelf = m.uid === meUid;
  try {
    const data = await chatRemoveMember(id, m.uid);
    if (data && data.left) {
      // I left (possibly deleting the channel) — close everything.
      closeMembersPanel();
      closeChannelDetail();
      toast(data.deleted ? 'Channel deleted' : 'Left channel', 'info');
      await refreshChannels();
      renderInboxList();
      return;
    }
    if (data && data.channel) {
      chatState.channelDetail = data.channel;
      seedReadFromDetail(data.channel);
      updateChannelSubtitle();
      renderMembersPanel();
      renderMemberResults();
      if (isSelf) toast('Left the channel', 'info');
      else toast(`Removed ${m.name}`, 'success');
    }
  } catch (err) {
    toast(err?.message || 'Could not update members', 'error');
  }
}

/**
 * People-to-invite rows. Without a find payload this filters the directory
 * by the search box; with one it renders the AI/keyword results instead.
 */
export async function renderMemberResults(query = '', findData = null) {
  const box = document.getElementById('chatMembersResults');
  if (!box) return;
  const det = chatState.channelDetail;
  if (!det) return;
  const memberIds = new Set((det.members || []).map((m) => m.uid));
  const q = String(query || '').trim().toLowerCase();

  let people;
  if (findData) {
    people = Array.isArray(findData.people) ? findData.people : [];
  } else {
    const all = await ensureChatPeople();
    people = all
      .filter((p) => !memberIds.has(p.uid))
      .filter((p) => !q || `${p.name} ${p.role}`.toLowerCase().includes(q))
      .slice(0, 8);
  }

  box.innerHTML = '';
  if (!people.length) {
    const none = document.createElement('div');
    none.className = 'chat-find-empty';
    none.textContent = findData
      ? 'No matching people found.'
      : q
        ? 'No one matches that search.'
        : 'Everyone in the workspace is already here — or type a name above.';
    box.appendChild(none);
    return;
  }

  for (const p of people) {
    const row = document.createElement('div');
    row.className = 'chat-person-row';

    const ava = document.createElement('span');
    ava.className = 'chat-person-ava';
    ava.textContent = String(p.name || '?').trim().charAt(0).toUpperCase() || '?';

    const copy = document.createElement('span');
    copy.className = 'chat-person-copy';
    const name = document.createElement('span');
    name.className = 'chat-person-name';
    name.textContent = p.name || 'Member';
    const role = document.createElement('span');
    role.className = 'chat-person-role';
    role.textContent = p.role || 'Member';
    copy.append(name, role);

    const btn = document.createElement('button');
    btn.type = 'button';
    const inChannel = memberIds.has(p.uid);
    btn.className = `chat-person-add${inChannel ? ' in' : ''}`;
    btn.textContent = inChannel ? 'In' : 'Add';
    if (inChannel) btn.disabled = true;
    btn.addEventListener('click', () => addMemberToChannel(p, btn));

    row.append(ava, copy, btn);
    box.appendChild(row);
  }
}

export async function addMemberToChannel(p, btn) {
  const id = chatState.selectedChannelId;
  if (!id || !p || !p.uid) return;
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const data = await chatAddMember(id, p.uid);
    if (data && data.channel) {
      chatState.channelDetail = data.channel;
      seedReadFromDetail(data.channel);
      updateChannelSubtitle();
      renderMembersPanel();
      renderMemberResults(document.getElementById('chatMemberSearch')?.value || '');
      toast(`Added ${p.name}`, 'success');
    }
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = 'Add'; }
    toast(err?.message || 'Could not add member', 'error');
  }
}

/** AI-assisted pick: server keyword-scores, LLM re-ranks from a whitelist. */
export async function runAiFind() {
  const input = document.getElementById('chatMemberSearch');
  const btn = document.getElementById('chatMemberAiFind');
  const q = (input && input.value.trim()) || '';
  if (!q) { toast('Type a query — e.g. "who handles billing?"', 'info'); input?.focus(); return; }
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  showFindAnswer('Searching the workspace…');
  try {
    const data = await chatFind(q);
    if (data.answer) {
      showFindAnswer(`${data.ai ? '✨' : '🔎'} ${esc(data.answer)}${data.ai ? '' : ' <b>(keyword match — AI offline)</b>'}`);
    } else {
      showFindAnswer('🔎 Keyword matches below.');
    }
    await renderMemberResults(q, data);
  } catch (err) {
    hideFindAnswer();
    toast(err?.message || 'Search failed', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '✨ AI'; }
  }
}

/** Someone joined/left while I'm looking at the channel → refresh roster. */
export async function receiveMembersFrame(frame) {
  const id = Number(frame.channel);
  if (!id) return;
  const meUid = authState.user && authState.user.id;
  if (frame.action === 'remove' && frame.uid === meUid) {
    closeMembersPanel();
    closeChannelDetail();
    toast('You were removed from this channel', 'info');
    await refreshChannels();
    renderInboxList();
    return;
  }
  if (chatState.selectedChannelId !== id) return;
  try {
    const data = await chatChannel(id);
    if (chatState.selectedChannelId !== id) return;
    chatState.channelDetail = data.channel;
    seedReadFromDetail(data.channel);
    updateChannelSubtitle();
    if (chatState.membersOpen) {
      renderMembersPanel();
      renderMemberResults(document.getElementById('chatMemberSearch')?.value || '');
    }
  } catch { /* next refresh will catch it */ }
}

/* ---------- Create channel (inline form) ---------- */

export function wireChannelComposer() {
  const newBtn = document.getElementById('inboxNewChannel');
  const form = document.getElementById('inboxNewChannelForm');
  const input = document.getElementById('inboxNewChannelInput');
  const cancel = document.getElementById('inboxNewChannelCancel');
  if (!newBtn || !form || !input) return;

  newBtn.addEventListener('click', () => {
    form.hidden = !form.hidden;
    if (!form.hidden) input.focus();
  });
  cancel?.addEventListener('click', () => { form.hidden = true; input.value = ''; });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    if (!authState.user) { toast('Sign in to create channels', 'error'); return; }
    try {
      const { channel } = await chatCreateChannel(name);
      input.value = '';
      form.hidden = true;
      await refreshChannels();
      toast(`Channel #${channel.name} created`, 'success');
      selectChannel(channel.id);
    } catch (err) {
      toast(err?.message || 'Could not create channel', 'error');
    }
  });
}

export let memberSearchTimer = null;

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startChannelTabs() {
  /* ---------- Direct / Channels tabs + channel actions ---------- */
  document.getElementById('inboxTabDirect')?.addEventListener('click', () => setInboxMode('direct'));
  document.getElementById('inboxTabChannels')?.addEventListener('click', () => setInboxMode('channels'));
  document.getElementById('inboxTabCustomers')?.addEventListener('click', () => setInboxMode('customers'));

  document.getElementById('inboxLeaveChannel')?.addEventListener('click', async () => {
    const id = chatState.selectedChannelId;
    if (!id) return;
    const ch = chatState.channels.find((c) => c.id === id);
    try {
      const data = await chatLeaveChannel(id);
      const wasDeleted = data && data.channel && data.channel.deleted;
      toast(wasDeleted ? `Deleted #${ch ? ch.name : 'channel'}` : `Left #${ch ? ch.name : 'channel'}`, 'info');
      closeChannelDetail();
      await refreshChannels();
      renderInboxList();
    } catch (err) {
      toast(err?.message || 'Could not leave channel', 'error');
    }
  });

  // Inline "New channel" form (shown only while the Channels tab is active).
  wireChannelComposer();
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startMemberPicker() {
  // ---------- Member picker panel (roster + invite + AI find) ----------
  document.getElementById('inboxMembersBtn')?.addEventListener('click', () => {
    if (chatState.membersOpen) closeMembersPanel();
    else openMembersPanel();
  });
  document.getElementById('chatMembersClose')?.addEventListener('click', closeMembersPanel);
  document.getElementById('chatMemberSearch')?.addEventListener('input', (e) => {
    // Local filter as you type (debounced); Enter / ✨ AI runs the smart search.
    if (memberSearchTimer) clearTimeout(memberSearchTimer);
    const q = e.target.value.trim();
    memberSearchTimer = setTimeout(() => {
      hideFindAnswer();
      renderMemberResults(q);
    }, 160);
  });
  document.getElementById('chatMemberSearch')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runAiFind(); }
  });
  document.getElementById('chatMemberAiFind')?.addEventListener('click', runAiFind);

  // Apply the initial (direct) mode visibility once at boot.
  applyInboxModeDom();
}
