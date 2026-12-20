// The gate tests from the blueprint's build plan, plus the security promises. Runs on a throwaway Postgres.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'lawsoft-'));
Object.assign(process.env, { NODE_ENV: 'development', DATA_DIR: dir, SMTP_URL: '', APP_URL: 'http://localhost:3000', DATABASE_URL: 'postgresql://postgres:lawsoft-local@localhost:54330/lawsoft' });
const pg = await (await import('../scripts/local-db.ts')).startLocalDb(join(dir, 'pg'), 54330);
const { asSystem, asUser, migrate, pool } = await import('../server/db.ts');
const { app } = await import('../server/app.ts');
const { publish, rollback, ConfigRejected } = await import('../server/engine/config.ts');
const { installPack, makeStaging, restoreFirm } = await import('../server/firms.ts');
const { DEMO_PASSWORD, seedDemo, addPerson } = await import('../scripts/demo.ts');
const { dumpFirm, runJobs, sweep, backups } = await import('../server/jobs.ts');
const { addDays, evalFormula, localDate } = await import('../server/engine/values.ts');

let d: any, today: string;
const who: Record<string, (method: string, path: string, body?: any) => Promise<{ status: number; body: any; res: Response }>> = {};
async function signIn(email: string) {
  let cookie = '';
  const call = async (method: string, path: string, body?: any) => {
    const form = body instanceof FormData;
    const res = await app.request('/api' + path, { method, headers: { cookie, 'x-lawsoft': '1', ...(body && !form ? { 'content-type': 'application/json' } : {}) }, body: body ? form ? body : JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, res, body: type.includes('json') ? await res.json() as any : Buffer.from(await res.arrayBuffer()) as any};
  };
  const a = await call('POST', '/auth/login', { email, password: DEMO_PASSWORD });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  if (a.body.challenge) assert.equal((await call('POST', '/auth/verify', { challenge: a.body.challenge, code: a.body.dev_code })).status, 200);
  return call;
}

before(async () => {
  await migrate(); await migrate(); // safe to repeat
  await installPack('law-firm', 'test');
  d = await seedDemo(); today = localDate('Asia/Kolkata');
  await addPerson(d.t, 'client2@raohegde.test', 'Farhan Qureshi', 'client', d.clients[1]);
  for (const n of ['admin', 'lawyer', 'lawyer2', 'junior', 'clerk', 'client', 'client2']) who[n] = await signIn(`${n}@raohegde.test`);
  who.other = await signIn('admin@mysuruchambers.test');
  await runJobs(1000);
});
after(async () => { await pool.end(); await pg.stop(); rmSync(dir, { recursive: true, force: true }); });

test('gate 2: one configuration row adds a field to the form, with no restart', async () => {
  const fields = async () => (await who.admin('GET', '/bootstrap')).body.entities.case.fields.map((f: any) => f.key);
  assert.ok(!(await fields()).includes('police_station'));
  await publish('rao-hegde', [{ table: 'field_definitions', key: 'case.police_station', spec: { label: 'Police station', type: 'text', searchable: true, filterable: true } }], 'test', 'add field');
  assert.ok((await fields()).includes('police_station'));
  const id = d.cases[3], now = (await who.admin('GET', `/records/case/${id}`)).body;
  assert.equal((await who.admin('PATCH', `/records/case/${id}`, { rev: now.rev, data: { police_station: 'Ulsoor Gate' } })).status, 200);
  assert.equal((await who.admin('GET', '/records/case?q=ulsoor')).body.total, 1);
  assert.ok(!(await who.other('GET', '/bootstrap')).body.entities.case.fields.some((f: any) => f.key === 'police_station'), 'another firm is not affected');
  await runJobs();
  assert.equal((await pool.query(`select count(*)::int n from jobs where status <> 'done'`)).rows[0].n, 0);
  assert.ok((await pool.query(`select 1 from pg_indexes where indexdef like '%police_station%'`)).rowCount, 'an index was built');
});

test('gate 3: 20 demo cases entered end to end', async () => {
  const r = (await who.admin('GET', '/records/case?limit=100')).body;
  assert.equal(r.total, 20);
  const c = r.rows.find((x: any) => x.id === d.cases[0]);
  assert.equal(c.data.balance, 20000); assert.equal(c.data.fees_paid, 40000);
  assert.match(c.title, /^Ananya Murthy v\. Skyline Homes/);
});

test('gate 4a: a client can never open a case that is not theirs', async () => {
  const mine = (await who.client('GET', '/records/case')).body;
  assert.deepEqual(mine.rows.map((r: any) => r.id).sort(), [d.cases[0], d.cases[1]].sort());
  const all = (await pool.query('select id, entity from records where tenant_id = $1', [d.t])).rows;
  const reach = new Set((await pool.query(`select id from records where id = $1 or id in (select from_id from record_links where to_id = $1) or id in (select l.from_id from record_links l join record_links p on p.from_id = l.to_id where p.to_id = $1)`, [d.clients[0]])).rows.map(r => r.id));
  for (const r of all) if (!reach.has(r.id)) {
    assert.notEqual((await who.client('GET', `/records/${r.entity}/${r.id}`)).status, 200, `${r.entity} leaked`);
  }
  for (const e of ['client', 'hearing', 'hearing_note', 'document', 'payment']) for (const r of (await who.client2('GET', `/records/${e}?limit=500`)).body.rows) assert.ok(r.id === d.clients[1] || [d.cases[2], d.cases[3]].includes(r.data.case), e);
  // The database refuses on its own, even when the API is bypassed.
  const raw = await asUser({ tenantId: d.t, userId: null, audience: 'client', clientId: d.clients[0] }, async q => (await q.query(`select id from records where entity = 'case'`)).rows);
  assert.equal(raw.length, 2);
});

test('the portal sends only what the visibility rules allow', async () => {
  const c = (await who.client('GET', `/records/case/${d.cases[0]}`)).body;
  assert.ok(!('summary' in c.data)); assert.ok(!('junior_lawyer' in c.data));
  const notes = (await who.client('GET', '/records/hearing_note')).body.rows;
  assert.equal(notes.length, 1); assert.deepEqual(Object.keys(notes[0].data).sort(), ['case', 'client_update']);
  const past = (await who.lawyer('GET', `/records/hearing?sort=date`)).body.rows.find((h: any) => h.data.case === d.cases[0]);
  const hidden = await who.lawyer('POST', '/records/hearing_note', { data: { hearing: past.id, note: 'SECRET strategy' } });
  assert.equal(hidden.status, 201);
  assert.equal((await who.client('GET', `/records/hearing_note/${hidden.body.id}`)).status, 404);
  assert.equal((await who.client('GET', '/records/hearing_note?q=SECRET')).body.total, 0);
  assert.equal((await who.client('GET', '/records/hearing_note?visible_to_client=false')).status, 403);
  for (const p of ['/records/task', `/records/case/${d.cases[0]}/history`, '/people', '/team', '/audit', '/reports/fees_pending', '/export/case']) assert.ok((await who.client('GET', p)).status >= 403, p);
  assert.equal((await who.client('POST', '/records/case', { data: {} })).status, 403);
  assert.equal((await who.client('PATCH', `/records/case/${d.cases[0]}`, { data: { fee_agreed: 1 } })).status, 403);
  assert.ok(!JSON.stringify((await who.client('GET', '/bootstrap')).body).includes('Internal notes'));
});

test('gate 4b: reminders fire on time, once each', async () => {
  const { rows: [h] } = await pool.query(`select id, data->>'date' as date from records where entity = 'hearing' and data->>'case' = $1 and data->>'date' > $2`, [d.cases[1], today]);
  const count = async () => (await pool.query(`select n.channel, array_agg(u.name order by u.name) as names from notifications n join users u on u.id = n.user_id where n.record_id = $1 and n.dedupe_key like 'hearing_tomorrow%' group by 1 order by 1`, [h.id])).rows;
  const eve = addDays(h.date, -1);
  await pool.query('update tenants set last_sweep = $1', [addDays(eve, -1)]);
  await sweep(new Date(`${eve}T06:59:00+05:30`)); await runJobs(2000);
  assert.deepEqual(await count(), [], 'not before 7:00');
  await sweep(new Date(`${eve}T07:00:30+05:30`)); await runJobs(2000);
  await sweep(new Date(`${eve}T07:01:30+05:30`)); await runJobs(2000);
  assert.deepEqual(await count(), ['email', 'in_app'].map(channel => ({ channel, names: ['Ananya Murthy', 'Suresh Babu', 'Vikram Hegde'] }))); // client, clerk, lead lawyer
  const n = (await who.client('GET', '/notifications')).body;
  assert.ok(n.some((x: any) => x.body.startsWith('Your next hearing is on')));
  assert.ok(readdirSync(join(dir, 'outbox')).map(f => readFileSync(join(dir, 'outbox', f), 'utf8')).some(m => m.includes('ananya') || m.includes('client@raohegde.test')));
});

test('a hearing note moves the case on and fills the diary', async () => {
  const id = d.cases[4], next = addDays(today, 21);
  const h = (await who.lawyer('GET', `/records/hearing?date=${today}`)).body.rows.find((x: any) => x.data.case === id);
  const r = await who.lawyer('POST', '/records/hearing_note', { data: { hearing: h.id, note: 'Witness examined', next_date: next, next_purpose: 'cross' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await who.lawyer('GET', `/records/hearing_note/${r.body.id}`)).body.data.case, id, 'the case came from the hearing');
  assert.equal((await who.lawyer('GET', `/records/case/${id}`)).body.data.next_hearing_date, next);
  const made = (await who.lawyer('GET', `/records/hearing?date=${next}`)).body.rows.filter((x: any) => x.data.case === id);
  assert.equal(made.length, 1); assert.equal(made[0].data.purpose, 'cross'); assert.equal(made[0].data.court, 'city_civil', 'the court was copied from the last hearing');
  assert.equal((await who.lawyer('POST', '/records/hearing_note', { data: { hearing: h.id, case: d.cases[2], note: 'x' } })).status, 422, 'a note cannot mix two cases');
});

test('firms are kept apart', async () => {
  assert.equal((await who.other('GET', '/records/case')).body.total, 1);
  assert.equal((await who.other('GET', `/records/case/${d.cases[0]}`)).status, 404);
  const mine = (await who.other('GET', '/records/client')).body.rows[0];
  assert.equal((await who.other('POST', '/records/case', { data: { client: d.clients[0], opposite_party: 'x', case_type: 'civil' } })).status, 422);
  await assert.rejects(asUser({ tenantId: d.other, userId: null, audience: 'staff', clientId: null }, q => q.query(`insert into records (tenant_id, entity, config_version) values ($1,'case','x')`, [d.t])), /row-level security/);
  await assert.rejects(asSystem(q => q.query(`insert into record_links (tenant_id, from_id, to_id, relation) values ($1,$2,$3,'x')`, [d.other, mine.id, d.cases[0]])), /foreign key/);
  const none = await asSystem(async q => { await q.query('set local role lawsoft_app'); return (await q.query('select 1 from records')).rowCount; });
  assert.equal(none, 0, 'no firm set means no rows');
  await assert.rejects(asUser({ tenantId: d.t, userId: null, audience: 'staff', clientId: null }, q => q.query('select password_hash from users')), /permission denied/);
});

test('roles limit rows, fields and moves', async () => {
  const c = (await who.clerk('GET', `/records/case/${d.cases[0]}`)).body;
  for (const k of ['fee_agreed', 'fees_paid', 'balance']) assert.ok(!(k in c.data), k);
  assert.equal((await who.clerk('PATCH', `/records/case/${d.cases[0]}`, { data: { fee_agreed: 1 } })).status, 403);
  assert.equal((await who.clerk('GET', '/records/case?sort=fee_agreed')).status, 403);
  assert.equal((await who.clerk('GET', '/records/payment')).status, 403);
  assert.equal((await who.clerk('GET', '/reports/fees_pending')).status, 404);
  assert.ok(!JSON.stringify((await who.clerk('GET', `/records/case/${d.cases[0]}/history`)).body).includes('fee_agreed'));
  assert.equal((await who.lawyer2('GET', `/records/case/${d.cases[0]}`)).status, 404, 'not assigned');
  const h = (await who.admin('GET', '/records/hearing')).body.rows.find((x: any) => x.data.case === d.cases[0]);
  assert.equal((await who.lawyer2('POST', '/records/hearing_note', { data: { hearing: h.id, note: 'x' } })).status, 422);
  assert.equal((await who.clerk('POST', `/records/case/${d.cases[1]}/move`, { to: 'evidence' })).status, 403);
  assert.equal((await who.junior('POST', '/records/case', { data: {} })).status, 403);
});

test('stages ask for what they need, and edits do not overwrite each other', async () => {
  const id = d.cases[13], rec = (await who.admin('GET', `/records/case/${id}`)).body;
  const bad = await who.admin('POST', `/records/case/${id}/move`, { to: 'disposed' });
  assert.equal(bad.status, 422); assert.deepEqual(Object.keys(bad.body.fields).sort(), ['disposal_date', 'outcome']);
  assert.equal((await who.admin('POST', `/records/case/${id}/move`, { to: 'disposed', data: { outcome: 'won', disposal_date: today }, rev: rec.rev })).status, 200);
  assert.equal((await who.admin('PATCH', `/records/case/${id}`, { rev: rec.rev, data: { judge: 'X' } })).status, 409);
  assert.equal((await who.admin('DELETE', `/records/case/${id}`)).status, 409, 'still has hearings');
});

test('configuration is checked against saved records, versioned and rolled back', async () => {
  const v = (await pool.query('select config_version v from tenants where id = $1', [d.t])).rows[0].v;
  await assert.rejects(publish('rao-hegde', [{ table: 'field_definitions', key: 'case.judge', spec: { label: 'Judge', type: 'text', required: true } }], 't', ''), (e: any) => e instanceof ConfigRejected && /have no case.judge/.test(e.message));
  await assert.rejects(publish('rao-hegde', [{ table: 'workflow_states', key: 'case.evidence', op: 'remove' }], 't', ''), ConfigRejected);
  await assert.rejects(publish('rao-hegde', [{ table: 'rule_definitions', key: 'x', spec: { entity: 'case', on: 'created', actions: [{ type: 'run_code', code: '1' }] } }], 't', ''), ConfigRejected);
  await publish('rao-hegde', [{ table: 'workflow_states', key: 'case.mediation', spec: { label: 'Mediation', order: 3.5 } }, { table: 'workflow_transitions', key: 'case.notice>mediation', spec: { roles: ['lawyer', 'admin'] } }], 't', 'mediation');
  assert.ok((await who.lawyer('GET', `/records/case/${d.cases[1]}`)).body.moves.some((m: any) => m.to === 'mediation'));
  await rollback('rao-hegde', v, 't');
  assert.ok(!(await who.lawyer('GET', `/records/case/${d.cases[1]}`)).body.moves.some((m: any) => m.to === 'mediation'));
  await assert.rejects(asUser({ tenantId: d.t, userId: d.admin, audience: 'staff', clientId: null }, q => q.query(`delete from field_definitions`)), /permission denied/);
});

test('files: private, typed, and shared only on purpose', async () => {
  const up = async (name: string, bytes: string) => { const f = new FormData(); f.set('file', new File([bytes], name)); return who.lawyer('POST', '/files', f); };
  assert.equal((await up('bad.exe', 'MZ')).status, 422); assert.equal((await up('fake.pdf', '<html>')).status, 422);
  const f = await up('order.pdf', '%PDF-1.4 test');
  const doc = await who.lawyer('POST', '/records/document', { data: { title: 'Interim order', case: d.cases[0], file: f.body.id } });
  assert.equal(doc.status, 201, JSON.stringify(doc.body));
  assert.equal((await who.lawyer('POST', '/records/document', { data: { title: 'Again', case: d.cases[2], file: f.body.id } })).status, 422);
  assert.equal((await who.client('GET', `/files/${f.body.id}/link`)).status, 404);
  await who.lawyer('PATCH', `/records/document/${doc.body.id}`, { data: { shared_with_client: true } });
  const link = await who.client('GET', `/files/${f.body.id}/link`);
  assert.equal(link.status, 200);
  const path = link.body.url.replace('/api', '');
  assert.equal((await who.client('GET', path)).body.toString(), '%PDF-1.4 test');
  assert.equal((await who.client2('GET', path)).status, 404, 'a copied link is useless to someone else');
  assert.equal((await who.client('GET', path.slice(0, -2) + 'xx')).status, 404);
});

test('documents are filled as Word and PDF', async () => {
  for (const format of ['docx', 'pdf']) for (const key of ['vakalatnama', 'indemnity_bond', 'affidavit', 'engagement']) {
    const r = await who.lawyer('POST', `/templates/${key}`, { record_id: d.cases[0], format });
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.deepEqual(r.body.missing, []);
    const url = (await who.lawyer('GET', `/files/${r.body.file_id}/link`)).body.url.replace('/api', '');
    assert.equal((await who.lawyer('GET', url)).body.subarray(0, 2).toString(), format === 'pdf' ? '%P' : 'PK');
  }
  assert.equal((await who.clerk('POST', '/templates/engagement', { record_id: d.cases[0] })).status, 404);
});

test('audit: every change and view of sensitive records, append-only', async () => {
  await who.junior('GET', `/records/client/${d.clients[0]}`);
  const log = (await who.admin('GET', '/audit')).body;
  assert.ok(log.some((a: any) => a.action === 'view' && a.who === 'Arjun Kulkarni'));
  assert.equal((await who.clerk('GET', '/audit')).status, 403);
  await assert.rejects(asSystem(q => q.query('delete from audit_log')), /append-only/);
  await assert.rejects(asSystem(q => q.query('update audit_log set action = $1', ['x'])), /append-only/);
});

test('logins: codes, rate limits, and other sites are refused', async () => {
  assert.equal((await app.request('/api/auth/login', { method: 'POST', body: '{}' })).status, 403);
  const post = (path: string, body: any) => app.request('/api/auth' + path, { method: 'POST', headers: { 'x-lawsoft': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ch = await (await post('/login', { email: 'clerk@raohegde.test', password: DEMO_PASSWORD })).json() as any;
  for (let i = 0; i < 5; i++) assert.equal((await post('/verify', { challenge: ch.challenge, code: 'nope' })).status, 401);
  assert.equal((await post('/verify', { challenge: ch.challenge, code: ch.dev_code })).status, 401, 'locked after five tries');
  let last = 0; for (let i = 0; i < 9; i++) last = (await post('/login', { email: 'junior@raohegde.test', password: 'wrong' })).status;
  assert.equal(last, 429);
});

test('people: portal invitation and removal', async () => {
  const r = await who.admin('POST', '/portal-access', { record_id: d.clients[2] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const mail = readdirSync(join(dir, 'outbox')).map(f => readFileSync(join(dir, 'outbox', f), 'utf8')).find(m => m.startsWith('To: lakshmi@example.test'))!;
  const token = /reset#(\S+)/.exec(mail)![1];
  const post = (password: string) => app.request('/api/auth/reset', { method: 'POST', headers: { 'x-lawsoft': '1', 'content-type': 'application/json' }, body: JSON.stringify({ token, password }) });
  assert.equal((await post('short')).status, 422); assert.equal((await post(DEMO_PASSWORD)).status, 200); assert.equal((await post(DEMO_PASSWORD)).status, 400);
  const lakshmi = await signIn('lakshmi@example.test');
  assert.equal((await lakshmi('GET', '/records/case')).body.total, 2);
  const id = (await who.admin('GET', '/team')).body.find((p: any) => p.email === 'lakshmi@example.test').id;
  await who.admin('DELETE', `/team/${id}`);
  assert.equal((await lakshmi('GET', '/records/case')).status, 401, 'access ends at once');
  assert.equal((await who.clerk('POST', '/team', { email: 'a@b.test', name: 'A', roles: ['admin'] })).status, 403);
});

test('staging copy is separate, and backups restore', async () => {
  const slug = await makeStaging('rao-hegde');
  await publish(slug, [{ table: 'field_definitions', key: 'case.trial', spec: { label: 'Trial', type: 'text' } }], 't', '');
  assert.ok(!(await who.admin('GET', '/bootstrap')).body.entities.case.fields.some((f: any) => f.key === 'trial'));
  await backups(new Date('2027-01-05T06:00:00Z'));
  const dump = JSON.parse(readFileSync(join(dir, 'backups', 'mysuru-chambers', '2027-01-05.json'), 'utf8'));
  const count = async () => (await pool.query('select (select count(*) from records where tenant_id = $1)::int r, (select count(*) from audit_log where tenant_id = $1)::int a, (select count(*) from tenant_settings where tenant_id = $1)::int s', [d.other])).rows[0];
  const was = await count();
  await assert.rejects(restoreFirm(dump), /already here/);
  // Wipe the firm the way a disaster would, then bring it back.
  await pool.query('alter table audit_log disable trigger audit_append_only');
  for (const t of ['sessions', 'notifications', 'jobs', 'events', 'audit_log', 'files', 'user_roles', 'record_links', 'records', 'config_versions', 'tenant_settings']) await pool.query(`delete from ${t} where tenant_id = $1`, [d.other]);
  await pool.query('delete from tenants where id = $1', [d.other]); await pool.query('alter table audit_log enable trigger audit_append_only');
  await restoreFirm(dump);
  assert.deepEqual(await count(), was);
  const back = await signIn('admin@mysuruchambers.test');
  assert.equal((await back('GET', '/records/case')).body.rows[0].title, 'Ravi Kumar v. City Corporation');
  assert.equal((await dumpFirm(d.t)).records.length > 60, true);
});

test('formulas', () => {
  assert.equal(evalFormula('a - sum(b.c) * 2 + (4 / 2)', n => ({ a: 10, 'sum(b.c)': 3 } as any)[n]), 6);
  assert.throws(() => evalFormula('a; drop', () => 1)); assert.throws(() => evalFormula('(a', () => 1));
});
