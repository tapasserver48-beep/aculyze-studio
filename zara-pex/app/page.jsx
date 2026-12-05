'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { renderMarkdown } from '../lib/markdown';

// Manual override choices (Auto = decide from the prompt).
const OVERRIDES = [
  { id: 'auto', label: '✨ Auto' },
  { id: 'chat', label: '💬 Chat' },
  { id: 'research', label: '🔎 Research' },
  { id: 'image', label: '🖼️ Image' },
  { id: 'pptx', label: '📊 PPT' },
  { id: 'plan', label: '🗂️ Plan' },
  { id: 'mail', label: '✉️ Mail' },
];
const INTENT_LABEL = { chat: 'Chat', research: 'Research', image: 'Image', pptx: 'PPT', plan: 'Plan', mail: 'Mail' };
const SUGGESTS = [
  { t: 'Research the best open-weight image models in 2026', d: 'auto → research' },
  { t: 'Make a 3-day launch plan for a mobile app', d: 'auto → plan' },
  { t: 'An image of a calm minimalist mountain logo', d: 'auto → image' },
  { t: 'Explain how HTTPS keeps data private', d: 'auto → chat' },
];

// Decide the mode from the prompt. Attachments are handled by the caller.
function detectIntent(text) {
  const t = String(text || '').toLowerCase().trim();
  if (!t) return 'chat';
  if (/^(draw|sketch|paint|render)\b/.test(t)
    || /\b(generate|create|make|design|draw|give me)\b[^.!?]*\b(image|picture|photo|logo|poster|wallpaper|illustration|icon|artwork|avatar|drawing)\b/.test(t)
    || /\b(image|picture|photo|illustration|drawing) of\b/.test(t)) return 'image';
  if (/\b(ppt|pptx|power\s?point|slide deck|slides|presentation|deck)\b/.test(t) || /\bmake (me )?(a |an )?(slide|deck|presentation)/.test(t)) return 'pptx';
  if (/\b(e-?mail|mail)\b/.test(t) && /\b(draft|write|compose|reply|send|follow[- ]?up|outreach)\b/.test(t)) return 'mail';
  if (/^(plan|roadmap)\b/.test(t) || /\b(step[- ]by[- ]step|action plan|project plan|make a plan|create a plan|plan (a|an|my|the|for))\b/.test(t)) return 'plan';
  if (/^(search|research|find out|look up|google)\b/.test(t)
    || /\b(latest|current|today|this week|right now|this year|2026|news|price|cost of|stock|weather|who won|release date|reviews?|compare|\bvs\b)\b/.test(t)) return 'research';
  return 'chat';
}

const DAILY_LIMIT = 220000;
const estTokens = (s) => Math.ceil(((s || '').length) / 4);
const todayStr = () => new Date().toISOString().slice(0, 10);
let seq = 0;
const uid = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;
const titleFrom = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 42 ? t.slice(0, 42) + '…' : t || 'New chat'; };
const histOf = (arr) => arr.filter((x) => x.role === 'user' || (x.role === 'ai' && x.content)).slice(-8).map((x) => ({ role: x.role === 'ai' ? 'assistant' : 'user', content: x.content }));

// Downscale an image file to a small JPEG/PNG data URL for the vision model.
function resizeImage(file, max = 1024) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width: w, height: h } = img;
      if (w > max || h > max) { const r = Math.min(max / w, max / h); w = Math.round(w * r); h = Math.round(h * r); }
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      const type = /png/i.test(file.type) ? 'image/png' : 'image/jpeg';
      resolve(c.toDataURL(type, 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read image')); };
    img.src = url;
  });
}
const fileToB64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file); });

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function postDownload(body, fallbackName) {
  const res = await fetch('/api/doc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Export failed.'); }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename="([^"]+)"/);
  downloadBlob(blob, m ? m[1] : fallbackName);
}

