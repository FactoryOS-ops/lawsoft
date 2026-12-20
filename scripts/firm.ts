// Set up, export and restore firms.
import { readFileSync, writeFileSync } from 'node:fs';
import { asSystem, pool } from '../server/db.ts';
import { invite } from '../server/auth.ts';
import { createFirm, restoreFirm } from '../server/firms.ts';
import { dumpFirm } from '../server/jobs.ts';

const [cmd, a, b, c, d] = process.argv.slice(2);
try {
  if (cmd === 'create' && d) {
    const id = await createFirm({ slug: a, name: b, pack: 'law-firm' });
    await invite(id, null as any, { email: c, name: d, roles: ['admin'] });
    console.log(`Created ${b}. ${d} has been sent a link to choose a password.`);
  } else if (cmd === 'export' && b) {
    const t = await asSystem(async q => (await q.query('select id from tenants where slug = $1', [a])).rows[0]);
    if (!t) throw new Error(`No firm called ${a}`);
    writeFileSync(b, JSON.stringify(await dumpFirm(t.id)), { mode: 0o600 });
    console.log(`Wrote ${b}. Copy the firm's folder under DATA_DIR/files as well: ${t.id}`);
  } else if (cmd === 'restore' && a) { await restoreFirm(JSON.parse(readFileSync(a, 'utf8'))); console.log('Restored.'); }
  else console.log(`npm run firm -- create <short-name> "<Firm name>" <admin email> "<Admin name>"
npm run firm -- export <short-name> <file.json>
npm run firm -- restore <file.json>`);
} catch (e: any) { console.error(e.message); process.exitCode = 1; }
await pool.end();
