// Change a firm's configuration without touching code. Run with no arguments for help.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { asSystem, HttpError, pool } from '../server/db.ts';
import { ConfigRejected, loadConfig, publish, rollback, TABLES, type Change, type Table } from '../server/engine/config.ts';
import { makeStaging } from '../server/firms.ts';

const HELP = `LawSoft configuration

  npm run config -- show <firm> <table> [key]            what applies now
  npm run config -- set <firm> <table> <key> '<yaml>'    add or change one row
  npm run config -- remove <firm> <table> <key>          switch a row off
  npm run config -- inherit <firm> <table> <key>         drop the firm's version, use the shared pack's
  npm run config -- apply <firm> <file.yaml>             publish many rows as one version
  npm run config -- history <firm>
  npm run config -- rollback <firm> <version>
  npm run config -- staging <firm>                       make a copy of the firm to try changes on

Options: --note "why"   --check (test only, publish nothing)   --accept (publish despite warnings)
Example: npm run config -- set rao-hegde field_definitions case.police_station '{label: Police station, type: text}'
Tables:  ${TABLES.join(', ')}`;

const argv = process.argv.slice(2), flag = (n: string) => { const i = argv.indexOf(n); if (i < 0) return false; argv.splice(i, 1); return true; };
const noteAt = argv.indexOf('--note'), note = noteAt >= 0 ? argv.splice(noteAt, 2)[1] : '';
const opts = { dryRun: flag('--check'), accept: flag('--accept') };
const [cmd, firm, a, b, c] = argv, by = process.env.USER ?? 'script';
const table = (t?: string): Table => { if (!TABLES.includes(t as Table)) throw new HttpError(400, `Unknown table "${t}". Choose from: ${TABLES.join(', ')}`); return t as Table; };
const current = () => asSystem(async q => {
  const { rows: [t] } = await q.query('select id from tenants where slug = $1', [firm]);
  if (!t) throw new HttpError(404, `No firm called ${firm}. Firms: ${(await q.query('select slug from tenants order by 1')).rows.map(r => r.slug).join(', ')}`);
  return (await loadConfig(q, t.id)).cfg.raw;
});
const send = async (changes: Change[], why: string) => {
  const r = await publish(firm, changes, by, note || why, opts);
  for (const p of r.problems) console.log(`  note: ${p.message}`);
  console.log(r.dryRun ? 'Checks passed. Nothing was published.' : `Published version ${r.version}. It is live now; no restart is needed.`);
};
const merge = (old: any, patch: any) => patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.fromEntries(Object.entries({ ...old, ...patch }).filter(([, v]) => v !== null)) : patch;

try {
  if (!firm) console.log(HELP);
  else if (cmd === 'show') { const t = (await current())[table(a)]; console.dir(b ? t[b] : t, { depth: 8, maxStringLength: 120 }); }
  else if (cmd === 'set' && c) await send([{ table: table(a), key: b, spec: merge((await current())[table(a)][b], parse(c)) }], `${a}: ${b}`);
  else if ((cmd === 'remove' || cmd === 'inherit') && b) await send([{ table: table(a), key: b, op: cmd }], `${cmd} ${a}: ${b}`);
  else if (cmd === 'apply' && a) {
    const file = parse(readFileSync(a, 'utf8')), now = await current(), changes: Change[] = [];
    for (const [t, rows] of Object.entries(file)) for (const [key, spec] of Object.entries(rows as object)) changes.push(spec === null ? { table: table(t), key, op: 'remove' } : { table: table(t), key, spec: merge(now[table(t)][key], spec) });
    await send(changes, `Applied ${a}`);
  }
  else if (cmd === 'history') console.table((await pool.query(`select v.version, v.published_at::timestamp(0)::text as at, v.published_by as by, v.note from config_versions v join tenants t on t.id = v.tenant_id where t.slug = $1 order by 1 desc`, [firm])).rows);
  else if (cmd === 'rollback' && a) console.log(`Published version ${(await rollback(firm, Number(a), by, opts)).version}, which matches version ${a}.`);
  else if (cmd === 'staging') console.log(`Created ${await makeStaging(firm)}. Staff can switch to it from the account menu.`);
  else console.log(HELP);
} catch (e: any) {
  if (e instanceof ConfigRejected) console.error('Not published:\n' + e.problems.map(p => `  ${p.level}: ${p.message}`).join('\n') + (e.problems.every(p => p.level === 'warning') ? '\nAdd --accept to publish anyway.' : ''));
  else console.error(e instanceof HttpError ? e.message : e);
  process.exitCode = 1;
}
await pool.end();