/* ---------- flat line icons (Lucide-style) ---------- */
const svgProps = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
const IcPlus = () => (<svg {...svgProps}><path d="M12 5v14M5 12h14" /></svg>);
const IcClip = () => (<svg {...svgProps}><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>);
const IcMic = () => (<svg {...svgProps}><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22.5" /><line x1="8" y1="22.5" x2="16" y2="22.5" /></svg>);
const IcSend = () => (<svg {...svgProps}><path d="M12 19V5M5 12l7-7 7 7" /></svg>);
const IcStop = () => (<svg {...svgProps} fill="currentColor" stroke="none"><rect x="6" y="6" width="12" height="12" rx="2.5" /></svg>);
const IcCopy = () => (<svg {...svgProps}><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>);
const IcCheck = () => (<svg {...svgProps}><path d="M20 6 9 17l-5-5" /></svg>);
const IcSpeak = () => (<svg {...svgProps}><path d="M11 5 6 9H2v6h4l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 6a9 9 0 0 1 0 12" /></svg>);
const IcUp = () => (<svg {...svgProps}><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>);
const IcDown = () => (<svg {...svgProps}><path d="M17 14V2" /><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" /></svg>);
const IcRefresh = () => (<svg {...svgProps}><path d="M21 2v6h-6" /><path d="M3 12a9 9 0 0 1 15-6.7L21 8" /><path d="M3 22v-6h6" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" /></svg>);
const IcFile = () => (<svg {...svgProps}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /><path d="M12 11v6" /><path d="M9 14l3 3 3-3" /></svg>);

export default function Page() {
  const [convos, setConvos] = useState([]);
  const [currentId, setCurrentId] = useState('');
  const [sbOpen, setSbOpen] = useState(true);
  const [theme, setTheme] = useState('light');
  const [override, setOverride] = useState('auto');
  const [showPlus, setShowPlus] = useState(false);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState([]); // {id, kind:'image'|'doc', name, dataUrl?, file?}
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hydrated, setHydrated] = useState(false);
  const [profile, setProfile] = useState({ name: '' });
  const [tokens, setTokens] = useState({ date: todayStr(), used: 0 });
  const [showProfile, setShowProfile] = useState(false);
  const [recording, setRecording] = useState(false);
  const [micSupported, setMicSupported] = useState(false);
  const threadRef = useRef(null);
  const taRef = useRef(null);
  const abortRef = useRef(null);
  const fileRef = useRef(null);
  const recRef = useRef(null);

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
    setMicSupported(!!(window.SpeechRecognition || window.webkitSpeechRecognition));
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

  function newChat() { stop(); setCurrentId(''); setError(''); setInput(''); setAttachments([]); resetTa(); if (isMobile()) setSbOpen(false); }
  function selectConvo(id) { stop(); setCurrentId(id); setError(''); if (isMobile()) setSbOpen(false); }
  function deleteConvo(id, e) { e.stopPropagation(); setConvos((cs) => { const next = cs.filter((c) => c.id !== id); if (id === currentId) setCurrentId(next[0]?.id || ''); return next; }); }
  function clearAll() { setConvos([]); setCurrentId(''); setTokens({ date: todayStr(), used: 0 }); try { localStorage.removeItem('zpex.convos'); localStorage.removeItem('zpex.tokens'); } catch {} setShowProfile(false); }

  /* ---------- attachments ---------- */
  async function addFiles(list) {
    const files = Array.from(list || []).slice(0, 6);
    for (const f of files) {
      const id = uid();
      if (f.type.startsWith('image/')) {
        try { const dataUrl = await resizeImage(f); setAttachments((a) => [...a, { id, kind: 'image', name: f.name || 'image', dataUrl }]); }
        catch { setError('Could not read that image.'); }
      } else {
        setAttachments((a) => [...a, { id, kind: 'doc', name: f.name || 'file', file: f }]);
      }
    }
  }
  const removeAtt = (id) => setAttachments((a) => a.filter((x) => x.id !== id));
  function onPaste(e) {
    const items = e.clipboardData?.files;
    if (items && items.length) { addFiles(items); }
  }
  function onDrop(e) { e.preventDefault(); if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); }

  /* ---------- mic ---------- */
  function toggleMic() {
    const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SR) { setError('Voice input is not supported in this browser.'); return; }
    if (recording) { try { recRef.current?.stop(); } catch {} return; }
    const rec = new SR();
    rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = false;
    let base = input ? input + ' ' : '';
    rec.onresult = (ev) => { let txt = ''; for (let i = 0; i < ev.results.length; i++) txt += ev.results[i][0].transcript; setInput(base + txt); setTimeout(autoGrow, 0); };
    rec.onerror = () => { setRecording(false); };
    rec.onend = () => { setRecording(false); recRef.current = null; };
    recRef.current = rec; setRecording(true);
    try { rec.start(); } catch { setRecording(false); }
  }

  /* ---------- generation ---------- */
  const patchMsg = (cid, mid, p) => setConvos((cs) => cs.map((c) => (c.id === cid ? { ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, ...p } : m)), updatedAt: Date.now() } : c)));
  const appendField = (cid, mid, field, v) => setConvos((cs) => cs.map((c) => (c.id === cid ? { ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, [field]: field === 'trail' ? [...m.trail, v] : (m[field] || '') + v } : m)) } : c)));

  async function readStream(body, cid, aiId, acc) {
    const reader = body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop() || '';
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

  async function runGeneration(cid, aiId, content, intent, prior, atts) {
    const abort = new AbortController(); abortRef.current = abort; setBusy(true);
    const acc = { answer: '', reason: '' };
    const imageUrls = atts.filter((a) => a.kind === 'image').map((a) => a.dataUrl);
    const docAtts = atts.filter((a) => a.kind === 'doc');
    try {
      // Read any attached documents into the prompt.
      let augmented = content;
      for (const d of docAtts) {
        appendField(cid, aiId, 'trail', `Reading ${d.name}…`);
        try {
          const b64 = await fileToB64(d.file);
          const r = await fetch('/api/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: d.name, type: d.file.type, data: b64 }), signal: abort.signal });
          const j = await r.json();
          if (r.ok && j.text) augmented += `\n\n--- Attached file: ${d.name} ---\n${j.text}`;
        } catch { /* skip unreadable file */ }
      }

      if (intent === 'pptx') {
        appendField(cid, aiId, 'trail', 'Designing your slides…');
        const res = await fetch('/api/deck', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: augmented }), signal: abort.signal });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not build the deck.');
        patchMsg(cid, aiId, { deck: data.spec, outline: data.outline || [], streaming: false });
        addTokens(estTokens(augmented) + 400);
      } else if (intent === 'image') {
        const startedAt = Date.now();
        patchMsg(cid, aiId, { imgStart: startedAt });
        const tick = setInterval(() => patchMsg(cid, aiId, { imgElapsed: Math.round((Date.now() - startedAt) / 1000) }), 1000);
        try {
          const res = await fetch('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: content }), signal: abort.signal });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Image generation failed.');
          patchMsg(cid, aiId, { image: data.image, streaming: false, imgStart: null });
        } finally { clearInterval(tick); }
      } else {
        const body = { message: augmented, history: prior };
        if (intent === 'chat' && imageUrls.length) body.images = imageUrls;
        const res = await fetch(`/api/${intent}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: abort.signal });
        if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Request failed (HTTP ${res.status}).`); }
        await readStream(res.body, cid, aiId, acc);
        patchMsg(cid, aiId, { streaming: false });
        addTokens(estTokens(augmented) + estTokens(acc.reason) + estTokens(acc.answer) + 2);
      }
    } catch (ex) {
      if (ex.name === 'AbortError') patchMsg(cid, aiId, { streaming: false, imgStart: null });
      else { patchMsg(cid, aiId, { streaming: false, imgStart: null }); setError(ex.message || 'Something went wrong.'); }
    } finally { setBusy(false); abortRef.current = null; }
  }

  function send(text) {
    const content = (text ?? input).trim();
    const atts = attachments;
    if ((!content && atts.length === 0) || busy) return;

    const imageAtts = atts.filter((a) => a.kind === 'image');
    const docAtts = atts.filter((a) => a.kind === 'doc');
    let intent = override !== 'auto' ? override : (imageAtts.length ? 'chat' : detectIntent(content));
    if ((imageAtts.length || docAtts.length) && intent === 'image') intent = 'chat'; // attachments → understand, not generate

    if (intent !== 'image' && remaining <= 0) { setError(`You've reached today's ${DAILY_LIMIT.toLocaleString()}-token limit. It resets tomorrow.`); return; }
    setError(''); setInput(''); resetTa();

    const prior = histOf(current ? current.messages : []);
    const userMsg = { id: uid(), role: 'user', content, atts: atts.map((a) => ({ kind: a.kind, name: a.name, dataUrl: a.dataUrl })) };
    const aiId = uid();
    const aiMsg = { id: aiId, role: 'ai', intent, content: '', reason: '', trail: [], sources: [], image: null, imgStart: null, imgElapsed: 0, streaming: true };
    const isNew = !currentId;
    const cid = currentId || uid();
    setConvos((cs) => {
      if (isNew) return [{ id: cid, title: titleFrom(content || (atts[0] && atts[0].name) || 'New chat'), messages: [userMsg, aiMsg], updatedAt: Date.now() }, ...cs];
      return cs.map((c) => (c.id === cid ? { ...c, title: c.messages.length ? c.title : titleFrom(content || 'New chat'), messages: [...c.messages, userMsg, aiMsg], updatedAt: Date.now() } : c));
    });
    if (isNew) setCurrentId(cid);
    const sendAtts = atts;
    setAttachments([]);
    runGeneration(cid, aiId, content, intent, prior, sendAtts);
  }

  function regenerate(msg) {
    if (busy) return;
    const convo = convos.find((c) => c.id === currentId);
    if (!convo) return;
    const idx = convo.messages.findIndex((x) => x.id === msg.id);
    const userMsg = idx > 0 ? convo.messages[idx - 1] : null;
    if (!userMsg || userMsg.role !== 'user') return;
    const intent = msg.intent || 'chat';
    if (intent !== 'image' && remaining <= 0) { setError(`You've reached today's token limit. It resets tomorrow.`); return; }
    setError('');
    const prior = histOf(convo.messages.slice(0, idx - 1));
    setConvos((cs) => cs.map((c) => (c.id === currentId ? { ...c, messages: c.messages.slice(0, idx + 1).map((x) => (x.id === msg.id ? { ...x, content: '', reason: '', trail: [], sources: [], image: null, imgStart: null, streaming: true } : x)) } : c)));
    runGeneration(currentId, msg.id, userMsg.content, intent, prior, []);
  }

  function vote(msg, dir) { patchMsg(currentId, msg.id, { vote: msg.vote === dir ? null : dir }); }
  function stop() { if (abortRef.current) abortRef.current.abort(); }

  return (
    <div className="app" data-sb={sbOpen ? 'open' : 'closed'} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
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
                <p className="empty-sub">Just type — I’ll figure out if you want a chat, web research, a plan, or an image. Attach files or images, or use the mic.</p>
                <div className="suggests">
                  {SUGGESTS.map((s) => (<button key={s.t} onClick={() => send(s.t)}><b>{s.t}</b><span>{s.d}</span></button>))}
                </div>
              </div>
            </div>
          ) : messages.map((msg) => <Turn key={msg.id} msg={msg} onRegenerate={regenerate} onVote={vote} busy={busy} />)}
        </div>

        <div className="composer">
          <div className="col">
            {error && <div className="err">{error}</div>}
            {attachments.length > 0 && (
              <div className="att-row">
                {attachments.map((a) => (
                  <div key={a.id} className={`att ${a.kind}`}>
                    {a.kind === 'image' ? <img src={a.dataUrl} alt={a.name} /> : <span className="att-doc">📄 {a.name}</span>}
                    <button className="att-x" title="Remove" onClick={() => removeAtt(a.id)}>✕</button>
                  </div>
                ))}
              </div>
            )}
            <div className="inputwrap" onPaste={onPaste}>
              <div className="plus-wrap">
                <button className="tool" title="Mode" aria-label="Mode" onClick={() => setShowPlus((v) => !v)}><IcPlus /></button>
                {showPlus && (
                  <div className="plusmenu" onMouseLeave={() => setShowPlus(false)}>
                    {OVERRIDES.map((o) => (
                      <button key={o.id} className={override === o.id ? 'on' : ''} onClick={() => { setOverride(o.id); setShowPlus(false); }}>{o.label}{override === o.id ? ' ✓' : ''}</button>
                    ))}
                  </div>
                )}
              </div>
              <button className="tool" title="Attach file or image" aria-label="Attach" onClick={() => fileRef.current?.click()}><IcClip /></button>
              {micSupported && <button className={`tool${recording ? ' rec' : ''}`} title="Voice input" aria-label="Voice input" onClick={toggleMic}><IcMic /></button>}
              <input ref={fileRef} type="file" multiple hidden accept="image/*,.pdf,.txt,.md,.csv,.json,.docx" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
              <textarea ref={taRef} value={input} rows={1} placeholder={override === 'auto' ? 'Ask anything, or attach a file…' : `${INTENT_LABEL[override] || 'Chat'} mode — type here…`}
                onChange={(e) => { setInput(e.target.value); autoGrow(); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
              {busy ? <button className="send" onClick={stop} title="Stop" aria-label="Stop"><IcStop /></button>
                : <button className="send" onClick={() => send()} disabled={!input.trim() && attachments.length === 0} title="Send" aria-label="Send"><IcSend /></button>}
            </div>
            <p className="hint">
              {override !== 'auto' ? <span className="ov">Forced: {INTENT_LABEL[override] || 'Chat'} · </span> : null}
              Zara Pex can make mistakes · {remaining.toLocaleString()} tokens left today
            </p>
          </div>
        </div>
      </main>

      {showProfile && <ProfileModal profile={profile} onSave={saveProfile} onClose={() => setShowProfile(false)} used={usedToday} limit={DAILY_LIMIT} onClearAll={clearAll} />}
    </div>
  );
}

