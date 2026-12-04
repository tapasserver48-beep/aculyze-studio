'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { renderMarkdown } from '../lib/markdown';

const MODES = [
  { id: 'chat', label: '💬 Chat', ph: 'How can I help you today?' },
  { id: 'research', label: '🔎 Research', ph: 'Research a topic — I’ll cite my sources…' },
  { id: 'plan', label: '🗂️ Plan', ph: 'Give me a goal — I’ll make a step-by-step plan…' },
  { id: 'mail', label: '✉️ Mail', ph: 'Describe the email — I’ll draft it…' },
  { id: 'image', label: '🖼️ Image', ph: 'Describe an image to generate…' },
];
const SUGGESTS = [
  { m: 'research', t: 'Best open-weight text-to-image models in 2026', d: 'Research · cited' },
  { m: 'plan', t: 'Plan a 3-day launch for a mobile app', d: 'Plan · checklist' },
  { m: 'mail', t: 'Draft a follow-up email after a sales call', d: 'Mail · draft' },
  { m: 'chat', t: 'Explain how HTTPS keeps data private', d: 'Chat' },
];

let seq = 0;
const uid = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;
const titleFrom = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 42 ? t.slice(0, 42) + '…' : t || 'New chat'; };

export default function Page() {
  const [convos, setConvos] = useState([]);
  const [currentId, setCurrentId] = useState('');
  const [sbOpen, setSbOpen] = useState(true);
  const [theme, setTheme] = useState('light');
  const [mode, setMode] = useState('chat');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hydrated, setHydrated] = useState(false);
  const threadRef = useRef(null);
  const taRef = useRef(null);
  const abortRef = useRef(null);

  const current = convos.find((c) => c.id === currentId) || null;
  const messages = current ? current.messages : [];

  // Load persisted state.
  useEffect(() => {
    try { const raw = localStorage.getItem('zpex.convos'); const c = raw ? JSON.parse(raw) : null; if (Array.isArray(c) && c.length) { setConvos(c); setCurrentId(c[0].id); } } catch {}
    try { const t = localStorage.getItem('zpex.theme'); if (t === 'dark' || t === 'light') { setTheme(t); document.documentElement.setAttribute('data-theme', t); } } catch {}
    setSbOpen(window.innerWidth > 820);
    setHydrated(true);
  }, []);

  // Persist conversations (strip heavy image data; keep it light).
  useEffect(() => {
    if (!hydrated) return;
    const persist = (list) => localStorage.setItem('zpex.convos', JSON.stringify(list.map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, image: null, streaming: false })) }))));
    try { persist(convos); } catch { try { persist(convos.slice(0, 15)); } catch {} }
  }, [convos, hydrated]);

  useEffect(() => { const el = threadRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages]);

  function setThemePref(t) { setTheme(t); document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('zpex.theme', t); } catch {} }
  function autoGrow() { const ta = taRef.current; if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 180) + 'px'; }
  function resetTa() { if (taRef.current) taRef.current.style.height = 'auto'; }
  const isMobile = () => typeof window !== 'undefined' && window.innerWidth <= 820;

  function newChat() { stop(); setCurrentId(''); setError(''); setInput(''); resetTa(); if (isMobile()) setSbOpen(false); }
  function selectConvo(id) { stop(); setCurrentId(id); setError(''); if (isMobile()) setSbOpen(false); }
  function deleteConvo(id, e) {
    e.stopPropagation();
    setConvos((cs) => { const next = cs.filter((c) => c.id !== id); if (id === currentId) setCurrentId(next[0]?.id || ''); return next; });
  }

  const patchMsg = (cid, mid, p) => setConvos((cs) => cs.map((c) => (c.id === cid ? { ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, ...p } : m)), updatedAt: Date.now() } : c)));
  const appendTrail = (cid, mid, v) => setConvos((cs) => cs.map((c) => (c.id === cid ? { ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, trail: [...m.trail, v] } : m)) } : c)));

  async function send(text, forceMode) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    const m = forceMode || mode;
    setError(''); setInput(''); resetTa();

    const prior = (current ? current.messages : []).filter((x) => x.role === 'user' || (x.role === 'ai' && x.content))
      .slice(-8).map((x) => ({ role: x.role === 'ai' ? 'assistant' : 'user', content: x.content }));

    const userMsg = { id: uid(), role: 'user', content };
    const aiId = uid();
    const aiMsg = { id: aiId, role: 'ai', mode: m, content: '', trail: [], sources: [], image: null, streaming: true };

    // Decide the target conversation id up front — do NOT assign it inside the
    // setState updater (that runs later, so patchMsg/setCurrentId would miss it).
    const isNew = !currentId;
    const convoId = currentId || uid();
    setConvos((cs) => {
      if (isNew) return [{ id: convoId, title: titleFrom(content), messages: [userMsg, aiMsg], updatedAt: Date.now() }, ...cs];
      return cs.map((c) => (c.id === convoId ? { ...c, title: c.messages.length ? c.title : titleFrom(content), messages: [...c.messages, userMsg, aiMsg], updatedAt: Date.now() } : c));
    });
    if (isNew) setCurrentId(convoId);
    setBusy(true);
    const abort = new AbortController();
    abortRef.current = abort;

    try {
      if (m === 'image') {
        const res = await fetch('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: content }), signal: abort.signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Image generation failed.');
        patchMsg(convoId, aiId, { image: data.image, streaming: false });
      } else {
        const res = await fetch(`/api/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: content, history: prior }), signal: abort.signal });
        if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Request failed (HTTP ${res.status}).`); }
        await readStream(res.body, convoId, aiId);
        patchMsg(convoId, aiId, { streaming: false });
      }
    } catch (ex) {
      if (ex.name === 'AbortError') patchMsg(convoId, aiId, { streaming: false });
      else { patchMsg(convoId, aiId, { streaming: false }); setError(ex.message || 'Something went wrong.'); }
    } finally { setBusy(false); abortRef.current = null; }
  }

  async function readStream(body, convoId, aiId) {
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
        if (ev.t === 'token') { text += ev.v; patchMsg(convoId, aiId, { content: text }); }
        else if (ev.t === 'trail') appendTrail(convoId, aiId, ev.v);
        else if (ev.t === 'sources') patchMsg(convoId, aiId, { sources: ev.v || [] });
        else if (ev.t === 'error') throw new Error(ev.v || 'Stream error.');
      }
    }
  }

  function stop() { if (abortRef.current) abortRef.current.abort(); }
  const activeMode = MODES.find((x) => x.id === mode) || MODES[0];

  return (
    <div className="app" data-sb={sbOpen ? 'open' : 'closed'}>
      <div className="scrim" onClick={() => setSbOpen(false)} />
      <aside className="sidebar">
        <div className="sb-head">
          <span className="logo"><span className="spark">✦</span><span>Zara Pex<small>Chat assistant</small></span></span>
          <button className="collapse" title="Hide sidebar" onClick={() => setSbOpen(false)}>«</button>
        </div>
        <button className="newchat" onClick={newChat}><span className="plus">+</span> New chat</button>
        <div className="convo-scroll">
          {convos.length > 0 && <div className="convo-label">Recent</div>}
          {convos.map((c) => (
            <div key={c.id} className={`convo${c.id === currentId ? ' active' : ''}`} onClick={() => selectConvo(c.id)}>
              <span className="ctitle">{c.title || 'New chat'}</span>
              <button className="del" title="Delete" onClick={(e) => deleteConvo(c.id, e)}>✕</button>
            </div>
          ))}
        </div>
        <div className="sb-foot">
          <Link href="/privacy">Privacy</Link>
          <span className="sp" />
          <button title="Toggle theme" onClick={() => setThemePref(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? '☀︎ Light' : '☾ Dark'}</button>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          {!sbOpen && <button className="iconbtn" title="Show sidebar" onClick={() => setSbOpen(true)}>☰</button>}
          <span className="title">{current ? current.title : 'New chat'}</span>
          <span className="sp" />
          <button className="iconbtn mobileonly" title="New chat" onClick={newChat}>✎</button>
        </div>

        <div className="thread" ref={threadRef}>
          {messages.length === 0 ? (
            <div className="col">
              <div className="empty">
                <h1><span className="wave">✦</span> How can I help you today?</h1>
                <div className="suggests">
                  {SUGGESTS.map((s) => (
                    <button key={s.t} onClick={() => { setMode(s.m); send(s.t, s.m); }}><b>{s.t}</b><span>{s.d}</span></button>
                  ))}
                </div>
              </div>
            </div>
          ) : messages.map((msg) => <Turn key={msg.id} msg={msg} />)}
        </div>

        <div className="composer">
          <div className="col">
            <div className="modes">
              {MODES.map((x) => <button key={x.id} className="chip" aria-pressed={mode === x.id} onClick={() => setMode(x.id)}>{x.label}</button>)}
            </div>
            {error && <div className="err">{error}</div>}
            <div className="inputwrap">
              <textarea ref={taRef} value={input} rows={1} placeholder={activeMode.ph}
                onChange={(e) => { setInput(e.target.value); autoGrow(); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
              {busy ? <button className="send" onClick={stop} title="Stop">■</button>
                : <button className="send" onClick={() => send()} disabled={!input.trim()} title="Send">↑</button>}
            </div>
            <p className="hint">Zara Pex can make mistakes. Mail is draft-only — nothing is sent.</p>
          </div>
        </div>
      </main>
    </div>
  );
}

function Turn({ msg }) {
  if (msg.role === 'user') {
    return <div className="turn user"><div className="col"><div className="ubub"><div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} /></div></div></div>;
  }
  return (
    <div className="turn ai">
      <div className="col">
        <div className="arow">
          <div className="aav">✦</div>
          <div className="abody">
            {msg.trail && msg.trail.length > 0 && <div className="trail">{msg.trail.map((t, i) => <span key={i} className={i === msg.trail.length - 1 && !msg.streaming ? 'done' : ''}>{t}</span>)}</div>}
            {msg.image && <div className="imgcard"><img src={msg.image} alt={msg.content || 'Generated image'} /><a className="dl" href={msg.image} download="zara-pex-image.png">Download</a></div>}
            {msg.content && <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />}
            {msg.streaming && !msg.content && !msg.image && <span className="cursor" />}
            {msg.sources && msg.sources.length > 0 && (
              <div className="sources"><strong>Sources</strong><ol>{msg.sources.map((s) => <li key={s.n}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.site || s.url}</a></li>)}</ol></div>
            )}
            {!msg.streaming && msg.content && <Tools text={msg.content} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function Tools({ text }) {
  const [done, setDone] = useState(false);
  return (
    <div className="rowtools">
      <button className="toolbtn" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch {} }}>{done ? '✓ Copied' : 'Copy'}</button>
    </div>
  );
}
