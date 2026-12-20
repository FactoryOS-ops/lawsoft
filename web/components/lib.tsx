'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export interface Field { key: string; label: string; type: string; result?: string; enum?: string; to?: string; help?: string; required?: boolean; required_when?: any; required_unless?: any; default?: any; create?: boolean; edit?: boolean }
export interface Entity { label: string; plural: string; icon?: string; links?: { label: string; url: string }[]; can_create: boolean; can_export: boolean; portal_login?: boolean; fields: Field[]; states: { key: string; label: string; final: boolean }[] }
export interface Boot {
  version: string; audience: 'staff' | 'client'; admin: boolean; today: string; lang: string; languages: string[]; firm: { name: string; staging: boolean }; firms: { id: string; name: string }[]; firm_id: string;
  me: { id: string; name: string; email: string; roles: string[] }; unread: number; entities: Record<string, Entity>; enums: Record<string, { value: string; label: string }[]>; labels: Record<string, string>;
  views: Record<string, any>; templates: { key: string; label: string; entity: string; output: string[] }[]; reports: { key: string; label: string }[]; roles: { key: string; label: string }[];
}
export interface Rec { id: string; entity: string; title: string; state: string | null; rev: number; created_at: string; updated_at: string; data: Record<string, any>; refs: Record<string, any>; can?: { edit: boolean; delete: boolean }; moves?: { to: string; label?: string; require: string[] }[] }

export class ApiError extends Error { constructor(public status: number, message: string, public fields: Record<string, string> = {}) { super(message); } }
let seenVersion = ''; const VERSION = 'lawsoft:version', SIGNED_OUT = 'lawsoft:signed-out';
export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  let res: Response;
  try { res = await fetch('/api' + path, { method, headers: { 'x-lawsoft': '1', ...(body && !form ? { 'content-type': 'application/json' } : {}) }, body: body ? form ? body : JSON.stringify(body) : undefined }); }
  catch { throw new ApiError(0, 'Could not reach LawSoft. Check your connection and try again.'); }
  const v = res.headers.get('x-config-version');
  if (v && path !== '/bootstrap' && seenVersion && v !== seenVersion) window.dispatchEvent(new Event(VERSION)); // configuration was published: redraw
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(SIGNED_OUT)); throw new ApiError(res.status, out.error ?? 'Something went wrong. Try again.', out.fields); }
  if (path === '/bootstrap') seenVersion = out.version;
  return out;
}
export function useBoot() {
  const [boot, set] = useState<Boot | null>(null), [error, setError] = useState<ApiError | null>(null);
  const load = useCallback(() => api<Boot>('/bootstrap').then(b => { set(b); setError(null); document.documentElement.lang = b.lang; }).catch((e: ApiError) => setError(old => e.status === 401 || !old ? e : old)), []);
  useEffect(() => {
    load();
    const out = () => { seenVersion = ''; set(null); setError(new ApiError(401, 'Please sign in')); };
    const focus = () => { if (seenVersion) load(); }; // only while signed in
    window.addEventListener(VERSION, load); window.addEventListener('focus', focus); window.addEventListener(SIGNED_OUT, out);
    return () => { window.removeEventListener(VERSION, load); window.removeEventListener('focus', focus); window.removeEventListener(SIGNED_OUT, out); };
  }, [load]);
  return { boot, error, load };
}
export const Ctx = createContext<{ boot: Boot; reload: () => void; toast: (m: string, bad?: boolean) => void }>(null!);
export const useApp = () => { const c = useContext(Ctx), b = c.boot; return { ...c, t: (k: string, fallback: string) => b.labels[`ui.${k}`] ?? fallback }; };

export function useApi<T = any>(path: string | null) {
  const [state, set] = useState<{ path: string | null; data?: T; error?: string }>({ path: null }), latest = useRef(path);
  latest.current = path;
  const load = useCallback(() => path === null ? Promise.resolve() : api<T>(path).then(data => { if (latest.current === path) set({ path, data }); }, e => { if (latest.current === path) set({ path, error: e.message }); }), [path]);
  useEffect(() => { load(); }, [load]);
  const now = state.path === path;
  return { data: now ? state.data : undefined, stale: state.data, error: now ? state.error : undefined, loading: !now, reload: load };
}

// ---------------------------------------------------------------- showing values
export const rupees = (n: number) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const loc = (lang: string) => lang === 'kn' ? 'kn-IN' : 'en-GB';
export const day = (d: string, lang = 'en', o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(d + 'T00:00:00Z').toLocaleDateString(loc(lang), { ...o, timeZone: 'UTC' });
export const when = (iso: string, lang = 'en') => new Date(iso).toLocaleString(loc(lang), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
export const plusDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const gap = (d: string, today: string) => Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
export function relative(d: string, today: string) { const n = gap(d, today); return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : n > 1 && n < 15 ? `In ${n} days` : n < -1 && n > -15 ? `${-n} days ago` : ''; }
export const blank = (v: any) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
export const fieldOf = (b: Boot, e: string, k: string) => b.entities[e]?.fields.find(f => f.key === k);
export const size = (n: number) => n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`;
export function met(c: any, data: Record<string, any>, state: string | null) {
  const v = c.field === '_state' ? state : data[c.field];
  return c.op === 'eq' ? (typeof c.value === 'boolean' ? !!v === c.value : v === c.value) : c.op === 'ne' ? v !== c.value : c.op === 'in' ? c.value.includes(v) : c.op === 'not_in' ? !c.value.includes(v) : c.op === 'empty' ? blank(v) : c.op === 'not_empty' ? !blank(v) : false;
}
export const isRequired = (f: Field, data: Record<string, any>, state: string | null) => !!f.required || !!(f.required_when && met(f.required_when, data, state)) || !!(f.required_unless && !met(f.required_unless, data, state));
export async function download(fileId: string) { const { url } = await api(`/files/${fileId}/link`); window.location.assign(url); }

const ICONS: Record<string, string> = {
  home: 'M4 11 12 4l8 7v9h-5v-6H9v6H4z', diary: 'M5 5h14v15H5zM5 9.5h14M9 3v4M15 3v4', file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6', person: 'M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20c.6-4 3.3-6 7-6s6.400 2 7 6',
  check: 'M4 12.500l5 5L20 6.500', paper: 'M7 3h10v18H7zM10 8h4M10 12h4', rupee: 'M7 4h10M7 8.500h10M7 4h3c6 0 6 9 0 9H7l7 7', chart: 'M5 20V11M12 20V4M19 20v-6', gavel: 'M13 4l6 6M10 7l6 6M14.500 8.500 5 18', note: 'M5 4h14v11l-5 5H5zM14 20v-5h5',
  bell: 'M6 17h12l-1.500-2.500V10a4.500 4.500 0 0 0-9 0v4.500zM10 20h4', menu: 'M4 7h16M4 12h16M4 17h16', plus: 'M12 5v14M5 12h14', search: 'M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.500 15.500 21 21', down: 'M12 4v11M7 10.500l5 5 5-5M5 20h14', left: 'M14.500 5l-7 7 7 7', right: 'M9.500 5l7 7-7 7', close: 'M6 6l12 12M18 6 6 18', team: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c.5-3.500 2.700-5 6-5s5.500 1.500 6 5M16 5.500a3 3 0 0 1 0 5.500M17.500 14.200c2 .6 3.200 2.200 3.500 4.800', shield: 'M12 3l7 3v6c0 4.500-3 7.500-7 9-4-1.500-7-4.500-7-9V6z',
};
export const Icon = ({ name = 'file' }: { name?: string }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name] ?? ICONS.file} /></svg>;
