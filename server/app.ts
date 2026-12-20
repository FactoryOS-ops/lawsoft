import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import * as auth from './auth.ts';
import { asSystem, asUser, HttpError, type Row } from './db.ts';
import { need, scopes, visible, writable, type Ctx } from './engine/access.ts';
import { loadConfig } from './engine/config.ts';
import { generate } from './engine/documents.ts';
import * as rec from './engine/records.ts';
import { canRun, run } from './engine/reports.ts';
import type { Condition } from './engine/types.ts';
import { format, localDate, UUID } from './engine/values.ts';
import { fileType, getFile, MAX_FILE, putFile, readLink, signLink } from './storage.ts';

const COOKIE = 'lawsoft', PROD = process.env.NODE_ENV === 'production';
const ORIGIN = new URL(process.env.APP_URL || 'http://localhost:3000').origin;
export const app = new Hono().basePath('/api');

app.onError((e, c) => {
  if (e instanceof HttpError) return c.json({ error: e.message, fields: e.fields }, e.status);
  console.error(e);
  return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
});
app.notFound(c => c.json({ error: 'Not found' }, 404));
app.use(async (c, next) => {
  // Another website cannot send this header, so it cannot act for a signed-in person.
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    if (c.req.header('x-lawsoft') !== '1' || (origin && origin !== ORIGIN)) throw new HttpError(403, 'This request did not come from LawSoft');
  }
  c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff');
  await next();
});
app.use(bodyLimit({ maxSize: MAX_FILE + 100_000, onError: () => { throw new HttpError(413, 'Files can be up to 25 MB'); } }));

const ip = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'local';
const json = async (c: Context): Promise<Row> => { const b = await c.req.json().catch(() => null); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'The request was not understood'); return b; };
const cookie = (c: Context, t: string) => setCookie(c, COOKIE, t, { httpOnly: true, sameSite: 'Lax', secure: PROD, path: '/', maxAge: 12 * 3600 });

/** Checks the login and the firm, opens a row-secured transaction, then calls the engine. */
async function inFirm<T>(c: Context, fn: (x: Ctx, s: auth.Session) => Promise<T>): Promise<T> {
  const s = await auth.session(getCookie(c, COOKIE));
  return asUser(s, async q => {
    const { cfg, tenant } = await loadConfig(q, s.tenantId);
    c.header('X-Config-Version', cfg.version);
    return fn({ tenantId: s.tenantId, userId: s.userId, audience: s.audience, clientId: s.clientId, q, cfg, tenant, roles: s.roles, userName: s.userName, lang: s.lang,
      env: { today: localDate(cfg.timezone), me: s.userId } }, s);
  });
}
const isAdmin = (x: Ctx) => x.audience === 'staff' && x.roles.some(r => x.cfg.raw.roles[r]?.admin);
/** The entity a portal login belongs to: the top of the client_path links. */
const portalRoot = (x: Ctx, e: string) => x.cfg.relations.some(l => l.client_path && l.to === e) && !x.cfg.relations.some(l => l.client_path && l.from === e);
const adminOnly = (x: Ctx) => { if (!isAdmin(x)) throw new HttpError(403, 'Only the firm admin can do this'); };

// ---------------------------------------------------------------- logins
app.post('/auth/login', async c => { const b = await json(c), r = await auth.login(b.email, b.password, ip(c)); if (r.token) { cookie(c, r.token); return c.json({ ok: true }); } return c.json(r); });
app.post('/auth/verify', async c => { const b = await json(c); cookie(c, await auth.verifyCode(b.challenge, b.code)); return c.json({ ok: true }); });
app.post('/auth/logout', async c => { const t = getCookie(c, COOKIE); if (t) await auth.endSession(t); deleteCookie(c, COOKIE, { path: '/' }); return c.json({ ok: true }); });
app.post('/auth/forgot', async c => { await auth.sendReset((await json(c)).email, ip(c)); return c.json({ ok: true }); });
app.post('/auth/reset', async c => { const b = await json(c); await auth.resetPassword(b.token, b.password); return c.json({ ok: true }); });
app.post('/auth/switch', async c => { const t = getCookie(c, COOKIE)!, s = await auth.session(t); await auth.switchFirm(t, s, (await json(c)).firm); return c.json({ ok: true }); });

