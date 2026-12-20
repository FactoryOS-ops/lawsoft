'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { forgetPeople, Input, Named, Stage, usePeople, Value } from './fields';
import { api, ApiError, blank, type Boot, day, type Field, fieldOf, gap, Icon, isRequired, met, plusDays, type Rec, relative, rupees, useApi, useApp, when } from './lib';

const Wait = ({ error, retry }: { error?: string; retry?: () => void }) => error ? <div className="empty"><p role="alert">{error}</p>{retry && <button className="btn" onClick={retry}>Try again</button>}</div> : <p className="muted pad" aria-busy="true">Loading…</p>;
const colLabel = (b: Boot, e: string, k: string) => k === '_state' ? 'Stage' : fieldOf(b, e, k)?.label ?? k;
const columnsOf = (b: Boot, e: string, cols: string[]) => cols.filter(k => k === '_state' ? b.entities[e].states.length : fieldOf(b, e, k));
const numeric = (b: Boot, e: string, k: string) => { const f = fieldOf(b, e, k); return f && ['money', 'number', 'computed'].includes(f.type) ? 'r' : ''; };

/** The one table used everywhere. On a phone each row becomes a card. */
export function Table({ entity, rows, columns, title = true }: { entity: string; rows: Rec[]; columns: string[]; title?: boolean }) {
  const { boot } = useApp(), router = useRouter(), cols = columnsOf(boot, entity, columns), phone: string[] | undefined = boot.views[`${entity}.list`]?.mobile;
  return <table className="list"><thead><tr>{title && <th scope="col">{boot.entities[entity].label}</th>}{cols.map(k => <th key={k} scope="col" className={numeric(boot, entity, k)}>{colLabel(boot, entity, k)}</th>)}</tr></thead>
    <tbody>{rows.map(r => <tr key={r.id} onClick={e => { if (!(e.target as HTMLElement).closest('a,button') && !window.getSelection()?.toString()) router.push(`/r/${entity}/${r.id}`); }}>
      {title && <th scope="row"><Link href={`/r/${entity}/${r.id}`}>{r.title}</Link></th>}{cols.map(k => <td key={k} data-label={colLabel(boot, entity, k)} className={`${numeric(boot, entity, k)} ${phone && !phone.includes(k) ? 'big-only' : ''}`}><Value rec={r} field={k} /></td>)}</tr>)}</tbody></table>;
}

// ---------------------------------------------------------------- today
export function Dashboard() {
  const { boot } = useApp(), { data, error, reload } = useApi<{ tiles: any[] }>('/dashboard');
  return <><div className="head"><h1>{day(boot.today, boot.lang, { weekday: 'long', day: 'numeric', month: 'long' })}</h1><New /></div>
    {!data ? <Wait error={error} retry={reload} /> : <div className="tiles">{[true, false].map(wide => <div key={String(wide)}>{data.tiles.filter(t => !!t.wide === wide).map((t, i) => <section key={t.report} className={`tile ${wide && i === 0 ? 'lead' : ''} ${t.alert && t.count ? 'alert' : ''}`}>
      <h2><Link href={`/reports/${t.report}`}>{t.label}</Link>{t.show === 'list' && t.count > 0 && <span className="count">{t.count}</span>}</h2>
      {t.show === 'bars' ? <Bars tile={t} /> : t.rows.length ? <><Rows rows={t.rows} columns={t.columns} />{t.count > t.rows.length && <Link className="more" href={`/reports/${t.report}`}>See all {t.count}</Link>}</> : <p className="muted">{t.empty ?? 'Nothing here'}</p>}
    </section>)}</div>)}</div>}</>;
}
function Rows({ rows, columns }: { rows: Rec[]; columns: string[] }) {
  const { boot } = useApp(), [lead, ...rest] = columnsOf(boot, rows[0].entity, columns);
  return <ul className="rows">{rows.map(r => { const link = rest.find(k => fieldOf(boot, r.entity, k)?.type === 'link' && r.refs[k]); const main = link && boot.entities[r.entity].fields[0].key === link ? r.refs[link] : r.title;
    return <li key={r.id}><Link href={`/r/${r.entity}/${r.id}`}><span className="lead"><Value rec={r} field={lead} plain /></span><span className="what"><b>{main}</b><small>{rest.filter(k => !(k === link && main === r.refs[k]) && !blank(k === '_state' ? r.state : r.data[k])).map((k, i) => <span key={k}>{i > 0 && ', '}<Named rec={r} k={k} /></span>)}</small></span></Link></li>; })}</ul>;
}
function Bars({ tile }: { tile: any }) {
  const i = tile.total_fields.length - 1, max = Math.max(1, ...tile.groups.map((g: any) => g.totals[i])), show = (n: number) => tile.total_fields[i].money ? rupees(n) : n;
  if (!tile.groups.length) return <p className="muted">Nothing to show yet</p>;
  return <div className="bars">{tile.total_fields[i].money && <p className="big">{show(tile.totals[i])}</p>}{tile.groups.map((g: any) => <div key={String(g.value)}><span>{g.label}</span><i><b style={{ width: `${g.totals[i] / max * 100}%` }} /></i><em>{show(g.totals[i])}</em></div>)}</div>;
}
function New() {
  const { boot } = useApp(), can = (boot.views.nav?.items ?? []).filter((i: any) => i.type === 'list' && boot.entities[i.entity]?.can_create).map((i: any) => i.entity as string);
  return can.length ? <div className="actions">{can.slice(0, 3).map((e: string, i: number) => <Link key={e} className={`btn ${i === 0 ? 'main' : ''}`} href={`/r/${e}/new`}><Icon name="plus" />{boot.entities[e].label}</Link>)}</div> : null;
}

