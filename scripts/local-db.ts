// A private Postgres 17 for local work. Data lives in .data/postgres.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export async function startLocalDb(dir = join(process.env.DATA_DIR || '.data', 'postgres'), port = 54329, name = 'lawsoft') {
  const full = resolve(dir);
  const pg = new EmbeddedPostgres({ databaseDir: full, user: 'postgres', password: 'lawsoft-local', port, persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'listen_addresses=localhost'], onLog: () => {}, onError: e => { if (/FATAL|could not/.test(String(e))) console.error(String(e)); } });
  if (!existsSync(join(full, 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  await pg.createDatabase(name).catch(() => {});
  return pg;
}
