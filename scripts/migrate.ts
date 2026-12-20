import { migrate, pool } from '../server/db.ts';
import { installPack } from '../server/firms.ts';
import { ConfigRejected } from '../server/engine/config.ts';

await migrate();
try {
  const r = await installPack('law-firm', process.env.USER ?? 'script');
  console.log(`Database ready. Law-firm pack is at version ${r.version} (${r.changed} rows changed).`);
  for (const f of r.firms) console.log(f.moved ? `  ${f.slug}: moved to the new version` : `  ${f.slug}: stays on its old version\n${f.problems.map(p => `    - ${p.message}`).join('\n')}`);
} catch (e) { if (!(e instanceof ConfigRejected)) throw e; console.error('The pack was not published:\n' + e.problems.map(p => `  - ${p.message}`).join('\n')); process.exitCode = 1; }
await pool.end();