// ---------------------------------------------------------------- lists
export function List({ entity }: { entity: string }) {
  const { boot } = useApp(), params = useSearchParams(), router = useRouter(), e = boot.entities[entity], view = boot.views[`${entity}.list`] ?? { columns: e.fields.slice(0, 5).map(f => f.key) };
  const defaults = !params.size && view.default_filters ? view.default_filters as Record<string, string[]> : {};
  const get = (k: string) => params.getAll(k).length ? params.getAll(k) : defaults[k] ?? [];
  const set = (k: string, v: string[]) => { const p = new URLSearchParams(params); for (const [d, dv] of Object.entries(defaults)) if (d !== k) dv.forEach(x => p.append(d, x)); p.delete(k); v.filter(Boolean).forEach(x => p.append(k, x)); if (k !== 'offset') p.delete('offset'); if (!p.size) p.set('all', '1'); router.replace(`/r/${entity}?${p}`, { scroll: false }); };
  const query = new URLSearchParams(params); query.delete('all'); for (const [k, v] of Object.entries(defaults)) v.forEach(x => query.append(k, x)); if (!query.has('sort') && view.sort) query.set('sort', view.sort);
  const { data, stale, error, reload } = useApi<{ rows: Rec[]; total: number }>(`/records/${entity}?${query}`), shown = data ?? stale;
  const [q, setQ] = useState(params.get('q') ?? ''), timer = useRef<any>(null), offset = Number(params.get('offset') ?? 0);
  useEffect(() => setQ(params.get('q') ?? ''), [params]);
  const people = usePeople(), filters = columnsOf(boot, entity, view.filters ?? []);
  return <><div className="head"><h1>{e.plural}</h1><div className="actions">{e.can_export && <a className="btn" href={`/api/export/${entity}?${query}`}><Icon name="down" />Export</a>}{e.can_create && <Link className="btn main" href={`/r/${entity}/new`}><Icon name="plus" />{e.label}</Link>}</div></div>
    <div className="filters"><input type="search" aria-label={`Search ${e.plural}`} placeholder="Search" value={q} onChange={x => { const v = x.target.value; setQ(v); clearTimeout(timer.current); timer.current = setTimeout(() => set('q', [v]), 300); }} />
      {filters.map(k => { const f = fieldOf(boot, entity, k);
        if (f?.type === 'date') return <label key={k} className="range">{f.label} from <input type="date" value={get(`${k}.gte`)[0] ?? ''} onChange={x => set(`${k}.gte`, [x.target.value])} /></label>;
        const options = k === '_state' ? e.states.map(s => [s.key, s.label]) : f!.type === 'user' ? people.map(p => [p.id, p.name]) : f!.type === 'bool' ? [['true', 'Yes'], ['false', 'No']] : boot.enums[f!.enum!]?.map(o => [o.value, o.label]) ?? [], v = get(k), open = k === '_state' ? e.states.filter(s => !s.final).map(s => s.key) : [], isOpen = open.length > 0 && v.length === open.length && open.every(x => v.includes(x));
        return <select key={k} aria-label={colLabel(boot, entity, k)} className={v.length ? 'on' : ''} value={isOpen ? '_open' : v[0] ?? ''} onChange={x => set(k, x.target.value === '_open' ? open : [x.target.value])}><option value="">{colLabel(boot, entity, k)}: all</option>{open.length > 0 && open.length < e.states.length && <option value="_open">Not finished</option>}{options.map(([val, l]) => <option key={val} value={val}>{l}</option>)}</select>; })}</div>
    {!shown ? <Wait error={error} retry={reload} /> : error ? <Wait error={error} retry={reload} /> : !shown.rows.length ? <div className="empty"><p>{params.size || Object.keys(defaults).length ? `No ${e.plural.toLowerCase()} match this search.` : `No ${e.plural.toLowerCase()} yet.`}</p></div> : <>
      <div className={data ? '' : 'stale'}><Table entity={entity} rows={shown.rows} columns={view.columns} /></div>
      <div className="pager"><span>{offset + 1} to {offset + shown.rows.length} of {shown.total}</span>{offset > 0 && <button className="btn" onClick={() => set('offset', [String(Math.max(0, offset - 50))])}>Previous</button>}{offset + shown.rows.length < shown.total && <button className="btn" onClick={() => set('offset', [String(offset + 50)])}>Next</button>}</div></>}</>;
}

