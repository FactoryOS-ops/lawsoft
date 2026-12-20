'use client';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from './lib';

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return <main className="login"><section className="cause" aria-hidden="true"><div className="sheet"><h2>Cause list</h2><ol>
    {[['10:30', 'Written statement', 2], ['11:15', 'Evidence', 3], ['12:00', 'Cross-examination', 1], ['14:30', 'Arguments', 2], ['15:00', 'Judgment', 3]].map(([t, p, w], i) => <li key={i} className={i === 1 ? 'hit' : ''}><b>{t}</b><span>{p}</span><i style={{ width: `${28 + Number(w) * 14}%` }} /></li>)}
  </ol></div></section><section className="entry"><p className="name"><img src="/icon.svg" alt="" width={40} height={40} />LawSoft</p><h1>{title}</h1>{children}</section></main>;
}
export function Login({ done }: { done: () => void }) {
  const [step, setStep] = useState<'in' | 'code' | 'forgot' | 'sent'>('in'), [ch, setCh] = useState<{ challenge: string; dev_code?: string } | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = (fn: (f: FormData) => Promise<void>) => async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setErr(''); try { await fn(f); } catch (x) { setErr((x as ApiError).message); } finally { setBusy(false); } };
  const problem = err && <p className="err" role="alert">{err}</p>;
  if (step === 'code') return <Frame title="Enter your code"><p>We sent a six-digit code to your email.</p>
    {ch?.dev_code && <p className="devcode">Local development only. Your code is <b>{ch.dev_code}</b></p>}
    <form key="code" onSubmit={submit(async f => { await api('/auth/verify', 'POST', { challenge: ch!.challenge, code: f.get('code') }); done(); })}><div className="field"><label htmlFor="code">Code</label><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus /></div>{problem}<button className="btn main" disabled={busy}>Continue</button><button type="button" className="quiet" onClick={() => { setStep('in'); setErr(''); }}>Start again</button></form></Frame>;
  if (step === 'forgot') return <Frame title="Reset your password"><form key="forgot" onSubmit={submit(async f => { await api('/auth/forgot', 'POST', { email: f.get('email') }); setStep('sent'); })}><div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required autoFocus /></div>{problem}<button className="btn main" disabled={busy}>Send reset link</button><button type="button" className="quiet" onClick={() => setStep('in')}>Back to sign in</button></form></Frame>;
  if (step === 'sent') return <Frame title="Check your email"><p>If that address has an account, a reset link is on its way. It works for one hour.</p><button className="btn" onClick={() => setStep('in')}>Back to sign in</button></Frame>;
  return <Frame title="Sign in"><form key="in" onSubmit={submit(async f => { const r = await api('/auth/login', 'POST', { email: f.get('email'), password: f.get('password') }); if (r.challenge) { setCh(r); setStep('code'); } else done(); })}>
    <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required autoFocus /></div>
    <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>{problem}
    <button className="btn main" disabled={busy}>Sign in</button><button type="button" className="quiet" onClick={() => { setStep('forgot'); setErr(''); }}>Forgot password</button></form></Frame>;
}
export function Reset() {
  const [token, setToken] = useState(''), [err, setErr] = useState(''), [ok, setOk] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => { setToken(window.location.hash.slice(1)); window.history.replaceState(null, '', '/reset'); }, []);
  if (ok) return <Frame title="Password saved"><p>You can sign in with it now.</p><a className="btn main" href="/">Sign in</a></Frame>;
  return <Frame title="Choose a password"><form onSubmit={async e => { e.preventDefault(); const f = new FormData(e.currentTarget); if (f.get('a') !== f.get('b')) return setErr('The two passwords do not match'); setBusy(true); try { await api('/auth/reset', 'POST', { token, password: f.get('a') }); setOk(true); } catch (x: any) { setErr(x.fields?.password ?? x.message); } finally { setBusy(false); } }}>
    <div className="field"><label htmlFor="a">New password</label><input id="a" name="a" type="password" autoComplete="new-password" required /><p className="help">At least 10 characters, with letters and numbers or symbols</p></div>
    <div className="field"><label htmlFor="b">Type it again</label><input id="b" name="b" type="password" autoComplete="new-password" required /></div>{err && <p className="err" role="alert">{err}</p>}<button className="btn main" disabled={busy}>Save password</button></form></Frame>;
}
