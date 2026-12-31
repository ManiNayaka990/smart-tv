import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, Link, useNavigate, useLocation, useParams } from 'react-router-dom';
import { api, API, useData, keyName, move } from './lib';
import Admin from './Admin';
import './style.css';

const Card = ({ to, title, img, live }: any) => <Link className="card" to={to} data-id={to}>
  {img ? <img src={img} alt="" loading="lazy" /> : <div className="ph" />}<span>{live && <b className="live">LIVE </b>}{title}</span></Link>;
const movie = (m: any) => <Card key={m.id} to={`/watch/${m.id}`} title={m.title} img={m.thumb_key && `${API}/thumbs/${m.thumb_key}`} />;
const stream = (s: any) => <Card key={s.id} to={`/live/${s.id}`} title={s.title} img={s.thumbnail_url} live={s.status === 'live'} />;

function Browse({ kind }: { kind: 'home' | 'movies' | 'live' }) {
  const [q, setQ] = useState(''), [page, setPage] = useState(0);
  const m = useData(`/api/movies?q=${encodeURIComponent(q)}&page=${page}`), l = useData('/api/live'), c = useData('/api/continue');
  const ready = m.data && l.data && c.data, box = useRef<HTMLElement>(null);
  useEffect(() => { if (!ready) return; const id = sessionStorage[location.pathname];
    (box.current?.querySelector<HTMLElement>(`[data-id="${id}"]`) || box.current?.querySelector<HTMLElement>('a,input'))?.focus(); }, [ready, kind]);
  const row = (title: string, items: any[]) => items.length > 0 && <section><h2>{title}</h2><div className="row">{items}</div></section>;
  return <main ref={box} onFocus={e => { const id = (e.target as HTMLElement).dataset.id; if (id) sessionStorage[location.pathname] = id; }}>
    {(m.error || l.error) && <p role="alert">{m.error || l.error}</p>}
    {!ready ? <p>Loading…</p> : <>
      {kind === 'movies' && <input placeholder="Search movies" value={q} onChange={e => { setQ(e.target.value); setPage(0); }} />}
      {kind === 'home' && row('Continue watching', c.data.map(movie))}
      {kind !== 'movies' && row('Live and upcoming', l.data.map(stream))}
      {kind !== 'live' && row(kind === 'home' ? 'Recently added' : 'Movies', m.data.map(movie))}
      {kind === 'movies' && <div>{page > 0 && <button onClick={() => setPage(page - 1)}>Previous page</button>}{m.data.length === 24 && <button onClick={() => setPage(page + 1)}>Next page</button>}</div>}
      {!m.data.length && !l.data.length && <p>Nothing here yet. An admin can add movies and streams from Admin.</p>}
    </>}</main>;
}