// ---------------------------------------------------------------- one record
const sectionsOf = (b: Boot, e: string): { label: string; fields: Field[]; collapse_if_empty?: boolean }[] => {
  const all = b.entities[e].fields, view = b.views[`${e}.form`], named = new Set((view?.sections ?? []).flatMap((s: any) => s.fields));
  const out = (view?.sections ?? []).map((s: any) => ({ ...s, fields: s.fields.map((k: string) => all.find(f => f.key === k)).filter(Boolean) }));
  const rest = all.filter(f => !named.has(f.key)); // a brand-new field shows up here until the form places it
  if (rest.length) out.push({ label: view ? 'Other details' : 'Details', fields: rest });
  return out.filter((s: any) => s.fields.length);
};
export function RecordPage({ entity, id }: { entity: string; id: string }) {
  const { boot, toast } = useApp(), router = useRouter(), e = boot.entities[entity], { data: r, error, reload } = useApi<Rec>(`/records/${entity}/${id}`), rel = useApi<any[]>(`/records/${entity}/${id}/related`);
  const [dialog, setDialog] = useState<ReactNode>(null), refresh = () => { reload(); rel.reload(); };
  if (!r) return <Wait error={error} retry={reload} />;
  const templates = boot.templates.filter(t => t.entity === entity), high = columnsOf(boot, entity, boot.views[`${entity}.form`]?.highlights ?? []), forward = r.moves?.[0];
  const move = async (m: NonNullable<Rec['moves']>[0]) => { if (m.require.length) return setDialog(<MoveDialog rec={r} to={m} close={() => setDialog(null)} done={() => { setDialog(null); refresh(); }} />); try { await api(`/records/${entity}/${id}/move`, 'POST', { to: m.to, rev: r.rev }); toast(`Moved to ${e.states.find(s => s.key === m.to)?.label}`); refresh(); } catch (x: any) { x.fields && Object.keys(x.fields).length ? setDialog(<MoveDialog rec={r} to={{ ...m, require: Object.keys(x.fields) }} close={() => setDialog(null)} done={() => { setDialog(null); refresh(); }} />) : toast(x.message, true); } };
  const label = (m: { to: string; label?: string }) => m.label ?? `Move to ${e.states.find(s => s.key === m.to)?.label.toLowerCase()}`;
  return <article className="record">
    <p className="crumb"><Link href={`/r/${entity}`}>{e.plural}</Link></p>
    <div className="head"><h1>{r.title}</h1><div className="actions">
      {forward && <button className={`btn ${e.states.find(s => s.key === r.state)?.final ? '' : 'main'}`} onClick={() => move(forward)}>{label(forward)}</button>}
      {r.can?.edit && <Link className="btn" href={`/r/${entity}/${id}/edit`}>Edit</Link>}
      {(r.moves!.length > 1 || templates.length > 0 || r.can?.delete || e.links?.length || boot.admin) && <details className="dropdown" onClick={x => { if ((x.target as HTMLElement).closest('button,a')) x.currentTarget.open = false; }} onBlur={x => { if (!x.currentTarget.contains(x.relatedTarget)) x.currentTarget.open = false; }}><summary className="btn">More</summary><div>
        {templates.map(t => <button key={t.key} onClick={() => setDialog(<MakeDialog rec={r} template={t} close={() => setDialog(null)} done={refresh} />)}>Make {t.label.toLowerCase()}</button>)}
        {r.moves!.slice(1).map(m => <button key={m.to} onClick={() => move(m)}>{label(m)}</button>)}
        {e.links?.map(l => <a key={l.url} href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}
        <button onClick={() => setDialog(<HistoryDialog rec={r} close={() => setDialog(null)} />)}>History</button>
        {boot.admin && e.portal_login && <button onClick={() => api('/portal-access', 'POST', { record_id: id }).then(() => toast('Portal invitation sent'), x => toast(x.fields?.email ?? x.message, true))}>Give portal access</button>}
        {r.can?.delete && <button className="danger" onClick={() => setDialog(<Dialog title={`Remove this ${e.label.toLowerCase()}?`} close={() => setDialog(null)}><p>It will disappear from LawSoft. The audit log keeps a record of it.</p><div className="foot"><button className="btn danger" onClick={() => api(`/records/${entity}/${id}`, 'DELETE').then(() => { toast(`${e.label} removed`); router.push(`/r/${entity}`); }, x => { setDialog(null); toast(x.message, true); })}>Remove {e.label.toLowerCase()}</button><button className="btn" onClick={() => setDialog(null)}>Keep it</button></div></Dialog>)}>Remove</button>}
      </div></details>}</div></div>
    {e.states.length > 0 && <Track entity={entity} state={r.state} />}
    {high.length > 0 && <dl className="high">{high.map(k => <div key={k}><dt>{colLabel(boot, entity, k)}</dt><dd><Value rec={r} field={k} />{fieldOf(boot, entity, k)?.type === 'date' && r.data[k] && <small>{relative(r.data[k], boot.today)}</small>}</dd></div>)}</dl>}
    <div className="split">
      <div className="facts">{sectionsOf(boot, entity).map(s => { const fs = s.fields.filter(f => !high.includes(f.key) && !blank(r.data[f.key]) && r.data[f.key] !== false); return fs.length ? <section key={s.label}><h2>{s.label}</h2><dl>{fs.map(f => <div key={f.key} className={f.type === 'longtext' ? 'wide' : ''}><dt>{f.label}</dt><dd><Value rec={r} field={f.key} /></dd></div>)}</dl></section> : null; })}</div>
      <div className="related">{rel.data?.map(g => <RelatedList key={g.entity + g.field} g={g} parent={r} />) ?? <Wait error={rel.error} retry={rel.reload} />}</div>
    </div>{dialog}</article>;
}
function RelatedList({ g, parent }: { g: any; parent: Rec }) {
  const { boot } = useApp(), view = boot.views[`${g.entity}.list`], sameLink = new Set(boot.entities[parent.entity].fields.filter(f => f.type === 'link').map(f => f.key));
  const [all, setAll] = useState(false), rows = all ? g.rows : g.rows.slice(0, 5);
  return <section><h2>{g.label}{g.total > 0 && <span className="count">{g.total}</span>}{g.can_create && <Link className="add" href={`/r/${g.entity}/new?${g.field}=${parent.id}`}><Icon name="plus" /><span>Add <span className="sr">{boot.entities[g.entity].label}</span></span></Link>}</h2>
    {rows.length ? <><Table entity={g.entity} rows={rows} columns={(view?.columns ?? []).filter((k: string) => k !== g.field && !sameLink.has(k)).slice(0, 4)} />{!all && g.rows.length > 5 && <button className="more" onClick={() => setAll(true)}>Show all {g.rows.length}</button>}</> : <p className="muted">None yet</p>}</section>;
}
/** The stages of any record that has them, drawn from its workflow. */
export function Track({ entity, state }: { entity: string; state: string | null }) {
  const { boot } = useApp(), states = boot.entities[entity].states, at = states.findIndex(s => s.key === state);
  if (states.length < 4) return <p className="status"><Stage entity={entity} value={state} /></p>;
  return <ol className="track" aria-label="Stage">{states.map((s, i) => <li key={s.key} className={i < at ? 'past' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><span>{s.label}</span></li>)}</ol>;
}

// ---------------------------------------------------------------- dialogs
function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onClose={close} onClick={e => { if (e.target === ref.current) ref.current?.close(); }}><div><header><h2>{title}</h2><button className="x" aria-label="Close" onClick={() => ref.current?.close()}><Icon name="close" /></button></header>{children}</div></dialog>;
}
function MoveDialog({ rec, to, close, done }: { rec: Rec; to: { to: string; label?: string; require: string[] }; close: () => void; done: () => void }) {
  const { boot, toast } = useApp(), e = boot.entities[rec.entity], name = e.states.find(s => s.key === to.to)!.label, [v, setV] = useState<Record<string, any>>({}), [err, setErr] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false);
  return <Dialog title={to.label ?? `Move to ${name.toLowerCase()}`} close={close}><form onSubmit={async x => { x.preventDefault(); setBusy(true); try { await api(`/records/${rec.entity}/${rec.id}/move`, 'POST', { to: to.to, data: v, rev: rec.rev }); toast(`Moved to ${name}`); done(); } catch (y) { const z = y as ApiError; setErr(z.fields); if (!Object.keys(z.fields).some(k => to.require.includes(k))) toast(z.message, true); } finally { setBusy(false); } }}>
    <p>Fill these in to move the {e.label.toLowerCase()} to {name.toLowerCase()}.</p><div className="grid">{to.require.map(k => fieldOf(boot, rec.entity, k)).filter(f => !!f).map(f => <Input key={f.key} field={f} value={v[f.key]} required error={err[f.key]} onChange={x => setV({ ...v, [f.key]: x })} />)}</div>
    <div className="foot"><button className="btn main" disabled={busy}>Move to {name.toLowerCase()}</button><button type="button" className="btn" onClick={close}>Cancel</button></div></form></Dialog>;
}
function MakeDialog({ rec, template: t, close, done }: { rec: Rec; template: Boot['templates'][0]; close: () => void; done: () => void }) {
  const { toast } = useApp(), [busy, setBusy] = useState(''), [made, setMade] = useState<any>(null);
  const make = async (format: string) => { setBusy(format); try { setMade(await api(`/templates/${t.key}`, 'POST', { record_id: rec.id, format })); done(); } catch (e: any) { toast(e.message, true); } finally { setBusy(''); } };
  return <Dialog title={made ? `${t.label} is ready` : `Make ${t.label.toLowerCase()}`} close={close}>{made ? <>
    {made.missing.length > 0 && <div className="warn"><b>Left blank because LawSoft has no value:</b><ul>{made.missing.map((m: string) => <li key={m}>{m}</li>)}</ul></div>}<p>It is saved under Documents. Read it through before anyone signs.</p>
    <div className="foot"><a className="btn main" onClick={e => { e.preventDefault(); api(`/files/${made.file_id}/link`).then(r => window.location.assign(r.url), x => toast(x.message, true)); }} href="#">Download</a><button className="btn" onClick={close}>Done</button></div></>
    : <><p>Filled from {rec.title}. Choose Word if you want to edit it first.</p><div className="foot">{t.output.map((o, i) => <button key={o} className={`btn ${i === 0 ? 'main' : ''}`} disabled={!!busy} onClick={() => make(o)}>{busy === o ? 'Making…' : o === 'docx' ? 'Word file' : 'PDF'}</button>)}</div></>}</Dialog>;
}
function HistoryDialog({ rec, close }: { rec: Rec; close: () => void }) {
  const { boot } = useApp(), { data, error } = useApi<any[]>(`/records/${rec.entity}/${rec.id}/history`);
  const state = (k: string) => boot.entities[rec.entity].states.find(s => s.key === k)?.label ?? k;
  const text = (k: string, v: any) => { const f = fieldOf(boot, rec.entity, k); return blank(v) ? 'empty' : f?.type === 'money' ? rupees(v) : f?.type === 'date' ? day(v) : f?.type === 'bool' ? v ? 'yes' : 'no' : f?.enum ? boot.enums[f.enum].find(o => o.value === v)?.label ?? String(v) : f?.type === 'file' ? 'a file' : String(v); };
  return <Dialog title="History" close={close}>{!data ? <Wait error={error} /> : <ol className="history">{data.map(h => <li key={h.id}><b>{h.by_rule ? 'Automatic rule' : h.who ?? 'LawSoft'}</b> {h.action === 'create' ? 'created this' : h.action === 'move' ? `moved it from ${state(h.from)} to ${state(h.to)}` : h.action === 'download' ? `downloaded ${h.note}` : h.action === 'generate' ? `made ${h.note}` : h.action === 'invite' ? 'gave portal access' : 'changed this'}<time>{when(h.at)}</time>
    {h.action !== 'create' && h.changes.length > 0 && <ul>{h.changes.map((c: any) => <li key={c.field}>{colLabel(boot, rec.entity, c.field)}: {text(c.field, c.before)} → {text(c.field, c.after)}</li>)}</ul>}</li>)}</ol>}</Dialog>;
}

