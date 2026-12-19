/**
 * The Sales Agent chat: its own conversations, separate from Zara, using the same right-hand panel.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { salesChat } from '../api.js';
import { renderMarkdown } from '../markdown.js';
import { autoTitleConversation, chatOnScreen, els, generateConversationId, salesState, saveSalesConversationCache, state, timeAgo, toast } from './core.js';
import { answerActionsHtml, attachAnswerActions, autoGrowTextarea, chatStartHtml, conversationMatches, plainPreview, removeThinking, renderMessageBody, setChatTime, setListEmpty, showConversationList, showThinking } from './zara.js';
import { esc } from './sales-dashboard.js';

/* ========================================================================
   SALES AGENT — completely separate state from Zara
   Uses the same right-panel DOM elements but with isolated Sales state.
   ======================================================================== */

/* ---------- Sales conversation list rendering ---------- */
export function renderSalesConversationList() {
  if (!els.conversationList) return;
  const cache = salesState.conversationCache;
  // Same detach/re-attach contract as renderConversationList() — see there.
  els.conversationList.innerHTML = '';

  if (!cache || cache.length === 0) {
    setListEmpty('No chats yet. Choose New to start one.');
    return;
  }

  const query = String(state.conversationQuery || '').trim().toLowerCase();
  const rows = cache.filter((c) => conversationMatches(c, query));
  if (!rows.length) {
    setListEmpty(`No conversations match "${state.conversationQuery.trim()}".`);
    return;
  }

  if (els.conversationEmpty) els.conversationEmpty.style.display = 'none';

  const ul = document.createElement('ul');
  ul.className = 'conversation-row-list';

  for (const conv of rows) {
    const li = document.createElement('li');
    const isOpen = conv.id === salesState.selectedConversationId;
    li.className = 'conversation-row' + (isOpen ? ' active' : '');
    if (isOpen) li.setAttribute('aria-current', 'true');
    li.dataset.conversationId = conv.id;
    li.dataset.agent = conv.agent || 'sales';
    li.innerHTML = `
      <button type="button" class="conversation-details">
        <span class="conversation-title">${esc(conv.title || 'New sales chat')}</span>
        ${conv.lastMessage ? `<span class="conversation-preview">${esc(plainPreview(conv.lastMessage))}</span>` : ''}
      </button>
      <div class="conversation-meta">
        <span class="conversation-time">${timeAgo(conv.updatedAt)}</span>
      </div>
    `;
    li.addEventListener('click', () => selectSalesConversation(conv.id));
    ul.appendChild(li);
  }

  els.conversationList.appendChild(ul);
}