function Turn({ msg, onRegenerate, onVote, busy }) {
  if (msg.role === 'user') {
    return (
      <div className="turn user">
        <div className="col">
          <div className="ubub">
            {msg.atts && msg.atts.length > 0 && (
              <div className="ubub-atts">{msg.atts.map((a, i) => a.kind === 'image' && a.dataUrl ? <img key={i} src={a.dataUrl} alt={a.name} /> : <span key={i} className="att-doc">📄 {a.name}</span>)}</div>
            )}
            {msg.content && <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />}
            {msg.content && <div className="ucopy"><CopyIcon text={msg.content} /></div>}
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
            {msg.imgStart && !msg.image && <ImageProgress elapsed={msg.imgElapsed || 0} />}
            {msg.image && <div className="imgcard"><img src={msg.image} alt={msg.content || 'Generated image'} /><a className="dl" href={msg.image} download="zara-pex-image.png" target="_blank" rel="noopener noreferrer">Open / download</a></div>}
            {msg.deck && <DeckCard spec={msg.deck} outline={msg.outline} />}
            {msg.content && <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />}
            {msg.streaming && !msg.content && !msg.image && !msg.reason && !msg.imgStart && !msg.deck && <span className="cursor" />}
            {msg.sources && msg.sources.length > 0 && (
              <div className="sources"><strong>Sources</strong><ol>{msg.sources.map((s) => <li key={s.n}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.site || s.url}</a></li>)}</ol></div>
            )}
            {!msg.streaming && (msg.content || msg.image || msg.deck) && (
              <div className="actbar">
                {msg.content && <CopyIcon text={msg.content} />}
                {msg.content && <ReadAloud text={msg.content} />}
                <button className={`actbtn${msg.vote === 'up' ? ' on' : ''}`} title="Good response" aria-label="Good response" onClick={() => onVote(msg, 'up')}><IcUp /></button>
                <button className={`actbtn${msg.vote === 'down' ? ' on' : ''}`} title="Bad response" aria-label="Bad response" onClick={() => onVote(msg, 'down')}><IcDown /></button>
                <button className="actbtn" title="Regenerate" aria-label="Regenerate" disabled={busy} onClick={() => onRegenerate(msg)}><IcRefresh /></button>
                {msg.content && <span className="actsep" />}
                {msg.content && <ActExport text={msg.content} fmt="pdf" label="PDF" />}
                {msg.content && <ActExport text={msg.content} fmt="docx" label="DOCX" />}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ImageProgress({ elapsed }) {
  const est = 50; // typical flux-schnell seconds
  const pct = Math.min(95, Math.round((elapsed / est) * 100));
  const mm = String(Math.floor(elapsed / 60)); const ss = String(elapsed % 60).padStart(2, '0');
  return (
    <div className="imgprog">
      <div className="imgprog-head">🖼️ Generating image… <b>{pct}%</b> <span className="imgprog-t">{mm}:{ss}</span></div>
      <div className="imgprog-bar"><i style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

function DeckCard({ spec, outline }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const slides = (outline && outline.length ? outline : (spec.slides || []).map((s) => ({ layout: s.layout, title: s.title })));
  return (
    <div className="deckcard">
      <div className="deckcard-head">📊 <b>{spec.title}</b> · {slides.length} slides</div>
      <ol className="deckcard-list">{slides.map((s, i) => <li key={i}><span className="dl-badge">{s.layout}</span><span className="dl-title">{s.title || '—'}</span></li>)}</ol>
      {err && <div className="err">{err}</div>}
      <button className="deckcard-dl" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { await postDownload({ format: 'pptx', spec }, 'deck.pptx'); } catch (e) { setErr(e.message || 'Could not export.'); } finally { setBusy(false); } }}>{busy ? 'Preparing…' : '⬇ Download .pptx'}</button>
    </div>
  );
}

function ActExport({ text, fmt, label }) {
  const [b, setB] = useState(false);
  const title = (text.match(/^#\s+(.+)$/m) || [])[1] || String(text).replace(/[#*`>-]/g, '').trim().split('\n')[0].slice(0, 50) || 'Zara Pex';
  return (
    <button className="actbtn labeled" disabled={b} title={`Download ${label}`} aria-label={`Download ${label}`}
      onClick={async () => { setB(true); try { await postDownload({ format: fmt, markdown: text, title }, `zara-pex.${fmt}`); } catch {} finally { setB(false); } }}>
      <IcFile /><span className="actlabel">{b ? '…' : label}</span>
    </button>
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

function CopyIcon({ text }) {
  const [done, setDone] = useState(false);
  return (
    <button className={`actbtn${done ? ' on' : ''}`} title={done ? 'Copied' : 'Copy'} aria-label="Copy"
      onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400); } catch {} }}>
      {done ? <IcCheck /> : <IcCopy />}
    </button>
  );
}

function ReadAloud({ text }) {
  const [on, setOn] = useState(false);
  useEffect(() => () => { try { window.speechSynthesis.cancel(); } catch {} }, []);
  const toggle = () => {
    try {
      const synth = window.speechSynthesis;
      if (!synth) return;
      if (on) { synth.cancel(); setOn(false); return; }
      synth.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/[#*`>_~[\]()]/g, '').slice(0, 4000));
      u.onend = () => setOn(false); u.onerror = () => setOn(false);
      synth.speak(u); setOn(true);
    } catch { setOn(false); }
  };
  return <button className={`actbtn${on ? ' on' : ''}`} title={on ? 'Stop' : 'Read aloud'} aria-label="Read aloud" onClick={toggle}><IcSpeak /></button>;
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
          <small>{(limit - used).toLocaleString()} left · resets at midnight · images don’t count</small>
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
