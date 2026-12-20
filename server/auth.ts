import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { asSystem, HttpError, type Q, type Row, type Scope } from './db.ts';
import { sendEmail } from './notify.ts';

export const DEV = process.env.NODE_ENV === 'development';
const APP = process.env.APP_URL || 'http://localhost:3000';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const N = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const derive = (pw: string, salt: Buffer) => new Promise<Buffer>((ok, no) => scrypt(pw, salt, 32, N, (e, k) => e ? no(e) : ok(k)));

export async function hashPassword(pw: string) { const salt = randomBytes(16); return `${salt.toString('hex')}:${(await derive(pw, salt)).toString('hex')}`; }
async function checkPassword(pw: string, stored: string | null) {
  const [salt, key] = (stored ?? `${'0'.repeat(32)}:${'0'.repeat(64)}`).split(':'); // same work for unknown people
  return timingSafeEqual(await derive(pw, Buffer.from(salt, 'hex')), Buffer.from(key, 'hex')) && !!stored;
}
export function strongPassword(pw: unknown): asserts pw is string {
  if (typeof pw !== 'string' || pw.length < 10 || pw.length > 200) throw new HttpError(422, 'Some details need attention', { password: 'Use at least 10 characters' });
  if (!/\p{L}/u.test(pw) || !/[^\p{L}]/u.test(pw)) throw new HttpError(422, 'Some details need attention', { password: 'Mix letters with numbers or symbols' });
}

async function limit(key: string, max: number) {
  const n = await asSystem(async q => {
    await q.query(`delete from login_attempts where at < now() - interval '1 day'`);
    await q.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [key]);
    const { rows: [r] } = await q.query(`select count(*)::int as n from login_attempts where key = $1 and at > now() - interval '15 minutes'`, [key]);
    if (r.n < max) await q.query('insert into login_attempts (key) values ($1)', [key]);
    return r.n;
  });
  if (n >= max) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
}

const rolesOf = async (q: Q, userId: string) => (await q.query(`select r.tenant_id, r.role, r.client_record_id, t.name from user_roles r join tenants t on t.id = r.tenant_id where r.user_id = $1 order by t.staging_of nulls first, t.name`, [userId])).rows;

/** Step one: password. Staff then need a one-time code. Clients go straight in. */
export async function login(email: string, password: string, ip: string) {
  const key = String(email ?? '').trim().toLowerCase().slice(0, 200);
  await limit(`ip:${ip}`, 60); await limit(`login:${key}`, 8);
  const { user, roles } = await asSystem(async q => {
    const { rows: [user] } = await q.query('select * from users where email = $1 and active', [key]);
    return { user, roles: user ? await rolesOf(q, user.id) : [] };
  });
  const ok = await checkPassword(String(password ?? '').slice(0, 200), user?.password_hash ?? null);
  if (!ok || !roles.length) throw new HttpError(401, 'That email and password do not match');
  await asSystem(q => q.query('delete from login_attempts where key = $1', [`login:${key}`]));
  if (roles.some(r => !r.client_record_id)) {
    await limit(`otp:${user.id}`, 10);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const id = await challenge(user.id, 'otp', code, 10);
    await sendEmail(user.email, 'Your LawSoft sign-in code', `Your sign-in code is ${code}. It works for 10 minutes.\n\nIf you did not try to sign in, change your password.`);
    return { challenge: id, ...(DEV && !process.env.SMTP_URL ? { dev_code: code } : {}) };
  }
  return { token: await startSession(user.id, roles[0].tenant_id) };
}
async function challenge(userId: string, kind: string, secret: string, minutes: number) {
  return asSystem(async q => {
    await q.query('update login_challenges set used_at = now() where user_id = $1 and kind = $2 and used_at is null', [userId, kind]);
    return (await q.query(`insert into login_challenges (user_id, kind, secret_hash, expires_at) values ($1,$2,$3, now() + $4 * interval '1 minute') returning id`, [userId, kind, sha(secret), minutes])).rows[0].id as string;
  });
}
export async function verifyCode(id: string, code: string) {
  const userId = await asSystem(async q => {
    const { rows: [c] } = await q.query(`update login_challenges set tries = tries + 1 where id::text = $1 and kind = 'otp' and used_at is null and expires_at > now() and tries < 5 returning *`, [String(id)]);
    if (!c) return null;
    if (c.secret_hash !== sha(String(code ?? '').trim())) return false;
    await q.query('update login_challenges set used_at = now() where id = $1', [c.id]);
    return c.user_id as string;
  });
  if (userId === null) throw new HttpError(401, 'That code has expired. Sign in again for a new one.');
  if (userId === false) throw new HttpError(401, 'That code is not right');
  const [first] = await asSystem(q => rolesOf(q, userId));
  if (!first) throw new HttpError(401, 'This account has no firm');
  return startSession(userId, first.tenant_id);
}
async function startSession(userId: string, tenantId: string) {
  const token = randomBytes(32).toString('base64url');
  await asSystem(async q => {
    await q.query('delete from sessions where expires_at < now()');
    await q.query(`insert into sessions (token_hash, user_id, tenant_id, expires_at) values ($1,$2,$3, now() + interval '12 hours')`, [sha(token), userId, tenantId]);
    await q.query(`insert into audit_log (tenant_id, user_id, action) values ($1,$2,'sign_in')`, [tenantId, userId]);
  });
  return token;
}
export const endSession = (token: string) => asSystem(q => q.query('delete from sessions where token_hash = $1', [sha(token)]));

