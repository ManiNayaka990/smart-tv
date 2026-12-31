import { useRef, useState } from 'react';
import { api, useData } from './lib';
export default function Admin() {
  const s = useData('/api/admin/storage'), p = useData('/api/admin/uploads'), l = useData('/api/admin/live');
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false), [progress, setProgress] = useState(0), stop = useRef<() => void>(() => {});
  const reload = () => { s.reload(); p.reload(); l.reload(); };
  const run = (f: () => Promise<unknown>) => f().then(reload, e => { setMsg(e.message); reload(); });
  async function upload(file: File, title: string, resume?: string) {
    let cancelled = false; setBusy(true); setProgress(0); setMsg('Preparing secure Backblaze B2 upload…');
    try {
      let id = resume, done: number[] = [], partSize = 0;
      if (id) { const r = await api(`/api/admin/uploads/${id}`); if (r.size !== file.size) throw new Error('Pick the same file to resume'); ({ done, partSize } = r); }
      else ({ id, partSize } = await api('/api/admin/uploads', 'POST', { title, size: file.size, type: file.type }));
      stop.current = () => { cancelled = true; };
      const count = Math.ceil(file.size / partSize);
      let completed = done.length;
      setProgress(Math.round(completed / count * 100));
      for (let n = 1; n <= count; n++) {
        if (done.includes(n)) continue;
        for (let tries = 1; ; tries++) {
          if (cancelled) throw new Error('Paused. Resume or discard it under Unfinished uploads.');
          try {
            const { url } = await api(`/api/admin/uploads/${id}/parts/${n}`);
            const r = await fetch(url, { method: 'PUT', body: file.slice((n - 1) * partSize, n * partSize) });
            if (!r.ok) throw new Error(`Part ${n} failed`);
            break;
          } catch (e) { if (tries === 3) throw e; }
        }
        completed++;
        setProgress(Math.round(completed / count * 100));
        setMsg(`Uploading to Backblaze B2: part ${n} of ${count}`);
      }
      await api(`/api/admin/uploads/${id}/complete`, 'POST');
      setProgress(100);
      setMsg('Upload complete in Backblaze B2. Publish it below.');
    } finally { setBusy(false); }
  }
  const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`;
  return <main>
    <h2>Upload a movie</h2>
    {s.data && <p>{gb(s.data.used)} used, {gb(s.data.remaining)} available of 10 GB movie quota ({gb(s.data.reserved)} reserved). Files are stored in Backblaze B2.</p>}
    <form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); run(() => upload(f.get('file') as File, String(f.get('title')))); }}>
      <input name="title" placeholder="Title" required /><input name="file" type="file" accept="video/mp4,video/webm" required /><button disabled={busy}>Upload</button>
      {busy && <button type="button" onClick={() => stop.current()}>Pause</button>}
    </form>{busy && <progress aria-label="Upload progress" max={100} value={progress} />}<p role="status">{msg}</p>
    {p.data?.length > 0 && <><h2>Unfinished uploads</h2>{p.data.map((r: any) => <div key={r.id}>{r.title}
      <input type="file" aria-label={`Resume ${r.title}`} disabled={busy} onChange={e => e.target.files?.[0] && run(() => upload(e.target.files![0], r.title, r.id))} />
      <button disabled={busy} onClick={() => run(() => api(`/api/admin/uploads/${r.id}`, 'DELETE'))}>Discard</button></div>)}</>}
    <h2>Movies</h2>
    {s.data?.movies.map((m: any) => <div key={m.id}>{m.title} ({gb(m.file_size)})
      <button onClick={() => run(() => api(`/api/admin/movies/${m.id}`, 'PATCH', { is_published: !m.is_published }))}>{m.is_published ? 'Unpublish' : 'Publish'}</button>
      <button onClick={e => { const b = e.currentTarget; if (b.textContent === 'Delete') b.textContent = 'Press again to delete'; else run(() => api(`/api/admin/movies/${m.id}`, 'DELETE')); }}>Delete</button></div>)}
    <h2>Add a live stream</h2>
    <form onSubmit={e => { e.preventDefault(); const form = e.currentTarget; run(async () => { await api('/api/admin/live', 'POST', Object.fromEntries(new FormData(form))); form.reset(); }); }}>
      <input name="title" placeholder="Title" required /><input name="stream_url" type="url" placeholder="Stream URL" required />
      <select name="stream_type"><option value="hls">HLS</option><option value="dash">DASH</option><option value="direct">Direct video</option><option value="external">External page</option></select>
      <select name="status"><option value="live">Live now</option><option value="upcoming">Upcoming</option></select><button>Add stream</button>
    </form>
    {l.data?.map((x: any) => <div key={x.id}>{x.title} ({x.status})<button onClick={() => run(() => api(`/api/admin/live/${x.id}`, 'DELETE'))}>Delete</button></div>)}
  </main>;
}
