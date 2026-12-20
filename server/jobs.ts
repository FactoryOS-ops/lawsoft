import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { asSystem, DATA_DIR, pool, type Row } from './db.ts';
import { TABLES } from './engine/config.ts';
import { conditionSql } from './engine/records.ts';
import { addDays, localDate, localTime } from './engine/values.ts';
import { asFirm, channels, expandNotify } from './notify.ts';

/** Claim one job at a time. SKIP LOCKED lets several workers run side by side. */
export async function runJobs(max = 200): Promise<number> {
  let n = 0;
  while (n < max) {
    const job = await asSystem(async q => (await q.query(`update jobs set status = 'running', started_at = now(), attempts = attempts + 1
      where id = (select id from jobs where (status = 'queued' and run_at <= now()) or (status = 'running' and started_at < now() - interval '10 minutes') order by run_at, id limit 1 for update skip locked) returning *`)).rows[0]);
    if (!job) return n;
    n++;
    try {
      await handle(job);
      await pool.query(`update jobs set status = 'done', error = null where id = $1`, [job.id]);
    } catch (e: any) {
      const final = job.attempts >= 5;
      console.error(`job ${job.id} (${job.kind}) failed, attempt ${job.attempts}: ${e.message}`);
      await pool.query(`update jobs set status = $2, error = $3, run_at = now() + $4 * interval '1 minute' where id = $1`, [job.id, final ? 'failed' : 'queued', String(e.message).slice(0, 500), 2 ** job.attempts]);
      if (job.kind === 'deliver') await pool.query('update notifications set status = $2, error = $3 where id = $1', [job.payload.id, final ? 'failed' : 'queued', String(e.message).slice(0, 500)]);
    }
  }
  return n;
}

async function handle(job: Row) {
  if (job.kind === 'notify') return expandNotify(job.tenant_id, job.payload);
  if (job.kind === 'deliver') {
    const { rows: [n] } = await pool.query('select n.*, u.email, u.name, u.active from notifications n join users u on u.id = n.user_id where n.id = $1', [job.payload.id]);
    if (!n || n.status === 'sent' || !n.active) return;
    await channels[n.channel](n, n.subject, n.body);
    await pool.query(`update notifications set status = 'sent', sent_at = now(), error = null where id = $1`, [n.id]);
    return;
  }
  if (job.kind === 'build_indexes') return buildIndexes(job.tenant_id);
  throw new Error(`Unknown job ${job.kind}`);
}

/** Fields marked searchable or filterable get an index after configuration is published. */
async function buildIndexes(tenantId: string) {
  const want = await asFirm(tenantId, async c => Object.values(c.cfg.fields).flat().filter(f => (f.searchable || f.filterable) && f.type !== 'computed'));
  for (const f of want) for (const kind of [f.searchable && 'search', f.filterable && 'filter'].filter(Boolean)) {
    const name = `cfg_${kind}_${createHash('sha1').update(`${f.entity}.${f.key}`).digest('hex').slice(0, 16)}`;
    const on = kind === 'search' ? `using gin ((data->>'${f.key}') gin_trgm_ops)` : `(tenant_id, (data->>'${f.key}'))`;
    // Concurrently, so the firm can keep working while a large index builds.
    await pool.query(`create index concurrently if not exists ${name} on records ${on} where entity = '${f.entity}' and deleted_at is null`);
  }
}

/** Date rules, such as "one day before a hearing". Runs every minute; the dedupe key means each reminder is sent once. */
export async function sweep(now = new Date()) {
  const { rows: tenants } = await pool.query('select id, last_sweep::text from tenants where staging_of is null');
  for (const t of tenants) try {
    await asFirm(t.id, async c => {
      const today = localDate(c.cfg.timezone, now);
      if (localTime(c.cfg.timezone, now) < (c.cfg.settings.reminder_time ?? '07:00')) return;
      c.env.today = today;
      // If the server was down, catch up on the days it missed, up to a week.
      let day = t.last_sweep && t.last_sweep < today ? addDays(t.last_sweep, 1) : today;
      if (day < addDays(today, -7)) day = addDays(today, -7);
      for (; day <= today; day = addDays(day, 1)) for (const r of c.cfg.rules().filter(r => r.on === 'date')) {
        const offset = r.offset_days ?? 0, target = addDays(day, -offset);
        if (offset <= 0 && target < today) continue; // no reminder for something already past
        const p: any[] = [c.tenantId, r.entity, target];
        const where = (r.when ?? []).map(w => conditionSql(c, r.entity, w, p));
        const { rows } = await c.q.query(`select r.id from records r where r.tenant_id = $1 and r.entity = $2 and r.deleted_at is null and left(r.data->>'${r.date_field}', 10) = $3 ${where.map(w => `and ${w}`).join(' ')}`, p);
        for (const row of rows) for (const a of r.actions) if (a.type === 'notify')
          await c.q.query(`insert into jobs (tenant_id, kind, payload, dedupe_key) values ($1,'notify',$2,$3) on conflict do nothing`,
            [c.tenantId, JSON.stringify({ action: a, entity: r.entity, record_id: row.id, key: `${r.key}:${row.id}:${target}` }), `${r.key}:${row.id}:${target}:${a.message}`]);
      }
      return today;
    }).then(async done => { if (done) await pool.query('update tenants set last_sweep = $2 where id = $1 and last_sweep is distinct from $2::date', [t.id, done]); });
  } catch (e: any) { console.error(`reminders for firm ${t.id} failed: ${e.message}`); }
}

// ---------------------------------------------------------------- export and backup
export const DUMP = ['records', 'record_links', 'user_roles', 'files', 'audit_log', 'events', 'notifications', 'config_versions', ...TABLES] as const;
/** Everything that belongs to one firm, as one JSON object. */
export const dumpFirm = (tenantId: string) => asSystem(async q => {
  await q.query('set transaction isolation level repeatable read');
  const out: Row = { format: 'lawsoft-export-1', exported_at: new Date().toISOString(), tenant: (await q.query('select * from tenants where id = $1', [tenantId])).rows[0] };
  if (!out.tenant) throw new Error('No such firm');
  out.users = (await q.query('select id, email, name, phone, lang, active, password_hash from users u where exists (select 1 from user_roles r where r.user_id = u.id and r.tenant_id = $1)', [tenantId])).rows;
  for (const t of DUMP) out[t] = (await q.query(`select row_to_json(x) as j from ${t} x where tenant_id = $1`, [tenantId])).rows.map((r: Row) => r.j);
  return out;
});
export async function backups(now = new Date()) {
  const { rows } = await pool.query(`select id, slug from tenants where staging_of is null and last_backup is distinct from $1::date`, [localDate('Asia/Kolkata', now)]);
  for (const t of rows) {
    const dir = join(DATA_DIR, 'backups', t.slug); await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${localDate('Asia/Kolkata', now)}.json`), JSON.stringify(await dumpFirm(t.id)), { mode: 0o600 });
    await pool.query('update tenants set last_backup = $2 where id = $1', [t.id, localDate('Asia/Kolkata', now)]);
  }
}