// ---------------------------------------------------------------- what to draw: the configuration this person may see
app.get('/bootstrap', c => inFirm(c, async (x, s) => {
  const { cfg } = x, staff = x.audience === 'staff';
  const entities: Row = {};
  for (const [key, e] of Object.entries(cfg.entities)) {
    if (!scopes(x, key, 'view').length) continue;
    const create = scopes(x, key, 'create').length > 0, mayCreate = writable(x, key, 'create'), mayEdit = writable(x, key, 'edit');
    entities[key] = { label: cfg.t(x.lang, `entity.${key}`, e.label), plural: cfg.t(x.lang, `entities.${key}`, e.plural), icon: e.icon, links: e.links, portal_login: staff && portalRoot(x, key), can_create: create, can_export: scopes(x, key, 'export').length > 0,
      fields: visible(x, key).map(f => ({ key: f.key, label: cfg.t(x.lang, `field.${key}.${f.key}`, f.label), type: f.type, result: f.result, enum: f.enum, to: f.to,
        ...(staff ? { help: f.help, required: f.required, required_when: f.required_when, required_unless: f.required_unless, default: f.default, create: mayCreate.has(f.key), edit: mayEdit.has(f.key) } : {}) })),
      states: !staff && !cfg.portal(key)?.show_state ? [] : cfg.states(key).map(z => ({ key: z.key, label: cfg.t(x.lang, `state.${key}.${z.key}`, z.label), final: !!z.final })) };
  }
  const enums: Row = {};
  for (const f of Object.values(entities).flatMap((e: any) => e.fields)) if (f.enum) enums[f.enum] ??= cfg.options(f.enum).map(o => ({ value: o.value, label: cfg.t(x.lang, `option.${f.enum}.${o.value}`, o.label) }));
  const { rows: [n] } = await x.q.query(`select count(*)::int as n from notifications where read_at is null and channel = 'in_app'`);
  const views = cfg.raw.view_definitions;
  return c.json({ version: cfg.version, audience: x.audience, admin: isAdmin(x), today: x.env.today, lang: x.lang, languages: cfg.settings.languages ?? ['en'],
    firm: { name: cfg.settings.firm_name ?? x.tenant.name, staging: !!(x.tenant as any).staging_of }, firms: s.firms, firm_id: x.tenantId,
    me: { id: s.userId, name: s.userName, email: s.email, roles: x.roles.map(r => cfg.raw.roles[r]?.label ?? r) }, unread: n.n, entities, enums,
    labels: Object.fromEntries(Object.entries(cfg.raw.translations).filter(([k]) => k.startsWith(`${x.lang}:ui.`) || k.startsWith(`${x.lang}:feed.`)).map(([k, v]) => [k.slice(x.lang.length + 1), v.text])),
    views: staff ? Object.fromEntries(Object.entries(views).filter(([k]) => k !== 'portal')) : { portal: views.portal },
    templates: staff ? Object.entries(cfg.raw.document_templates).filter(([, t]) => t.roles.some((r: string) => x.roles.includes(r))).map(([key, t]) => ({ key, label: t.label, entity: t.entity, output: t.output })) : [],
    reports: staff ? Object.entries(cfg.raw.report_definitions).filter(([, r]) => canRun(x, r)).map(([key, r]) => ({ key, label: r.label })) : [],
    roles: isAdmin(x) ? Object.entries(cfg.raw.roles).filter(([, r]) => !r.portal).map(([key, r]) => ({ key, label: r.label })) : [] });
}));