/* ---------- Show Sales conversation detail ---------- */
export function showSalesConversationDetail(conversationId) {
  if (!els.conversationDetail) return;

  els.zaraConversations.hidden = true;
  els.conversationDetail.hidden = false;

  const conv = salesState.conversationCache.find((c) => c.id === conversationId);
  if (!conv) return;

  if (els.conversationTitle) {
    els.conversationTitle.textContent = conv.title || 'Sales conversation';
  }
  setChatTime(conv.updatedAt);


  if (els.conversationMessages) {
    els.conversationMessages.innerHTML = '';
    if (conv.messages && conv.messages.length > 0) {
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
    } else els.conversationMessages.innerHTML = chatStartHtml('sales');
    if (state.replyConv === conv) showThinking('Thinking…');
  }

  if (els.backToListings) {
    els.backToListings.onclick = () => {
      salesState.selectedConversationId = null;
      showConversationList(); // activeAgent is 'sales' here → Sales cache
      if (els.workspaceTitle) els.workspaceTitle.textContent = 'Sales Agent';
    };
  }

  if (els.conversationMessages) {
    els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

/* ---------- Select Sales conversation ---------- */
export function selectSalesConversation(conversationId) {
  // Same toggle rule as selectConversation(): only close when the detail is
  // really on screen, so the highlighted row on a reopened panel opens in one
  // click rather than deselecting first.
  const detailOpen = !!els.conversationDetail && !els.conversationDetail.hidden;
  if (detailOpen && conversationId === salesState.selectedConversationId) {
    salesState.selectedConversationId = null;
    showConversationList();
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Sales Agent';
    }
    return;
  }

  salesState.selectedConversationId = conversationId;

  const cache = salesState.conversationCache;
  const conv = cache.find((c) => c.id === conversationId);
  if (conv) {
    conv.accessedAt = Date.now();
    saveSalesConversationCache();
  }

  renderSalesConversationList();
  showSalesConversationDetail(conversationId);

  if (els.workspaceTitle) {
    els.workspaceTitle.textContent = 'Sales Agent';
  }
}

/* ---------- New Sales conversation ---------- */
export function newSalesConversation() {
  const conv = {
    id: generateConversationId(),
    agent: 'sales',
    title: 'New sales chat',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  };

  salesState.conversationCache.unshift(conv);
  saveSalesConversationCache();
  renderSalesConversationList();
  selectSalesConversation(conv.id);

  if (els.zaraInput) {
    els.zaraInput.focus();
  }

  toast('New sales conversation started');
}

/* ---------- Send Sales message ---------- */
export async function sendSalesMessage() {
  if (!els.zaraInput) return;
  const text = els.zaraInput.value.trim();
  if (!text || salesState.activeRequest) return;
  salesState.activeRequest = true;

  els.zaraInput.value = '';
  els.zaraInput.style.height = 'auto';
  if (els.zaraSend) els.zaraSend.disabled = true;
  if (els.zaraStop) els.zaraStop.hidden = false;

  if (!salesState.selectedConversationId) {
    newSalesConversation();
  }

  const finalConvId = salesState.selectedConversationId;
  const conv = salesState.conversationCache.find((c) => c.id === finalConvId);

  if (conv) {
    conv.messages.push({ role: 'user', content: text });
    conv.updatedAt = Date.now();
    saveSalesConversationCache();
    renderSalesConversationList();
  }

  if (els.conversationDetail && !els.conversationDetail.hidden) {
    const msgEl = document.createElement('div');
    msgEl.className = 'msg user';
    msgEl.innerHTML = `<div class="msg-body"><div class="msg-content">${renderMarkdown(text)}</div></div>`;
    if (els.conversationMessages) {
      const empty = els.conversationMessages.querySelector('.conversation-empty');
      if (empty) empty.remove();
      els.conversationMessages.appendChild(msgEl);
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  }

  salesState.abortCtrl = new AbortController();
  state.replyConv = conv;
  let acc = '';

  showThinking('Thinking…');

  try {
    // Use Sales Agent dedicated chat endpoint — backend fetches live LMS data,
    // extracts structured facts, and answers from real data only.
    const res = await salesChat({
      messages: [
        ...(conv ? conv.messages.slice(-12).map((m) => ({ role: m.role, content: m.content })) : []).filter(Boolean),
        { role: 'user', content: text },
      ],
      signal: salesState.abortCtrl.signal,
      onToken: (tok, full) => {
        acc = full;
        removeThinking();
        if (chatOnScreen(conv)) {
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

    if (conv) {
      conv.messages.push({ role: 'assistant', content: finalText, sources: res.sources || [] });
      conv.updatedAt = Date.now();
      autoTitleConversation(conv); // first answer names the conversation
      saveSalesConversationCache();
      renderSalesConversationList();
    }

    if (chatOnScreen(conv)) {
      let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
      if (bubble) {
        bubble.classList.remove('streaming');
        const contentDiv = bubble.querySelector('.msg-content');
        if (contentDiv) contentDiv.innerHTML = renderMarkdown(finalText);
        if (conv) attachAnswerActions(bubble, conv.messages.length - 1);
      } else if (conv) showSalesConversationDetail(conv.id); // opened again just as the reply ended
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  } catch (err) {
    if (salesState.abortCtrl?.signal.aborted) {
      toast('Message stopped');
    } else {
      toast('Error: ' + (err?.message || 'Something went wrong'), 'error');
      if (conv) conv.messages.pop();
    }
  } finally {
    removeThinking();
    salesState.abortCtrl = null;
    salesState.activeRequest = null;
    state.replyConv = null;
    if (els.zaraSend) els.zaraSend.disabled = !els.zaraInput.value.trim();
    if (els.zaraStop) els.zaraStop.hidden = true;
    autoGrowTextarea();
  }
}

/* ---------- Stop Sales ---------- */
export function stopSales() {
  if (salesState.abortCtrl) {
    salesState.abortCtrl.abort();
  }
  if (els.zaraStop) els.zaraStop.hidden = true;
  if (els.zaraSend) els.zaraSend.disabled = !els.zaraInput.value.trim();
}
