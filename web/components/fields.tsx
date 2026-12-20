'use client';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { api, blank, day, download, type Field, fieldOf, Icon, rupees, size, useApi, useApp, when, type Rec } from './lib';

export function Stage({ entity, value }: { entity: string; value: string | null }) {
  const { boot } = useApp(), s = boot.entities[entity]?.states.find(x => x.key === value);
  return s ? <span className={`stage ${s.final ? 'final' : ''}`}>{s.label}</span> : null;
}
export function FileButton({ id, info }: { id: string; info?: { name: string; size: number } }) {
  const { toast } = useApp();
  return <button className="filelink" onClick={e => { e.preventDefault(); e.stopPropagation(); download(id).catch(x => toast(x.message, true)); }}><Icon name="down" /><span>{info?.name ?? 'Download'}{info && <small> {size(info.size)}</small>}</span></button>;
}
/** Draws any value from its field definition. */
export function Value({ rec, field, plain }: { rec: Rec; field: string; plain?: boolean }) {
  const { boot } = useApp();
  if (field === '_state') return <Stage entity={rec.entity} value={rec.state} />;
  const f = fieldOf(boot, rec.entity, field), v = rec.data[field];
  if (!f) return null;
  if (f.type === 'bool') return <>{v ? 'Yes' : 'No'}</>;
  if (blank(v)) return <span className="none">—</span>;
  switch (f.type === 'computed' ? f.result ?? 'number' : f.type) {
    case 'money': return <span className="num">{rupees(v)}</span>;
    case 'number': return <span className="num">{v}</span>;
    case 'date': return <time dateTime={v} className={v === boot.today ? 'marked' : ''}>{day(v, boot.lang)}</time>;
    case 'datetime': return <time dateTime={v}>{when(v, boot.lang)}</time>;
    case 'enum': return <>{boot.enums[f.enum!]?.find(o => o.value === v)?.label ?? v}</>;
    case 'multienum': return <>{v.map((x: string) => boot.enums[f.enum!]?.find(o => o.value === x)?.label ?? x).join(', ')}</>;
    case 'user': return <>{rec.refs[field] ?? 'Former colleague'}</>;
    case 'link': return plain || !boot.entities[f.to!] || boot.audience === 'client' ? <>{rec.refs[field] ?? '—'}</> : <Link href={`/r/${f.to}/${v}`} onClick={e => e.stopPropagation()}>{rec.refs[field] ?? 'Open'}</Link>;
    case 'file': return <FileButton id={v} info={rec.refs[field]} />;
    case 'longtext': return <span className="long">{v}</span>;
    default: return <>{v}</>;
  }
}

/** "Court hall 6" rather than a bare "6". */
export function Named({ rec, k }: { rec: Rec; k: string }) { const { boot } = useApp(), bare = /^[\w-]{1,4}$/.test(String(rec.data[k] ?? '')) && typeof rec.data[k] !== 'boolean', f = fieldOf(boot, rec.entity, k); return <>{bare && f && ['text', 'number'].includes(f.type) ? `${f.label.toLowerCase()} ` : ''}<Value rec={rec} field={k} plain /></>; }