// ---------------------------------------------------------------- records of any kind
function listOptions(c: Context, x: Ctx, entity: string): rec.ListOptions {
  const filters: Condition[] = [], reserved = ['q', 'sort', 'limit', 'offset'];
  for (const [k, values] of Object.entries(c.req.queries()) as [string, string[]][]) {
    if (reserved.includes(k)) continue;
    const m = /^(\w+?)(?:\.(gte|lte))?$/.exec(k); if (!m) throw new HttpError(400, 'Unknown filter');
    const bool = x.cfg.field(entity, m[1])?.type === 'bool';
    filters.push(m[2] ? { field: m[1], op: m[2] as 'gte', value: values[0] } : bool ? { field: m[1], op: 'eq', value: values[0] === 'true' } : { field: m[1], op: 'in', value: values });
  }
  return { search: c.req.query('q'), filters, sort: c.req.query('sort'), limit: Number(c.req.query('limit') ?? 50), offset: Number(c.req.query('offset') ?? 0) };
}
app.get('/records/:entity', c => inFirm(c, async x => c.json(await rec.list(x, c.req.param('entity'), listOptions(c, x, c.req.param('entity'))))));
app.post('/records/:entity', c => inFirm(c, async x => c.json({ id: await rec.create(x, c.req.param('entity'), (await json(c)).data ?? {}) }, 201)));
app.get('/records/:entity/:id', c => inFirm(c, async x => c.json(await rec.get(x, c.req.param('entity'), c.req.param('id')))));
app.patch('/records/:entity/:id', c => inFirm(c, async x => { const b = await json(c); await rec.update(x, c.req.param('entity'), c.req.param('id'), b.data ?? {}, b.rev); return c.json({ ok: true }); }));
app.delete('/records/:entity/:id', c => inFirm(c, async x => { await rec.remove(x, c.req.param('entity'), c.req.param('id')); return c.json({ ok: true }); }));
app.post('/records/:entity/:id/move', c => inFirm(c, async x => { const b = await json(c); await rec.transition(x, c.req.param('entity'), c.req.param('id'), String(b.to), b.data ?? {}, b.rev); return c.json({ ok: true }); }));
app.get('/records/:entity/:id/related', c => inFirm(c, async x => c.json(await rec.related(x, c.req.param('entity'), c.req.param('id')))));
app.get('/records/:entity/:id/history', c => inFirm(c, async x => c.json(await rec.history(x, c.req.param('entity'), c.req.param('id')))));

app.get('/export/:entity', c => inFirm(c, async x => {
  const e = c.req.param('entity'); const s = need(x, e, 'export');
  if (!s.includes('all')) throw new HttpError(403, 'Your role does not allow this');
  const { rows } = await rec.list(x, e, { ...listOptions(c, x, e), limit: null });
  const fields = visible(x, e).filter(f => f.type !== 'file'), states = x.cfg.states(e);
  // A leading = + - @ would run as a formula in a spreadsheet.
  const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) && !/^[-+]?[\d.]+$/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
  const lines = [[...fields.map(f => f.label), ...(states.length ? ['Stage'] : [])], ...rows.map(r => [...fields.map(f => ['money', 'number', 'computed'].includes(f.type) ? String(r.data[f.key] ?? '') : f.type === 'date' ? r.data[f.key] ?? '' : r.refs[f.key] ?? format(f, r.data[f.key], (n, v) => x.cfg.options(n).find(o => o.value === v)?.label ?? v)), ...(states.length ? [states.find(z => z.key === r.state)?.label ?? ''] : [])])];
  await rec.audit(x, 'export', e, null, { rows: rows.length });
  c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Content-Disposition', `attachment; filename="${e}-${x.env.today}.csv"`);
  return c.body('\ufeff' + lines.map(l => l.map(cell).join(',')).join('\r\n'));
}));

app.get('/people', c => inFirm(c, async x => {
  if (x.audience !== 'staff') throw new HttpError(403, 'That is not available');
  return c.json((await x.q.query('select distinct u.id, u.name from users u join user_roles r on r.user_id = u.id where r.tenant_id = $1 and r.client_record_id is null and u.active order by 2', [x.tenantId])).rows);
}));

