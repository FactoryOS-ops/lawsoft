'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Login, Reset } from './auth';
import { LangSelect } from './fields';
import { api, Ctx, Icon, useApp, useBoot } from './lib';
import { Audit, Dashboard, Diary, List, Messages, RecordForm, RecordPage, Report, Reports, Team } from './screens';
import { Portal } from './portal';

export default function App({ path }: { path: string[] }) {
  const { boot, error, load } = useBoot(), [note, setNote] = useState<{ m: string; bad?: boolean; n: number } | null>(null), timer = useRef<any>(null);
  const toast = (m: string, bad?: boolean) => { setNote({ m, bad, n: Date.now() }); clearTimeout(timer.current); timer.current = setTimeout(() => setNote(null), bad ? 7000 : 3500); };
  if (path[0] === 'reset') return <Reset />;
  if (!boot) return error ? error.status === 401 ? <Login done={load} /> : <main className="center"><p role="alert">{error.message}</p><button className="btn" onClick={load}>Try again</button></main> : <main className="center" aria-busy="true"><p className="muted">Opening LawSoft…</p></main>;
  return <Ctx.Provider value={{ boot, reload: load, toast }}>
    {boot.audience === 'client' ? <Portal path={path} /> : <Shell path={path}><Screen path={path} /></Shell>}
    <div className="toasts" aria-live="polite">{note && <p key={note.n} className={note.bad ? 'bad' : ''}>{note.m}</p>}</div>
  </Ctx.Provider>;
}

function Screen({ path: [a, b, c, e] }: { path: string[] }) {
  const { boot } = useApp();
  if (!a || a === 'login') return <Dashboard />;
  if (a === 'diary') return <Diary />;
  if (a === 'reports') return b ? <Report key={b} name={b} /> : <Reports />;
  if (a === 'messages') return <Messages />;
  if (a === 'team' && boot.admin) return <Team />;
  if (a === 'audit' && boot.admin) return <Audit />;
  if (a === 'r' && boot.entities[b]) return !c ? <List key={b} entity={b} /> : c === 'new' ? <RecordForm key={`${b}new`} entity={b} /> : e === 'edit' ? <RecordForm key={c} entity={b} id={c} /> : <RecordPage key={c} entity={b} id={c} />;
  return <div className="empty"><h1>Page not found</h1><p>It may have moved, or your role may not include it.</p><Link className="btn" href="/">Go to Today</Link></div>;
}

function Shell({ path, children }: { path: string[]; children: ReactNode }) {
  const { boot, reload, toast } = useApp(), here = usePathname(), router = useRouter(), [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [here]);
  const nav: { href: string; label: string; icon: string }[] = (boot.views.nav?.items ?? []).flatMap((i: any) => i.type === 'dashboard' ? [{ href: '/', label: 'Today', icon: 'home' }]
    : i.type === 'diary' ? boot.entities[boot.views[i.view]?.entity] ? [{ href: '/diary', label: boot.views[i.view].label ?? 'Diary', icon: 'diary' }] : []
    : i.type === 'reports' ? boot.reports.length ? [{ href: '/reports', label: 'Reports', icon: 'chart' }] : []
    : boot.entities[i.entity] ? [{ href: `/r/${i.entity}`, label: boot.entities[i.entity].plural, icon: boot.entities[i.entity].icon ?? 'file' }] : []);
  if (boot.admin) nav.push({ href: '/team', label: 'People', icon: 'team' }, { href: '/audit', label: 'Audit log', icon: 'shield' });
  const on = (h: string) => h === '/' ? here === '/' : here === h || here.startsWith(h + '/');
  const link = (n: typeof nav[0]) => <Link key={n.href} href={n.href} aria-current={on(n.href) ? 'page' : undefined}><Icon name={n.icon} /><span>{n.label}</span></Link>;
  return <div className="shell">
    <a href="#main" className="skip">Skip to content</a>
    <aside className={open ? 'open' : ''}>
      <Link href="/" className="brand"><img src="/icon.svg" alt="" width={34} height={34} /><span><b>LawSoft</b><small>{boot.firm.name}</small></span></Link>
      <nav aria-label="Main">{nav.map(link)}</nav>
      <div className="me">
        <p><b>{boot.me.name}</b><small>{boot.me.roles.join(', ')}</small></p>
        {boot.firms.length > 1 && <label>Firm<select value={boot.firm_id} onChange={async e => { await api('/auth/switch', 'POST', { firm: e.target.value }); router.push('/'); reload(); }}>{boot.firms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
        <LangSelect />
        <button className="quiet" onClick={() => api('/auth/logout', 'POST', {}).then(() => { window.location.href = '/'; }, e => toast(e.message, true))}>Sign out</button>
      </div>
    </aside>
    {open && <button className="scrim" aria-label="Close menu" onClick={() => setOpen(false)} />}
    <div className="body">
      {boot.firm.staging && <p className="staging">This is a staging copy. Nothing here affects the live firm.</p>}
      <header><button className="menu" aria-label="Menu" onClick={() => setOpen(true)}><Icon name="menu" /></button><Search /><Link href="/messages" className="bell" aria-label={`Messages, ${boot.unread} unread`}><Icon name="bell" />{boot.unread > 0 && <i>{boot.unread > 99 ? '99+' : boot.unread}</i>}</Link></header>
      <main id="main">{children}</main>
    </div>
    <nav className="tabs" aria-label="Quick">{nav.slice(0, 4).map(link)}<button onClick={() => setOpen(true)}><Icon name="menu" /><span>More</span></button></nav>
  </div>;
}
function Search() {
  const { boot } = useApp(), router = useRouter(), [q, setQ] = useState('');
  const first = boot.views.nav?.items.find((i: any) => i.type === 'list' && boot.entities[i.entity])?.entity;
  if (!first) return <span />;
  return <form role="search" onSubmit={e => { e.preventDefault(); if (q.trim()) router.push(`/r/${first}?q=${encodeURIComponent(q.trim())}`); }}><Icon name="search" /><input type="search" aria-label={`Search ${boot.entities[first].plural}`} placeholder={`Search ${boot.entities[first].plural.toLowerCase()}`} value={q} onChange={e => setQ(e.target.value)} /></form>;
}
