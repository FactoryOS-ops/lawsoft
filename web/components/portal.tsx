'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { FileButton, LangSelect, Named, Stage, Value } from './fields';
import { api, blank, type Boot, day, fieldOf, Icon, type Rec, relative, rupees, useApi, useApp } from './lib';
import { Messages, Track } from './screens';

/** The client portal. What appears, and in what order, comes from the "portal" view and the visibility rules. */
export function Portal({ path }: { path: string[] }) {
  const { boot, t } = useApp(), view = boot.views.portal, here = usePathname(), { data, error } = useApi<{ rows: Rec[] }>(`/records/${view.entity}`);
  useEffect(() => { window.scrollTo(0, 0); }, [here]);
  const id = path[0] === 'r' && path[1] === view.entity ? path[2] : data?.rows.length === 1 ? data.rows[0].id : null;
  return <div className="portal"><header><Link href="/" className="brand"><span><b>{boot.firm.name}</b><small>{boot.me.name}</small></span></Link><div><LangSelect /><Link href="/messages" className="bell" aria-label={`${t('notifications', 'Messages')}, ${boot.unread}`}><Icon name="bell" />{boot.unread > 0 && <i>{boot.unread}</i>}</Link><button className="quiet" onClick={() => api('/auth/logout', 'POST', {}).then(() => { window.location.href = '/'; })}>{t('sign_out', 'Sign out')}</button></div></header>
    <main>{path[0] === 'messages' ? <><p className="crumb"><Link href="/">{t('my_cases', 'My cases')}</Link></p><Messages /></> : error ? <p role="alert">{error}</p> : !data ? <p className="muted">…</p>
      : id ? <Case id={id} many={data.rows.length > 1} /> : !data.rows.length ? <div className="empty"><p>{t('nothing_yet', 'No cases yet')}</p></div> : <><h1>{t('my_cases', 'My cases')}</h1><ul className="cases">{data.rows.map(r => <li key={r.id}><Link href={`/r/${r.entity}/${r.id}`}><b>{r.title}</b><Stage entity={r.entity} value={r.state} /><Next rec={r} field={view.highlights[0]} /></Link></li>)}</ul></>}</main></div>;
}
const label = (b: Boot, e: string, k: string) => fieldOf(b, e, k)?.label;
function Next({ rec, field }: { rec: Rec; field: string }) { const { boot } = useApp(); return blank(rec.data[field]) ? null : <span className="next">{label(boot, rec.entity, field)}: <Value rec={rec} field={field} plain /></span>; }

function Case({ id, many }: { id: string; many: boolean }) {
  const { boot, t } = useApp(), view = boot.views.portal, e = view.entity, { data: r, error } = useApi<Rec>(`/records/${e}/${id}`), rel = useApi<any[]>(`/records/${e}/${id}/related`);
  if (!r) return <p role={error ? 'alert' : undefined} className="muted">{error ?? '…'}</p>;
  const [first, ...more] = view.highlights.filter((k: string) => fieldOf(boot, e, k)), has = (k: string) => fieldOf(boot, e, k) && !blank(r.data[k]);
  const feed = (f: any) => <Feed key={f.entity} feed={f} rows={rel.data?.find(x => x.entity === f.entity)?.rows ?? []} />, money = view.money.filter((k: string) => fieldOf(boot, e, k));
  return <>{many && <p className="crumb"><Link href="/">{t('my_cases', 'My cases')}</Link></p>}<h1>{r.title}</h1>
    {has(first) && <section className="nextup"><h2>{label(boot, e, first)}</h2><p className="date">{day(r.data[first], boot.lang, { weekday: 'long', day: 'numeric', month: 'long' })}{boot.lang === 'en' && relative(r.data[first], boot.today) && <span className="marked">{relative(r.data[first], boot.today)}</span>}</p><p>{more.filter(has).map((k: string) => <span key={k}>{label(boot, e, k)}: <b><Value rec={r} field={k} plain /></b></span>)}</p></section>}
    <section><h2>{t('stage', 'Stage')}</h2><Track entity={e} state={r.state} /></section>
    {rel.error && <p role="alert">{rel.error}</p>}{rel.data && view.feeds.filter((f: any) => !f.after_money).map(feed)}
    {money.length > 0 && money.some((k: string) => !!r.data[k]) && <section><h2>{t('fees', 'Fees')}</h2><dl className="fees">{money.map((k: string) => <div key={k}><dt>{label(boot, e, k)}</dt><dd>{rupees(r.data[k] ?? 0)}</dd></div>)}</dl></section>}
    {rel.data && view.feeds.filter((f: any) => f.after_money).map(feed)}
    <section><h2>{t('details', 'Details')}</h2><dl className="kv">{[...has(first) ? [] : more, ...view.details].filter(has).map((k: string) => <div key={k}><dt>{label(boot, e, k)}</dt><dd><Value rec={r} field={k} plain /></dd></div>)}</dl></section></>;
}
function Feed({ feed: f, rows }: { feed: any; rows: Rec[] }) {
  const { boot, t } = useApp(), by = f.sort?.replace('-', ''), list = by ? [...rows].sort((a, b) => String(b.data[by]).localeCompare(String(a.data[by])) * (f.sort.startsWith('-') ? 1 : -1)) : rows;
  return <section><h2>{boot.labels[`feed.${f.entity}`] ?? f.label}</h2>{!list.length ? <p className="muted">{t('nothing_yet', 'Nothing yet')}</p> : f.style === 'updates' ? <ul className="updates">{list.map(r => <li key={r.id}><time>{day(r.created_at.slice(0, 10), boot.lang)}</time><p>{r.data[f.body]}</p></li>)}</ul>
    : <ul className="plain">{list.map(r => <li key={r.id}><span>{f.date ? <b><Value rec={r} field={f.date} /></b> : <b>{r.title}</b>}<small>{f.columns.filter((k: string) => !blank(r.data[k])).map((k: string, i: number) => <span key={k}>{i > 0 && ', '}<Named rec={r} k={k} /></span>)}</small></span>{f.file && r.data[f.file] ? <FileButton id={r.data[f.file]} info={r.refs[f.file] && { name: t('download', 'Download'), size: r.refs[f.file].size }} /> : <Stage entity={r.entity} value={r.state} />}</li>)}</ul>}</section>;
}
