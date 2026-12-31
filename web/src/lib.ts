import { useEffect, useState } from 'react';
export const API: string = import.meta.env.VITE_API;
export async function api(path: string, method = 'GET', body?: unknown) {
  const r = await fetch(API + path, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { authorization: `Bearer ${localStorage.token}`, 'content-type': 'application/json' } });
  if (r.status === 401 && path !== '/login') { localStorage.clear(); location.assign('/'); }
  const data = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || 'Request failed');
  return data;
}
export function useData(path: string) {
  const [data, set] = useState<any>(), [error, setError] = useState(''), [n, setN] = useState(0);
  useEffect(() => { let on = true; api(path).then(d => on && set(d), e => on && setError(e.message)); return () => { on = false; }; }, [path, n]);
  return { data, error, reload: () => setN(n + 1) };
}
const KEYS: Record<number, string> = { 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 13: 'Enter', 27: 'Back', 461: 'Back', 10009: 'Back', 415: 'MediaPlayPause', 19: 'MediaPlayPause', 10252: 'MediaPlayPause', 179: 'MediaPlayPause', 82: 'ContextMenu' };
export const keyName = (e: KeyboardEvent) => e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack' ? 'Back' : e.key.startsWith('Arrow') || e.key === 'Enter' ? e.key : KEYS[e.keyCode] || e.key;
// Move focus to the nearest item in the arrow's direction.
export function move(dir: string) {
  const all = Array.from(document.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input,select'));
  const cur = document.activeElement as HTMLElement;
  if (!all.includes(cur)) return all[0]?.focus();
  const a = cur.getBoundingClientRect(), horizontal = dir === 'ArrowLeft' || dir === 'ArrowRight', sign = dir === 'ArrowRight' || dir === 'ArrowDown' ? 1 : -1;
  let best: HTMLElement | undefined, score = Infinity;
  for (const el of all) {
    const b = el.getBoundingClientRect();
    const dx = b.left + b.width / 2 - a.left - a.width / 2, dy = b.top + b.height / 2 - a.top - a.height / 2;
    const main = (horizontal ? dx : dy) * sign, side = Math.abs(horizontal ? dy : dx);
    if (el === cur || main <= 5 || (horizontal && side > a.height / 2)) continue;
    if (main + side * 2 < score) { score = main + side * 2; best = el; }
  }
  best?.focus(); best?.scrollIntoView({ block: 'nearest' });
}