export interface Session extends Scope { userId: string; roles: string[]; userName: string; email: string; lang: string; firms: { id: string; name: string }[] }
/** Who is this? Read from the database on every request, so removing someone takes effect at once. */
export async function session(token: string | undefined): Promise<Session> {
  const found = token && await asSystem(async q => {
    const { rows: [s] } = await q.query(`select s.tenant_id, u.id, u.name, u.email, u.lang from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now() and u.active`, [sha(token)]);
    return s ? { s, all: await rolesOf(q, s.id) } : null;
  });
  const here = found ? found.all.filter((r: Row) => r.tenant_id === found.s.tenant_id) : [];
  if (!found || !here.length) throw new HttpError(401, 'Please sign in');
  const client = here.find((r: Row) => r.client_record_id); // any client link makes the whole session a client session
  return { tenantId: found.s.tenant_id, userId: found.s.id, userName: found.s.name, email: found.s.email, lang: found.s.lang,
    audience: client ? 'client' : 'staff', clientId: client?.client_record_id ?? null, roles: client ? [] : here.map((r: Row) => r.role),
    firms: [...new Map(found.all.map((r: Row) => [r.tenant_id, { id: r.tenant_id, name: r.name }])).values()] };
}
export async function switchFirm(token: string, s: Session, tenantId: string) {
  if (!s.firms.some(f => f.id === tenantId)) throw new HttpError(403, 'You do not belong to that firm');
  await asSystem(q => q.query('update sessions set tenant_id = $2 where token_hash = $1', [sha(token), tenantId]));
}

/** Used for both a forgotten password and a first invitation. Always answers the same way. */
export async function sendReset(email: string, ip: string) {
  const key = String(email ?? '').trim().toLowerCase().slice(0, 200);
  await limit(`reset:${ip}`, 20); await limit(`reset:${key}`, 4);
  const user = await asSystem(async q => (await q.query('select id, email from users where email = $1 and active', [key])).rows[0]);
  if (user) await sendEmail(user.email, 'Reset your LawSoft password', `Choose a new password here:\n${await resetLink(user.id, 60)}\n\nThe link works for one hour. If you did not ask for it, ignore this message.`);
}
export async function resetLink(userId: string, minutes: number) { const secret = randomBytes(32).toString('base64url'); await challenge(userId, 'reset', secret, minutes); return `${APP}/reset#${secret}`; }
export async function resetPassword(secret: string, password: unknown) {
  strongPassword(password);
  const hash = await hashPassword(password);
  await asSystem(async q => {
    const { rows: [c] } = await q.query(`update login_challenges set used_at = now() where kind = 'reset' and secret_hash = $1 and used_at is null and expires_at > now() returning user_id`, [sha(String(secret))]);
    if (!c) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.');
    await q.query('update users set password_hash = $2 where id = $1', [c.user_id, hash]);
    await q.query('delete from sessions where user_id = $1', [c.user_id]);
  });
}

/** Add a colleague, or give a client a portal login. Both receive a link to choose their own password. */
export async function invite(tenantId: string, by: string, p: { email: string; name: string; roles: string[]; clientRecordId?: string }) {
  const email = String(p.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(422, 'Some details need attention', { email: 'Enter a valid email address' });
  if (!p.name?.trim()) throw new HttpError(422, 'Some details need attention', { name: 'This is required' });
  const { userId, firm, isNew } = await asSystem(async q => {
    const { rows: [firm] } = await q.query('select * from tenants where id = $1', [tenantId]);
    const { rows: [old] } = await q.query('select * from users where email = $1', [email]);
    if (old && (await q.query('select 1 from user_roles where user_id = $1 and (client_record_id is not null) <> $2', [old.id, !!p.clientRecordId])).rowCount)
      throw new HttpError(422, 'Some details need attention', { email: 'This email already has a different kind of account' });
    if (old && (await q.query('select 1 from user_roles where user_id = $1 and tenant_id = $2', [old.id, tenantId])).rowCount) throw new HttpError(422, 'Some details need attention', { email: 'This person already has an account here' });
    const userId = old?.id ?? (await q.query('insert into users (email, name) values ($1,$2) returning id', [email, p.name.trim().slice(0, 200)])).rows[0].id;
    for (const r of p.roles) await q.query('insert into user_roles (user_id, tenant_id, role, client_record_id) values ($1,$2,$3,$4)', [userId, tenantId, r, p.clientRecordId ?? null]);
    await q.query(`insert into audit_log (tenant_id, user_id, action, record_id, detail) values ($1,$2,'invite',$3,$4)`, [tenantId, by, p.clientRecordId ?? null, JSON.stringify({ name: p.name, roles: p.roles })]);
    return { userId, firm, isNew: !old?.password_hash };
  });
  const body = isNew ? `${firm.name} has set up a LawSoft account for you.\n\nChoose your password here:\n${await resetLink(userId, 7 * 24 * 60)}\n\nThe link works for seven days.` : `${firm.name} has given you access. Sign in at ${APP}/login`;
  await sendEmail(email, `Your account with ${firm.name}`, body);
  return userId;
}