// ---------------------------------------------------------------- files
app.post('/files', c => inFirm(c, async x => {
  if (x.audience !== 'staff') throw new HttpError(403, 'That is not available');
  const f = (await c.req.parseBody()).file;
  if (!(f instanceof File)) throw new HttpError(400, 'Choose a file');
  if (f.size > MAX_FILE) throw new HttpError(413, 'Files can be up to 25 MB');
  const bytes = new Uint8Array(await f.arrayBuffer()), name = f.name.replace(/[\x00-\x1f/\\]/g, ' ').slice(-200), mime = fileType(name, bytes);
  if (!mime) throw new HttpError(422, 'Upload a PDF, Word, Excel, JPG, PNG or text file');
  const { rows: [r] } = await x.q.query('insert into files (tenant_id, name, mime, size, storage_path, uploaded_by) values ($1,$2,$3,$4,$5,$6) returning id', [x.tenantId, name, mime, f.size, await putFile(x.tenantId, bytes), x.userId]);
  return c.json({ id: r.id, name, size: f.size });
}));
/** The person must be able to open the record, and see the field, that the file belongs to. */
async function openFile(x: Ctx, id: string) {
  const { rows: [f] } = UUID.test(id) ? await x.q.query('select f.*, r.entity from files f join records r on r.id = f.record_id where f.id = $1', [id]) : { rows: [] };
  if (!f || !visible(x, f.entity).some(v => v.key === f.field)) throw new HttpError(404, 'Not found');
  const row = await rec.fetchRow(x, f.entity, f.record_id);
  if (row.data[f.field] !== f.id) throw new HttpError(404, 'Not found');
  return f;
}
app.get('/files/:id/link', c => inFirm(c, async x => { const f = await openFile(x, c.req.param('id')); return c.json({ url: `/api/download/${signLink(f.id)}` }); }));
app.get('/download/:token', c => inFirm(c, async x => { // the link expires, and still needs the right person to be signed in
  const id = readLink(c.req.param('token')); if (!id) throw new HttpError(404, 'This download link has expired. Go back and choose the file again.');
  const f = await openFile(x, id);
  await rec.audit(x, 'download', f.entity, f.record_id, { name: f.name });
  c.header('Content-Type', f.mime); c.header('Content-Disposition', `attachment; filename="${f.name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  return c.body(new Uint8Array(await getFile(f.storage_path)));
}));
app.post('/templates/:key', c => inFirm(c, async x => {
  if (x.audience !== 'staff') throw new HttpError(403, 'That is not available');
  const b = await json(c); return c.json(await generate(x, c.req.param('key'), String(b.record_id), b.format === 'pdf' ? 'pdf' : 'docx'), 201);
}));

// ---------------------------------------------------------------- reports, dashboard, messages
app.get('/reports/:key', c => inFirm(c, async x => c.json(await run(x, c.req.param('key')))));
app.get('/dashboard', c => inFirm(c, async x => {
  const d = Object.entries(x.cfg.raw.dashboard_definitions).sort((a, b) => a[1].order - b[1].order).find(([role]) => x.roles.includes(role))?.[1], tiles = [];
  for (const t of d?.tiles ?? []) { const r = x.cfg.report(t.report); if (r && canRun(x, r)) { const out = await run(x, t.report); tiles.push({ ...t, ...out, count: out.rows.length, rows: t.show === 'list' ? out.rows.slice(0, 8) : [] }); } }
  return c.json({ tiles });
}));
app.get('/notifications', c => inFirm(c, async x => c.json((await x.q.query(`select id, body, entity, record_id, created_at, read_at from notifications where channel = 'in_app' order by created_at desc limit 100`)).rows)));
app.post('/notifications/read', c => inFirm(c, async x => { await x.q.query('update notifications set read_at = now() where read_at is null'); return c.json({ ok: true }); }));

// ---------------------------------------------------------------- people and audit
app.patch('/me', async c => {
  const b = await json(c);
  const s = await inFirm(c, async (x, s) => { if (!(x.cfg.settings.languages ?? ['en']).includes(b.lang)) throw new HttpError(400, 'That language is not available'); return s; });
  
  await asSystem(q => q.query('update users set lang = $2 where id = $1', [s.userId, b.lang]));
  return c.json({ ok: true });
});
app.get('/team', c => inFirm(c, async x => {
  adminOnly(x);
  const { rows } = await x.q.query(`select u.id, u.name, u.email, u.active, array_agg(r.role order by r.role) as roles, max(r.client_record_id::text) as client_id, max(rec.title) as client
    from users u join user_roles r on r.user_id = u.id left join records rec on rec.id = r.client_record_id where r.tenant_id = $1 group by u.id order by max(r.client_record_id::text) nulls first, u.name`, [x.tenantId]);
  return c.json(rows);
}));
app.post('/team', async c => {
  const b = await json(c);
  const s = await inFirm(c, async (x, s) => {
    adminOnly(x);
    if (!Array.isArray(b.roles) || !b.roles.length || b.roles.some((r: any) => !Object.hasOwn(x.cfg.raw.roles, r) || x.cfg.raw.roles[r].portal)) throw new HttpError(422, 'Some details need attention', { roles: 'Choose a role' });
    return s;
  });
  await auth.invite(s.tenantId, s.userId, { email: b.email, name: b.name, roles: [...new Set<string>(b.roles)] });
  return c.json({ ok: true }, 201);
});
/** A portal login is tied to one client record, so it can never be pointed at anything else. */
app.post('/portal-access', async c => {
  const b = await json(c);
  const p = await inFirm(c, async (x, s) => {
    adminOnly(x);
    const { rows: [r] } = UUID.test(b.record_id) ? await x.q.query('select id, entity, data, title from records where id = $1 and deleted_at is null', [b.record_id]) : { rows: [] };
    if (!r || !portalRoot(x, r.entity)) throw new HttpError(400, 'Portal access is given from a client record');
    if (!r.data.email) throw new HttpError(422, 'Add an email address to this client first');
    const role = Object.entries(x.cfg.raw.roles).find(([, v]) => v.portal)![0];
    return { s, r, role };
  });
  await auth.invite(p.s.tenantId, p.s.userId, { email: p.r.data.email, name: p.r.title, roles: [p.role], clientRecordId: p.r.id });
  return c.json({ ok: true }, 201);
});
app.delete('/team/:id', async c => {
  const id = c.req.param('id'), s = await inFirm(c, async (x, s) => { adminOnly(x); if (!UUID.test(id)) throw new HttpError(404, 'Not found'); if (id === s.userId) throw new HttpError(400, 'You cannot remove your own access'); return s; });
  
  await asSystem(async q => {
    const { rowCount } = await q.query('delete from user_roles where user_id = $1 and tenant_id = $2', [id, s.tenantId]);
    if (!rowCount) throw new HttpError(404, 'Not found');
    await q.query('delete from sessions where user_id = $1 and tenant_id = $2', [id, s.tenantId]);
    await q.query(`insert into audit_log (tenant_id, user_id, action, detail) select $1, $2, 'remove_access', jsonb_build_object('name', name) from users where id = $3`, [s.tenantId, s.userId, id]);
  });
  return c.json({ ok: true });
});
app.get('/audit', c => inFirm(c, async x => {
  adminOnly(x);
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  return c.json((await x.q.query(`select a.id, a.at, a.action, a.entity, a.record_id, app_user_name(a.user_id) as who, r.title, a.detail from audit_log a left join records r on r.id = a.record_id where a.tenant_id = $1 and a.id < $2 order by a.id desc limit 100`, [x.tenantId, before])).rows
    .map((r: Row) => ({ ...r, detail: undefined, by_rule: !!r.detail.by_rule, from: r.detail.from, to: r.detail.to, name: r.detail.name ?? r.detail.note, fields: Object.keys(r.detail.changes ?? {}) })));
}));
app.get('/health', c => c.json({ ok: true }));