// ---------------------------------------------------------------- forms, drawn from field definitions
export function RecordForm({ entity, id }: { entity: string; id?: string }) {
  const { boot, toast } = useApp(), router = useRouter(), params = useSearchParams(), e = boot.entities[entity], { data: old, error, reload } = useApi<Rec>(id ? `/records/${entity}/${id}` : null);
  const [v, setV] = useState<Record<string, any>>({}), [err, setErr] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [base, setBase] = useState<Rec | null>(null), dirty = useRef(false), form = useRef<HTMLFormElement>(null);
  useEffect(() => { if (old && !base) setBase(old); }, [old, base]);
  const start = (f: Field) => base ? base.data[f.key] : params.get(f.key) ?? (f.default === '$me' ? boot.me.id : typeof f.default === 'string' && f.default.startsWith('$today') ? plusDays(boot.today, Number(f.default.slice(6) || 0)) : f.default ?? null);
  const val = (f: Field) => f.key in v ? v[f.key] : start(f), all = Object.fromEntries(e.fields.map(f => [f.key, val(f)])), state = base ? base.state : e.states[0]?.key ?? null;
  useEffect(() => { const warn = (x: BeforeUnloadEvent) => { if (dirty.current) x.preventDefault(); }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn); }, []);
  if (id && !base) return <Wait error={error} retry={reload} />;
  const can = (f: Field) => f.type !== 'computed' && (id ? f.edit : f.create);
  // A yes/no that controls another field decides whether that field is shown.
  const hidden = (f: Field) => f.required_when && fieldOf(boot, entity, f.required_when.field)?.type === 'bool' && !met(f.required_when, all, state);
  const save = async (x: FormEvent) => {
    x.preventDefault(); setBusy(true); setErr({});
    const data = id ? v : Object.fromEntries(e.fields.filter(can).map(f => [f.key, val(f)]).filter(([, y]) => !blank(y)));
    try { let at = id; if (id) await api(`/records/${entity}/${id}`, 'PATCH', { data, rev: base!.rev }); else at = (await api(`/records/${entity}`, 'POST', { data })).id; dirty.current = false; toast(id ? 'Changes saved' : `${e.label} added`);
      const back = !id && e.fields.find(f => f.type === 'link' && params.get(f.key)); router.push(back ? `/r/${back.to}/${params.get(back.key)}` : `/r/${entity}/${at}`); }
    catch (y) { const z = y as ApiError; setErr(z.fields); toast(z.message, true); requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()); } finally { setBusy(false); }
  };
  return <form ref={form} className="form" onSubmit={save} noValidate><p className="crumb"><Link href={id ? `/r/${entity}/${id}` : `/r/${entity}`}>{id ? base!.title : e.plural}</Link></p><h1>{id ? `Edit ${e.label.toLowerCase()}` : `New ${e.label.toLowerCase()}`}</h1>
    {sectionsOf(boot, entity).map(s => { const fs = s.fields.filter(f => can(f) && !hidden(f)); if (!fs.length || (!id && s.collapse_if_empty)) return null; return <fieldset key={s.label}><legend>{s.label}</legend><div className="grid">{fs.map(f => <Input key={f.key} field={f} value={val(f)} refLabel={f.key in v ? undefined : base?.refs[f.key]} required={isRequired(f, all, state) || f.type === 'bool'} error={err[f.key]}
      onChange={(y, name) => { dirty.current = true; setV(o => { const n = { ...o, [f.key]: y }; if (f.type === 'file' && name) { const t = e.fields.find(z => z.type === 'text' && z.required); if (t && blank(n[t.key] ?? start(t))) n[t.key] = name; } return n; }); if (err[f.key]) setErr(({ [f.key]: _, ...o }) => o); }} />)}</div></fieldset>; })}
    <div className="savebar"><button className="btn main" disabled={busy}>{busy ? 'Saving…' : id ? 'Save changes' : `Add ${e.label.toLowerCase()}`}</button><button type="button" className="btn" onClick={() => router.back()}>Cancel</button></div></form>;
}

