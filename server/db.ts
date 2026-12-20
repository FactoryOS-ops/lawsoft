import pg from 'pg';
import { readFileSync } from 'node:fs';

try { process.loadEnvFile('.env'); } catch { /* no .env file is fine */ }

export const DATA_DIR = process.env.DATA_DIR || '.data';
export const LOCAL_DB = 'postgresql://postgres:lawsoft-local@localhost:54329/lawsoft';
const url = process.env.DATABASE_URL || (process.env.NODE_ENV === 'production' ? '' : LOCAL_DB);
if (!url) throw new Error('DATABASE_URL is required in production');

export const pool = new pg.Pool({ connectionString: url, max: 10 });
pool.on('error', e => console.error('database connection lost:', e.message));

export type Q = pg.PoolClient;
export type Row = Record<string, any>;

/** Who is asking. `clientId` is set for portal users and limits them to that client's records. */
export interface Scope { tenantId: string; userId: string | null; audience: 'staff' | 'client'; clientId: string | null }

async function transact<T>(setup: (q: Q) => Promise<void>, fn: (q: Q) => Promise<T>): Promise<T> {
  const q = await pool.connect();
  let broken: Error | undefined;
  try {
    await q.query('begin');
    await setup(q);
    const out = await fn(q);
    await q.query('commit');
    return out;
  } catch (e) {
    await q.query('rollback').catch(err => { broken = err; });
    throw e;
  } finally { q.release(broken); }
}

/** Run as the restricted role: row-level security applies to everything inside. */
export const asUser = <T>(s: Scope, fn: (q: Q) => Promise<T>) => transact(async q => {
  await q.query(`select set_config('app.tenant_id',$1,true), set_config('app.user_id',$2,true),
    set_config('app.audience',$3,true), set_config('app.client_id',$4,true)`,
    [s.tenantId, s.userId ?? '', s.audience, s.clientId ?? '']);
  await q.query('set local role lawsoft_app');
}, fn);

/** Run as the database owner. Only for logins, background jobs, configuration and migrations. */
export const asSystem = <T>(fn: (q: Q) => Promise<T>) => transact(async () => {}, fn);

export const migrate = () => asSystem(async q => {
  await q.query('select pg_advisory_xact_lock(7291)');
  await q.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
});

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429, message: string, public fields?: Record<string, string>) { super(message); }
}