function LinkPicker({ id, to, value, label, onChange, invalid }: { id: string; to: string; value: string | null; label?: string; onChange: (v: string | null, title?: string) => void; invalid: boolean }) {
  const { boot } = useApp();
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [at, setAt] = useState(0), [title, setTitle] = useState(label ?? ''), timer = useRef<any>(null), [find, setFind] = useState('');
  const { data, error } = useApi<{ rows: Rec[] }>(open ? `/records/${to}?limit=8&q=${encodeURIComponent(find)}` : null);
  useEffect(() => { if (value && !label && !title) api<Rec>(`/records/${to}/${value}`).then(r => setTitle(r.title)).catch(() => {}); }, [value, to, label, title]);
  const up = boot.entities[to]?.fields.find(f => f.type === 'link')?.key;
  const rows = data?.rows ?? [], choose = (r: Rec) => { setTitle(r.title); onChange(r.id, r.title); setOpen(false); setQ(''); setFind(''); };
  return <div className="picker" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setQ(''); setFind(''); } }}>
    <input id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-invalid={invalid} aria-activedescendant={open && rows[at] ? `${id}-${at}` : undefined} autoComplete="off" placeholder={`Search ${boot.entities[to]?.plural.toLowerCase() ?? ''}`}
      value={open ? q : value ? title : ''} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
      onChange={e => { setQ(e.target.value); setAt(0); setOpen(true); clearTimeout(timer.current); const v = e.target.value; timer.current = setTimeout(() => setFind(v), 200); }}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt(Math.min(at + 1, rows.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)); } else if (e.key === 'Enter' && open) { e.preventDefault(); if (rows[at]) choose(rows[at]); } else if (e.key === 'Escape') setOpen(false); }} />
    {value && !open && <button type="button" className="clear" aria-label="Clear" onClick={() => { onChange(null); setTitle(''); }}><Icon name="close" /></button>}
    {open && <ul id={`${id}-list`} role="listbox">{error ? <li className="hint">{error}</li> : !data ? <li className="hint">Searching…</li> : !rows.length ? <li className="hint">No match</li>
      : rows.map((r, i) => <li key={r.id} id={`${id}-${i}`} role="option" aria-selected={i === at} onMouseDown={e => { e.preventDefault(); choose(r); }}>{r.title}{up && r.refs[up] && <small>{r.refs[up]}</small>}</li>)}</ul>}
  </div>;
}
let people: Promise<{ id: string; name: string }[]> | null = null;
export const forgetPeople = () => { people = null; };
function usePeople() { const [p, set] = useState<{ id: string; name: string }[]>([]); useEffect(() => { (people ??= api('/people')).then(set).catch(() => { people = null; }); }, []); return p; }
function UserSelect({ id, value, onChange, invalid }: { id: string; value: string | null; onChange: (v: string | null) => void; invalid: boolean }) {
  const list = usePeople();
  return <select id={id} aria-invalid={invalid} value={value ?? ''} onChange={e => onChange(e.target.value || null)}><option value="">Choose a person</option>{list.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
}
export { usePeople };
function FileInput({ id, value, name, onChange, invalid }: { id: string; value: string | null; name?: string; onChange: (v: string | null, name?: string) => void; invalid: boolean }) {
  const [busy, setBusy] = useState(false), [label, setLabel] = useState(name ?? ''), [err, setErr] = useState('');
  return <div className="upload"><label htmlFor={id} className="btn">{busy ? 'Uploading…' : value ? 'Replace file' : 'Choose file'}</label>
    <input id={id} type="file" className="sr" aria-invalid={invalid} disabled={busy} accept=".pdf,.docx,.doc,.xlsx,.jpg,.jpeg,.png,.txt" onChange={async e => {
      const f = e.target.files?.[0]; if (!f) return; setBusy(true); setErr('');
      try { const b = new FormData(); b.set('file', f); const r = await api('/files', 'POST', b); setLabel(r.name); onChange(r.id, r.name.replace(/\.\w+$/, '')); } catch (x: any) { setErr(x.message); } finally { setBusy(false); e.target.value = ''; }
    }} /><span>{label || 'PDF, Word, Excel, image or text, up to 25 MB'}</span>{err && <p className="err" role="alert">{err}</p>}</div>;
}
export function Input({ field: f, value, refLabel, required, error, onChange }: { field: Field; value: any; refLabel?: any; required: boolean; error?: string; onChange: (v: any, title?: string) => void }) {
  const { boot } = useApp(), uid = useId().replace(/:/g, ''), id = `${f.key}-${uid}`, bad = !!error;
  const common = { id, 'aria-invalid': bad, 'aria-describedby': error || f.help ? `${id}-help` : undefined, value: value ?? '', onChange: (e: any) => onChange(e.target.value) };
  let control;
  switch (f.type) {
    case 'longtext': control = <textarea rows={4} {...common} />; break;
    case 'number': control = <input type="text" inputMode="decimal" {...common} />; break;
    case 'money': control = <div className="money"><span aria-hidden="true">₹</span><input type="text" inputMode="decimal" {...common} /></div>; break;
    case 'date': control = <input type="date" {...common} />; break;
    case 'datetime': control = <input type="datetime-local" {...common} value={value ? new Date(Date.parse(value) - new Date(value).getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : ''} onChange={e => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)} />; break;
    case 'enum': control = <select {...common}><option value="">Choose</option>{boot.enums[f.enum!]?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>; break;
    case 'multienum': control = <div className="checks" id={id}>{boot.enums[f.enum!]?.map(o => <label key={o.value}><input type="checkbox" checked={(value ?? []).includes(o.value)} onChange={e => onChange(e.target.checked ? [...value ?? [], o.value] : value.filter((x: string) => x !== o.value))} />{o.label}</label>)}</div>; break;
    case 'bool': return <div className="field wide"><label className="tick"><input type="checkbox" id={id} checked={!!value} onChange={e => onChange(e.target.checked)} />{f.label}</label>{f.help && <p className="help">{f.help}</p>}{error && <p className="err">{error}</p>}</div>;
    case 'user': control = <UserSelect id={id} value={value} onChange={onChange} invalid={bad} />; break;
    case 'link': control = <LinkPicker id={id} to={f.to!} value={value} label={refLabel} onChange={onChange} invalid={bad} />; break;
    case 'file': control = <FileInput id={id} value={value} name={refLabel?.name} onChange={onChange} invalid={bad} />; break;
    default: control = <input type="text" autoComplete="off" {...common} />;
  }
  return <div className={`field ${f.type === 'longtext' || f.type === 'file' ? 'wide' : ''}`}><label htmlFor={id}>{f.label}{!required && <small> Optional</small>}</label>{control}{(error || f.help) && <p id={`${id}-help`} className={error ? 'err' : 'help'}>{error ?? f.help}</p>}</div>;
}

export function LangSelect() {
  const { boot, reload, toast } = useApp(), names: Record<string, string> = { en: 'English', kn: 'ಕನ್ನಡ', hi: 'हिन्दी', ta: 'தமிழ்', te: 'తెలుగు' };
  if (boot.languages.length < 2) return null;
  return <label>Language<select value={boot.lang} onChange={e => api('/me', 'PATCH', { lang: e.target.value }).then(reload, x => toast(x.message, true))}>{boot.languages.map(l => <option key={l} value={l} lang={l}>{names[l] ?? l}</option>)}</select></label>;
}