// ---------------------------------------------------------------- diary
export function Diary() {
  const { boot } = useApp(), router = useRouter(), params = useSearchParams(), key = boot.views.nav.items.find((i: any) => i.type === 'diary')?.view, view = boot.views[key], from = /^\d{4}-\d\d-\d\d$/.test(params.get('from') ?? '') ? params.get('from')! : boot.today;
  const days = Array.from({ length: 7 }, (_, i) => plusDays(from, i)), e = boot.entities[view.entity];
  const { data, stale, error, reload } = useApi<{ rows: Rec[]; total: number }>(`/records/${view.entity}?${view.date_field}.gte=${from}&${view.date_field}.lte=${days[6]}&limit=500&sort=${view.columns[0]}`), rows = (data ?? stale)?.rows ?? [];
  const go = (d: string) => router.replace(`/diary?from=${d}`, { scroll: false }), [time, main, ...rest] = columnsOf(boot, view.entity, view.columns), on = (d: string) => rows.filter(r => r.data[view.date_field] === d);
  return <><div className="head"><h1>{view.label}</h1>{e.can_create && <div className="actions"><Link className="btn main" href={`/r/${view.entity}/new`}><Icon name="plus" />{e.label}</Link></div>}</div>
    <div className="weeknav"><button className="btn" aria-label="Previous 7 days" onClick={() => go(plusDays(from, -7))}><Icon name="left" /></button><button className="btn" disabled={from === boot.today} onClick={() => go(boot.today)}>Today</button><button className="btn" aria-label="Next 7 days" onClick={() => go(plusDays(from, 7))}><Icon name="right" /></button><b>{day(from, boot.lang, { day: 'numeric', month: 'short' })} to {day(days[6], boot.lang)}</b></div>
    <div className="week">{days.map(d => <a key={d} href={`#d${d}`} className={d === boot.today ? 'today' : ''}><small>{day(d, boot.lang, { weekday: 'short' })}</small><b>{Number(d.slice(8))}</b><span>{data ? on(d).length || '' : ''}<span className="sr"> {e.plural}</span></span></a>)}</div>
    {error ? <Wait error={error} retry={reload} /> : <div className={`agenda ${data ? '' : 'stale'}`}>{days.map(d => <section key={d} id={`d${d}`} className={d === boot.today ? 'today' : ''}><h2>{day(d, boot.lang, { weekday: 'long', day: 'numeric', month: 'long' })}{gap(d, boot.today) === 0 && <span className="marked">Today</span>}</h2>
      {on(d).length ? <ul>{on(d).map(r => <li key={r.id}><Link href={`/r/${r.entity}/${r.id}`}><span className="time"><Value rec={r} field={time} plain /></span><span className="what"><b>{main ? r.refs[main] ?? r.title : r.title}</b><small>{rest.filter(k => !blank(r.data[k])).map((k, i) => <span key={k}>{i > 0 && ', '}<Named rec={r} k={k} /></span>)}</small></span><Stage entity={r.entity} value={r.state} /></Link></li>)}</ul> : <p className="muted">{data ? 'Nothing listed' : 'Loading…'}</p>}</section>)}</div>}</>;
}

