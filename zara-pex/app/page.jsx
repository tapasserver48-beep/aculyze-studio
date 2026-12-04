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

const DAILY_LIMIT = 220000;
const estTokens = (s) => Math.ceil(((s || '').length) / 4);
const todayStr = () => new Date().toISOString().slice(0, 10);
let seq = 0;
const uid = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;
const titleFrom = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 42 ? t.slice(0, 42) + '…' : t || 'New chat'; };
const histOf = (arr) => arr.filter((x) => x.role === 'user' || (x.role === 'ai' && x.content)).slice(-8).map((x) => ({ role: x.role === 'ai' ? 'assistant' : 'user', content: x.content }));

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
  const [profile, setProfile] = useState({ name: '' });
  const [tokens, setTokens] = useState({ date: todayStr(), used: 0 });
  const [showProfile, setShowProfile] = useState(false);
  const threadRef = useRef(null);
  const taRef = useRef(null);
  const abortRef = useRef(null);

  const current = convos.find((c) => c.id === currentId) || null;
  const messages = current ? current.messages : [];
  const usedToday = tokens.date === todayStr() ? tokens.used : 0;
  const remaining = Math.max(0, DAILY_LIMIT - usedToday);

  useEffect(() => {
    try { const raw = localStorage.getItem('zpex.convos'); const c = raw ? JSON.parse(raw) : null; if (Array.isArray(c) && c.length) { setConvos(c); setCurrentId(c[0].id); } } catch {}
    try { const t = localStorage.getItem('zpex.theme'); if (t === 'dark' || t === 'light') { setTheme(t); document.documentElement.setAttribute('data-theme', t); } } catch {}
    try { const p = JSON.parse(localStorage.getItem('zpex.profile') || 'null'); if (p && p.name) setProfile(p); } catch {}
    try { const tk = JSON.parse(localStorage.getItem('zpex.tokens') || 'null'); if (tk && tk.date === todayStr()) setTokens(tk); } catch {}
    setSbOpen(window.innerWidth > 820);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const persist = (list) => localStorage.setItem('zpex.convos', JSON.stringify(list.map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, image: null, streaming: false })) }))));
    try { persist(convos); } catch { try { persist(convos.slice(0, 15)); } catch {} }
  }, [convos, hydrated]);

  useEffect(() => { if (hydrated) try { localStorage.setItem('zpex.tokens', JSON.stringify(tokens)); } catch {} }, [tokens, hydrated]);
  useEffect(() => { const el = threadRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages]);

  function setThemePref(t) { setTheme(t); document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('zpex.theme', t); } catch {} }
  function saveProfile(p) { setProfile(p); try { localStorage.setItem('zpex.profile', JSON.stringify(p)); } catch {} }
  function addTokens(n) { setTokens((t) => { const today = todayStr(); const base = t.date === today ? t : { date: today, used: 0 }; return { date: today, used: base.used + n }; }); }
  function autoGrow() { const ta = taRef.current; if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 180) + 'px'; }
  function resetTa() { if (taRef.current) taRef.current.style.height = 'auto'; }
  const isMobile = () => typeof window !== 'undefined' && window.innerWidth <= 820;

  function newChat() { stop(); setCurrentId(''); setError(''); setInput(''); resetTa(); if (isMobile()) setSbOpen(false); }
  function selectConvo(id) { stop(); setCurrentId(id); setError(''); if (isMobile()) setSbOpen(false); }
  function deleteConvo(id, e) { e.stopPropagation(); setConvos((cs) => { const next = cs.filter((c) => c.id !== id); if (id === currentId) setCurrentId(next[0]?.id || ''); return next; }); }
  function clearAll() { setConvos([]); setCurrentId(''); setTokens({ date: todayStr(), used: 0 }); try { localStorage.removeItem('zpex.convos'); localStorage.removeItem('zpex.tokens'); } catch {} setShowProfile(false); }

  const patchMsg = (cid, mid, p) => setConvos((cs) => cs.map((c) => (c.id === cid ? { ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, ...p } : m)), updatedAt: Date.now() } : c)));
  const appendField = (cid, mid, field, v) => setConvos((cs) => cs.map((c) => (c.id === cid ? { ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, [field]: field === 'trail' ? [...m.trail, v] : (m[field] || '') + v } : m)) } : c)));

  async function readStream(body, cid, aiId, acc) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.t === 'token') { acc.answer += ev.v; patchMsg(cid, aiId, { content: acc.answer }); }
        else if (ev.t === 'reason') { acc.reason += ev.v; patchMsg(cid, aiId, { reason: acc.reason }); }
        else if (ev.t === 'trail') appendField(cid, aiId, 'trail', ev.v);
        else if (ev.t === 'sources') patchMsg(cid, aiId, { sources: ev.v || [] });
        else if (ev.t === 'error') throw new Error(ev.v || 'Stream error.');
      }
    }
  }

  async function runGeneration(cid, aiId, content, m, prior) {
    const abort = new AbortController();
    abortRef.current = abort;
    setBusy(true);
    const acc = { answer: '', reason: '' };
    try {
      if (m === 'image') {
        const res = await fetch('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: content }), signal: abort.signal });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Image generation failed.');
        patchMsg(cid, aiId, { image: data.image, streaming: false });
      } else {
        const res = await fetch(`/api/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: content, history: prior }), signal: abort.signal });
        if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Request failed (HTTP ${res.status}).`); }
        await readStream(res.body, cid, aiId, acc);
        patchMsg(cid, aiId, { streaming: false });
      }
      addTokens(estTokens(content) + estTokens(acc.reason) + estTokens(acc.answer) + 2);
    } catch (ex) {
      if (ex.name === 'AbortError') patchMsg(cid, aiId, { streaming: false });
      else { patchMsg(cid, aiId, { streaming: false }); setError(ex.message || 'Something went wrong.'); }
    } finally { setBusy(false); abortRef.current = null; }
  }

  function send(text, forceMode) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    const m = forceMode || mode;
    if (remaining <= 0) { setError(`You've reached today's ${DAILY_LIMIT.toLocaleString()}-token limit. It resets tomorrow.`); return; }
    setError(''); setInput(''); resetTa();

    const prior = histOf(current ? current.messages : []);
    const userMsg = { id: uid(), role: 'user', content };
    const aiId = uid();
    const aiMsg = { id: aiId, role: 'ai', mode: m, content: '', reason: '', trail: [], sources: [], image: null, streaming: true };
    const isNew = !currentId;
    const cid = currentId || uid();
    setConvos((cs) => {
      if (isNew) return [{ id: cid, title: titleFrom(content), messages: [userMsg, aiMsg], updatedAt: Date.now() }, ...cs];
      return cs.map((c) => (c.id === cid ? { ...c, title: c.messages.length ? c.title : titleFrom(content), messages: [...c.messages, userMsg, aiMsg], updatedAt: Date.now() } : c));
    });
    if (isNew) setCurrentId(cid);
    runGeneration(cid, aiId, content, m, prior);
  }

  function regenerate(msg) {
    if (busy) return;
    const convo = convos.find((c) => c.id === currentId);
    if (!convo) return;
    const idx = convo.messages.findIndex((x) => x.id === msg.id);
    const userMsg = idx > 0 ? convo.messages[idx - 1] : null;
    if (!userMsg || userMsg.role !== 'user') return;
    if (remaining <= 0) { setError(`You've reached today's ${DAILY_LIMIT.toLocaleString()}-token limit. It resets tomorrow.`); return; }
    setError('');
    const prior = histOf(convo.messages.slice(0, idx - 1));
    setConvos((cs) => cs.map((c) => (c.id === currentId ? { ...c, messages: c.messages.slice(0, idx + 1).map((x) => (x.id === msg.id ? { ...x, content: '', reason: '', trail: [], sources: [], image: null, streaming: true } : x)) } : c)));
    runGeneration(currentId, msg.id, userMsg.content, msg.mode || 'chat', prior);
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
        <button className="sb-user" onClick={() => setShowProfile(true)}>
          <div className="sb-user-av">{(profile.name || 'Z').slice(0, 1).toUpperCase()}</div>
          <div className="sb-user-info"><span className="nm">{profile.name || 'Set up profile'}</span><span className="em">{remaining.toLocaleString()} tokens left today</span></div>
          <span className="cog">⚙︎</span>
        </button>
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
                <h1><span className="wave">✦</span> {profile.name ? `Hi ${profile.name.split(' ')[0]}, how can I help?` : 'How can I help you today?'}</h1>
                <div className="suggests">
                  {SUGGESTS.map((s) => (<button key={s.t} onClick={() => { setMode(s.m); send(s.t, s.m); }}><b>{s.t}</b><span>{s.d}</span></button>))}
                </div>
              </div>
            </div>
          ) : messages.map((msg) => <Turn key={msg.id} msg={msg} onRegenerate={regenerate} busy={busy} />)}
        </div>

        <div className="composer">
          <div className="col">
            <div className="modes">{MODES.map((x) => <button key={x.id} className="chip" aria-pressed={mode === x.id} onClick={() => setMode(x.id)}>{x.label}</button>)}</div>
            {error && <div className="err">{error}</div>}
            <div className="inputwrap">
              <textarea ref={taRef} value={input} rows={1} placeholder={activeMode.ph}
                onChange={(e) => { setInput(e.target.value); autoGrow(); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
              {busy ? <button className="send" onClick={stop} title="Stop">■</button>
                : <button className="send" onClick={() => send()} disabled={!input.trim()} title="Send">↑</button>}
            </div>
            <p className="hint">Zara Pex can make mistakes · Mail is draft-only · {remaining.toLocaleString()} tokens left today</p>
          </div>
        </div>
      </main>

      {showProfile && <ProfileModal profile={profile} onSave={saveProfile} onClose={() => setShowProfile(false)} used={usedToday} limit={DAILY_LIMIT} onClearAll={clearAll} />}
    </div>
  );
}

