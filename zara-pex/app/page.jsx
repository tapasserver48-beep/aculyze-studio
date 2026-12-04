'use client';
import { useEffect, useRef, useState } from 'react';
import { renderMarkdown } from '../lib/markdown';

const MODES = [
  { id: 'chat', label: '💬 Chat', ph: 'Ask anything…' },
  { id: 'research', label: '🔎 Research', ph: 'Research a topic — I cite my sources…' },
  { id: 'plan', label: '🗂️ Plan', ph: 'Give me a goal — I’ll make a step-by-step plan…' },
  { id: 'mail', label: '✉️ Mail', ph: 'Describe the email — I’ll draft it…' },
  { id: 'image', label: '🖼️ Image', ph: 'Describe an image to generate…' },
];
const STREAMING = { chat: true, research: true, plan: true, mail: true, image: false };
const SUGGESTS = [
  { m: 'research', t: 'Best open-weight text-to-image models in 2026', d: 'Research · cited' },
  { m: 'plan', t: 'Plan a 3-day launch for a mobile app', d: 'Plan · checklist' },
  { m: 'mail', t: 'Draft a follow-up email after a sales call', d: 'Mail · draft' },
  { m: 'image', t: 'A calm minimalist logo, indigo gradient, flat vector', d: 'Image · generate' },
];

let idSeq = 0;
const uid = () => `m${Date.now()}_${idSeq++}`;

export default function Page() {
  const [mode, setMode] = useState('chat');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const threadRef = useRef(null);
  const taRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  function autoGrow() {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
  }

  const update = (id, patch) => setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  async function send(text, forceMode) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    const m = forceMode || mode;
    setError('');
    setInput('');
    if (taRef.current) taRef.current.style.height = 'auto';

    const userMsg = { id: uid(), role: 'user', content };
    const aiId = uid();
    const aiMsg = { id: aiId, role: 'ai', mode: m, content: '', trail: [], sources: [], image: null, streaming: true };
    setMessages((ms) => [...ms, userMsg, aiMsg]);
    setBusy(true);

    const history = messages.filter((x) => x.role === 'user' || (x.role === 'ai' && x.content)).slice(-8)
      .map((x) => ({ role: x.role === 'ai' ? 'assistant' : 'user', content: x.content }));
    const abort = new AbortController();
    abortRef.current = abort;

    try {
      if (m === 'image') {
        const res = await fetch('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: content }), signal: abort.signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Image generation failed.');
        update(aiId, { image: data.image, content: data.revisedPrompt || '', streaming: false });
      } else {
        const res = await fetch(`/api/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: content, history }), signal: abort.signal });
        if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Request failed (HTTP ${res.status}).`); }
        await readStream(res.body, aiId);
        update(aiId, { streaming: false });
      }
    } catch (ex) {
      if (ex.name === 'AbortError') update(aiId, { streaming: false, content: aiMsg.content || '_(stopped)_' });
      else { update(aiId, { streaming: false }); setError(ex.message || 'Something went wrong.'); }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  async function readStream(body, aiId) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.t === 'token') { text += ev.v; update(aiId, { content: text }); }
        else if (ev.t === 'trail') setMessages((ms) => ms.map((x) => (x.id === aiId ? { ...x, trail: [...x.trail, ev.v] } : x)));
        else if (ev.t === 'sources') update(aiId, { sources: ev.v || [] });
        else if (ev.t === 'error') throw new Error(ev.v || 'Stream error.');
      }
    }
  }

  function stop() { if (abortRef.current) abortRef.current.abort(); }
  function newChat() { stop(); setMessages([]); setError(''); setInput(''); }

  const activeMode = MODES.find((x) => x.id === mode) || MODES[0];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="dot">⚡</span><span>Zara Pex<small>Chat · Research · Plan · Mail · Image</small></span></div>
        <div className="spacer" />
        <button className="newchat" onClick={newChat}>+ New</button>
      </header>

      <div className="thread" ref={threadRef}>
        <div className="thread-inner">
          {messages.length === 0 && (
            <div className="empty">
              <h1>What can I help with?</h1>
              <p>Chat, research the web with citations, plan a goal, draft an email, or generate an image.</p>
              <div className="suggests">
                {SUGGESTS.map((s) => (
                  <button key={s.t} onClick={() => { setMode(s.m); send(s.t, s.m); }}>
                    <b>{s.t}</b><span>{s.d}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((msg) => (
            <Message key={msg.id} msg={msg} />
          ))}
        </div>
      </div>

      <div className="composer">
        <div className="modes" role="tablist">
          {MODES.map((x) => (
            <button key={x.id} className="chip" aria-pressed={mode === x.id} onClick={() => setMode(x.id)}>{x.label}</button>
          ))}
        </div>
        {error && <div className="err">{error}</div>}
        <div className="inputrow">
          <textarea
            ref={taRef}
            value={input}
            rows={1}
            placeholder={activeMode.ph}
            onChange={(e) => { setInput(e.target.value); autoGrow(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          />
          {busy
            ? <button className="send" onClick={stop} title="Stop">■</button>
            : <button className="send" onClick={() => send()} disabled={!input.trim()} title="Send">↑</button>}
        </div>
        <p className="hint">Zara Pex can make mistakes. Mail is draft-only — nothing is sent.</p>
      </div>
    </div>
  );
}

function Message({ msg }) {
  if (msg.role === 'user') {
    return (
      <div className="msg user">
        <div className="avatar">You</div>
        <div className="bubble"><div dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} /></div>
      </div>
    );
  }
  return (
    <div className="msg ai">
      <div className="avatar">Z</div>
      <div className="bubble">
        {msg.trail && msg.trail.length > 0 && (
          <div className="trail">{msg.trail.map((t, i) => <span key={i} className={i === msg.trail.length - 1 && !msg.streaming ? 'done' : ''}>{t}</span>)}</div>
        )}
        {msg.image && (
          <div className="imgcard">
            <img src={msg.image} alt={msg.content || 'Generated image'} />
            <a className="dl" href={msg.image} download="zara-pex-image.png">Download</a>
          </div>
        )}
        {msg.content && <div dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />}
        {msg.streaming && !msg.content && !msg.image && <span className="cursor" />}
        {msg.sources && msg.sources.length > 0 && (
          <div className="sources"><strong>Sources</strong>
            <ol>{msg.sources.map((s) => <li key={s.n}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.site || s.url}</a></li>)}</ol>
          </div>
        )}
        {!msg.streaming && msg.content && (msg.mode === 'mail' || msg.mode === 'plan') && (
          <CopyButton text={msg.content} />
        )}
      </div>
    </div>
  );
}

function CopyButton({ text }) {
  const [done, setDone] = useState(false);
  return (
    <button className="copybtn" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch {} }}>
      {done ? '✓ Copied' : 'Copy'}
    </button>
  );
}