// ---------------------------------------------------------------- reports
export function Reports() { const { boot } = useApp(); return <><div className="head"><h1>Reports</h1></div><ul className="links">{boot.reports.map(r => <li key={r.key}><Link href={`/reports/${r.key}`}>{r.label}<Icon name="right" /></Link></li>)}</ul></>; }
export function Report({ name }: { name: string }) {
  const { data: r, error, reload } = useApi<any>(`/reports/${name}`), show = (n: number, i: number) => r.total_fields[i].money ? rupees(n) : n;
  if (!r) return <Wait error={error} retry={reload} />;
  return <><p className="crumb"><Link href="/reports">Reports</Link></p><div className="head"><h1>{r.label}</h1><div className="actions"><button className="btn" onClick={() => window.print()}>Print</button></div></div>
    {r.groups && <table className="list totals"><thead><tr><th scope="col">Group</th>{r.total_fields.map((t: any) => <th key={t.label} scope="col" className="r">{t.label}</th>)}</tr></thead><tbody>{r.groups.map((g: any) => <tr key={String(g.value)}><th scope="row">{g.label}</th>{g.totals.map((n: number, i: number) => <td key={i} className="r" data-label={r.total_fields[i].label}>{show(n, i)}</td>)}</tr>)}</tbody><tfoot><tr><th scope="row">Total</th>{r.totals.map((n: number, i: number) => <td key={i} className="r" data-label={r.total_fields[i].label}>{show(n, i)}</td>)}</tr></tfoot></table>}
    {r.rows.length ? <Table entity={r.entity} rows={r.rows} columns={r.columns} /> : <div className="empty"><p>Nothing to report.</p></div>}</>;
}