function Turn({ msg, onRegenerate, busy }) {
  if (msg.role === 'user') {
    return (
      <div className="turn user">
        <div className="col">
          <div className="ubub">
            <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />
            <Copy text={msg.content} className="ucopy" />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="turn ai">
      <div className="col">
        <div className="arow">
          <div className="aav">✦</div>
          <div className="abody">
            {msg.reason ? <ThinkBlock text={msg.reason} streaming={msg.streaming && !msg.content} /> : null}
            {msg.trail && msg.trail.length > 0 && <div className="trail">{msg.trail.map((t, i) => <span key={i} className={i === msg.trail.length - 1 && !msg.streaming ? 'done' : ''}>{t}</span>)}</div>}
            {msg.image && <div className="imgcard"><img src={msg.image} alt={msg.content || 'Generated image'} /><a className="dl" href={msg.image} download="zara-pex-image.png" target="_blank" rel="noopener noreferrer">Open / download</a></div>}
            {msg.content && <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />}
            {msg.streaming && !msg.content && !msg.image && !msg.reason && <span className="cursor" />}
            {msg.sources && msg.sources.length > 0 && (
              <div className="sources"><strong>Sources</strong><ol>{msg.sources.map((s) => <li key={s.n}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.site || s.url}</a></li>)}</ol></div>
            )}
            {!msg.streaming && (msg.content || msg.image) && (
              <div className="rowtools">
                {msg.content && <Copy text={msg.content} />}
                <button className="toolbtn" disabled={busy} onClick={() => onRegenerate(msg)}>↻ Regenerate</button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ThinkBlock({ text, streaming }) {
  const [open, setOpen] = useState(true);
  useEffect(() => { if (!streaming) setOpen(false); }, [streaming]);
  return (
    <div className="thinkbox">
      <button className="thinkhead" onClick={() => setOpen((o) => !o)}><span className="chev">{open ? '▾' : '▸'}</span> Thinking{streaming ? '…' : ''}</button>
      {open && <div className="thinktext">{text}</div>}
    </div>
  );
}

function Copy({ text, className = '' }) {
  const [done, setDone] = useState(false);
  return (
    <button className={`toolbtn ${className}`} title="Copy" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400); } catch {} }}>{done ? '✓ Copied' : 'Copy'}</button>
  );
}

function ProfileModal({ profile, onSave, onClose, used, limit, onClearAll }) {
  const [name, setName] = useState(profile.name || '');
  const pct = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>Your profile</h3>
        <p className="modal-sub">Stored only on this device — nothing is sent to a server.</p>
        <label htmlFor="pn">Name</label>
        <input id="pn" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
        <div className="usage">
          <div className="usage-row"><span>Today’s usage</span><span>{used.toLocaleString()} / {limit.toLocaleString()} tokens</span></div>
          <div className="usagebar"><i style={{ width: `${pct}%` }} /></div>
          <small>{(limit - used).toLocaleString()} left · resets at midnight</small>
        </div>
        <div className="modal-actions">
          <button className="ghost danger" onClick={onClearAll}>Clear all local data</button>
          <span className="sp" />
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" onClick={() => { onSave({ ...profile, name: name.trim() }); onClose(); }}>Save</button>
        </div>
      </div>
    </div>
  );
}