function Player({ live }: { live?: boolean }) {
  const { id } = useParams(), nav = useNavigate(), v = useRef<HTMLVideoElement>(null);
  const [item, setItem] = useState<any>(), [msg, setMsg] = useState('Loading…'), [show, setShow] = useState(true), [t, setT] = useState([0, 0]), [n, setN] = useState(0);
  const external = item?.stream_type === 'external';
  useEffect(() => { (live ? api('/api/live').then(a => a.find((s: any) => s.id === id)) : api(`/api/movies/${id}/play`))
    .then(x => x ? setItem(x) : setMsg('This stream is not available.'), e => setMsg(e.message)); }, [id, n]);
  useEffect(() => {
    const el = v.current; if (!item || !el) return;
    let clean = () => {}, gone = false;
    const src = live ? item.stream_url : item.url;
    el.focus();
    if (item.stream_type === 'hls' && !el.canPlayType('application/vnd.apple.mpegurl'))
      import('hls.js').then(({ default: Hls }) => { if (gone) return; if (!Hls.isSupported()) return setMsg('This browser cannot play HLS.');
        const h = new Hls(); h.loadSource(src); h.attachMedia(el); h.on(Hls.Events.ERROR, (_, d) => d.fatal && setMsg('Stream lost. Choose Retry.')); clean = () => h.destroy(); });
    else if (item.stream_type === 'dash')
      import('shaka-player').then(async (mod: any) => { if (gone) return; const p = new mod.default.Player(); clean = () => p.destroy();
        await p.attach(el); await p.load(src); }).catch(() => setMsg('This browser cannot play the stream.'));
    else el.src = src;
    const save = () => { if (!live && el.currentTime > 5) api(`/api/movies/${id}/progress`, 'PUT', { position: el.currentTime, duration: el.duration || 0 }).catch(() => {}); };
    const timer = setInterval(() => !el.paused && save(), 15000);
    return () => { gone = true; save(); clearInterval(timer); clean(); el.removeAttribute('src'); el.load(); };
  }, [item]);
  const toggle = () => { const el = v.current!; el.paused ? el.play().catch(() => {}) : el.pause(); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = keyName(e), el = v.current, onVideo = document.activeElement === el;
      if (k === 'MediaPlayPause' || (k === ' ' && onVideo)) { e.preventDefault(); if (el) toggle(); }
      else if (k === 'ContextMenu') { setShow(true); document.querySelector<HTMLElement>('.bar button')?.focus(); }
      else if (!onVideo || !el) return;
      else if (k === 'Enter') { e.preventDefault(); if (!e.repeat) setShow(s => !s); }
      else if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); if (!live) el.currentTime += k === 'ArrowLeft' ? -10 : 10; setShow(true); }
      else if (k === 'ArrowUp') { e.preventDefault(); el.volume = Math.min(1, el.volume + 0.1); }
      else if (k === 'ArrowDown') { e.preventDefault(); setShow(true); setTimeout(() => document.querySelector<HTMLElement>('.bar button')?.focus()); }
      e.stopPropagation();
    };
    window.addEventListener('keydown', key, true); return () => window.removeEventListener('keydown', key, true);
  }, [live]);
  const time = (s: number) => new Date((s || 0) * 1000).toISOString().slice(11, 19);
  return <div className="player">
    {external ? <iframe src={item.stream_url} title={item.title} allow="fullscreen; autoplay" sandbox="allow-scripts allow-same-origin allow-presentation" />
      : <video ref={v} tabIndex={0} autoPlay playsInline onLoadedMetadata={() => { if (!live && item.position) v.current!.currentTime = item.position; }}
        onWaiting={() => setMsg('Buffering…')} onPlaying={() => setMsg('')} onError={() => item && setMsg('Cannot play this video. Retry, or check the format.')}
        onTimeUpdate={() => setT([v.current!.currentTime, v.current!.duration])} />}
    {(show || external) && <div className="bar">
      {!external && <div role="status">{msg}</div>}
      {!external && (live ? <b className="live">LIVE</b> : <><progress value={t[0]} max={t[1] || 1} /><div>{time(t[0])} / {time(t[1])}</div></>)}
      <button onClick={() => nav(-1)} autoFocus={external}>Back</button>
      {external ? <a href={item.stream_url} rel="noreferrer">Open in the provider's page</a> : <>
        <button onClick={toggle}>Play or pause</button>
        <button onClick={() => { v.current!.muted = !v.current!.muted; }}>Mute or unmute</button>
        {!live && <button onClick={() => { const el = v.current!; el.playbackRate = el.playbackRate >= 2 ? 1 : el.playbackRate + 0.25; setMsg(`Speed ${el.playbackRate}x`); }}>Speed</button>}
        <button onClick={() => v.current!.parentElement!.requestFullscreen?.()}>Fullscreen</button>
        <button onClick={() => { setMsg('Loading…'); setItem(undefined); setN(n + 1); }}>Retry</button></>}
    </div>}
  </div>;
}

function Remote() {
  const [log, set] = useState<string[]>([]);
  useEffect(() => { const k = (e: KeyboardEvent) => set(l => [`key=${e.key} code=${e.code} keyCode=${e.keyCode} read as ${keyName(e)}`, ...l].slice(0, 12));
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  return <main><h2>Press buttons on your remote</h2>{log.map((l, i) => <p key={i}>{l}</p>)}</main>;
}

function App() {
  const nav = useNavigate(), path = useLocation().pathname;
  const [role, setRole] = useState<string>(localStorage.role || ''), [error, setError] = useState('');
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = keyName(e), el = e.target as HTMLInputElement, typing = el.tagName === 'INPUT' && el.type !== 'file';
      if (k === 'Back' || (k === 'Backspace' && !typing)) { e.preventDefault(); if (!e.repeat && location.pathname !== '/') nav(-1); }
      else if (k.startsWith('Arrow') && !(typing && (k === 'ArrowLeft' || k === 'ArrowRight'))) { e.preventDefault(); move(k); }
      else if (k === 'Enter' && e.repeat) e.preventDefault();
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [nav]);
  if (!role) return <main><h2>Sign in</h2><form onSubmit={async e => { e.preventDefault(); const f = new FormData(e.currentTarget);
      try { const r = await api('/login', 'POST', Object.fromEntries(f)); localStorage.token = r.token; localStorage.role = r.role; setRole(r.role); } catch (x: any) { setError(x.message); } }}>
    <input name="email" type="email" placeholder="Email" autoFocus required /><input name="password" type="password" placeholder="Password" required /><button>Sign in</button></form><p role="alert">{error}</p></main>;
  return <>{!/^\/(watch|live)\//.test(path) && <nav><Link to="/">Home</Link><Link to="/movies">Movies</Link><Link to="/live">Live TV</Link>
      {role === 'admin' && <Link to="/admin">Admin</Link>}<Link to="/remote">Remote test</Link><button onClick={() => { localStorage.clear(); setRole(''); }}>Sign out</button></nav>}
    <Routes><Route path="/" element={<Browse key="h" kind="home" />} /><Route path="/movies" element={<Browse key="m" kind="movies" />} /><Route path="/live" element={<Browse key="l" kind="live" />} />
      <Route path="/watch/:id" element={<Player />} /><Route path="/live/:id" element={<Player live />} />
      <Route path="/admin" element={<Admin />} /><Route path="/remote" element={<Remote />} /></Routes></>;
}
createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>);