// ---------------------------------------------------------------- messages, people, audit
export function Messages() {
  const { boot, reload, t } = useApp(), { data, error, reload: again } = useApi<any[]>('/notifications');
  useEffect(() => { if (data?.some(n => !n.read_at)) api('/notifications/read', 'POST', {}).then(reload, () => {}); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  return <><div className="head"><h1>{t('notifications', 'Messages')}</h1></div>{!data ? <Wait error={error} retry={again} /> : !data.length ? <div className="empty"><p>{t('nothing_yet', 'No messages yet.')}</p></div> : <ul className="messages">{data.map(n => { const body = <><span>{n.body}</span><time>{when(n.created_at, boot.lang)}</time></>; return <li key={n.id} className={n.read_at ? '' : 'new'}>{n.record_id && boot.entities[n.entity] && boot.audience === 'staff' ? <Link href={`/r/${n.entity}/${n.record_id}`}>{body}</Link> : <div>{body}</div>}</li>; })}</ul>}</>;
}
export function Team() {
  const { boot, toast } = useApp(), { data, error, reload } = useApi<any[]>('/team'), [adding, setAdding] = useState(false), [gone, setGone] = useState<any>(null);
  const [f, setF] = useState({ name: '', email: '', role: '' }), [err, setErr] = useState<Record<string, string>>({}), role = (k: string) => boot.roles.find(r => r.key === k)?.label ?? 'Client';
  return <><div className="head"><h1>People</h1><div className="actions"><button className="btn main" onClick={() => setAdding(true)}><Icon name="plus" />Colleague</button></div></div>
    {!data ? <Wait error={error} retry={reload} /> : [['Firm', data.filter(p => !p.client_id)], ['Client portal', data.filter(p => p.client_id)]].map(([h, ps]: any) => <section key={h} className="people"><h2>{h}</h2>{ps.length ? <ul>{ps.map((p: any) => <li key={p.id}><span><b>{p.name}</b><small>{p.email}</small></span><span>{p.client ? 'Client' : p.roles.map(role).join(', ')}</span>{p.id !== boot.me.id && <button className="quiet" onClick={() => setGone(p)}>Remove access</button>}</li>)}</ul> : <p className="muted">No one yet. Open a client and choose Give portal access.</p>}</section>)}
    {adding && <Dialog title="Add a colleague" close={() => setAdding(false)}><form noValidate onSubmit={async e => { e.preventDefault(); try { await api('/team', 'POST', { name: f.name, email: f.email, roles: f.role ? [f.role] : [] }); forgetPeople(); toast('Invitation sent'); setAdding(false); setF({ name: '', email: '', role: '' }); setErr({}); reload(); } catch (x: any) { setErr(x.fields); if (!Object.keys(x.fields).length) toast(x.message, true); } }}>
      {(['name', 'email'] as const).map(k => <div className="field" key={k}><label htmlFor={`new-${k}`}>{k === 'name' ? 'Full name' : 'Email'}</label><input id={`new-${k}`} type={k === 'email' ? 'email' : 'text'} value={f[k]} aria-invalid={!!err[k]} onChange={e => setF({ ...f, [k]: e.target.value })} />{err[k] && <p className="err">{err[k]}</p>}</div>)}
      <div className="field"><label htmlFor="new-role">Role</label><select id="new-role" value={f.role} aria-invalid={!!err.roles} onChange={e => setF({ ...f, role: e.target.value })}><option value="">Choose a role</option>{boot.roles.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}</select>{err.roles && <p className="err">{err.roles}</p>}</div>
      <p className="help">They get an email with a link to choose their own password.</p><div className="foot"><button className="btn main">Send invitation</button></div></form></Dialog>}
    {gone && <Dialog title={`Remove access for ${gone.name}?`} close={() => setGone(null)}><p>They are signed out at once. Their past work stays on record.</p><div className="foot"><button className="btn danger" onClick={() => api(`/team/${gone.id}`, 'DELETE').then(() => { forgetPeople(); toast('Access removed'); setGone(null); reload(); }, x => toast(x.message, true))}>Remove access</button><button className="btn" onClick={() => setGone(null)}>Cancel</button></div></Dialog>}</>;
}
const DID: Record<string, string> = { view: 'opened', create: 'added', update: 'changed', move: 'moved', delete: 'removed', download: 'downloaded', generate: 'made a document from', sign_in: 'signed in', invite: 'gave access to', remove_access: 'removed access for', export: 'exported', config_published: 'published configuration' };
export function Audit() {
  const { boot } = useApp(), [before, setBefore] = useState(0), [rows, setRows] = useState<any[]>([]), { data, error, reload } = useApi<any[]>(`/audit?before=${before || ''}`);
  useEffect(() => { if (data) setRows(r => before ? [...r.filter(x => x.id >= before), ...data] : data); }, [data, before]);
  return <><div className="head"><h1>Audit log</h1></div><p className="muted">Every sign-in, change, download and view of a sensitive record. Nothing here can be edited.</p>{!rows.length ? <Wait error={error} retry={reload} /> : <ul className="audit">{rows.map(a => <li key={a.id}><time>{when(a.at)}</time><span><b>{a.by_rule ? 'Automatic rule' : a.who ?? 'LawSoft'}</b> {DID[a.action] ?? a.action} {a.title && boot.entities[a.entity] ? <Link href={`/r/${a.entity}/${a.record_id}`}>{a.title}</Link> : a.title ?? (a.action === 'export' ? boot.entities[a.entity]?.plural.toLowerCase() : a.name)}{a.action === 'update' && a.fields.length > 0 && <small>{a.fields.map((k: string) => colLabel(boot, a.entity, k)).join(', ')}</small>}{a.action === 'download' && <small>{a.name}</small>}</span></li>)}</ul>}
    {data?.length === 100 && <button className="btn" onClick={() => setBefore(rows.at(-1).id)}>Older entries</button>}</>;
}
