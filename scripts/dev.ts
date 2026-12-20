// Starts everything for local work: database, API, worker and web app. Creates a demo firm the first time.
import { spawn, type ChildProcess } from 'node:child_process';

try { process.loadEnvFile('.env'); } catch { /* optional */ }
process.env.NODE_ENV = 'development';
const PORT = process.env.PORT ?? '3000', API = process.env.API_PORT ?? '4000';
process.env.APP_URL ||= `http://localhost:${PORT}`; process.env.API_URL ||= `http://localhost:${API}`;

const local = process.env.DATABASE_URL ? null : await (await import('./local-db.ts')).startLocalDb();
const { migrate, pool } = await import('../server/db.ts');
const { installPack } = await import('../server/firms.ts');
await migrate(); await installPack('law-firm', 'dev');
if (local) await (await import('./demo.ts')).seedDemo();
await pool.end();

const env = { ...process.env, API_PORT: API }, kids: ChildProcess[] = [];
const run = (cmd: string, ...args: string[]) => { const p = spawn(process.execPath, [cmd, ...args], { stdio: 'inherit', env }); kids.push(p); p.on('exit', c => { if (!closing) { console.error(`${args[0]} stopped (${c})`); close(); } }); };
let closing = false;
async function close() { if (closing) return; closing = true; kids.forEach(k => k.kill('SIGTERM')); await local?.stop(); process.exit(0); }
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, close);
run('node_modules/tsx/dist/cli.mjs', 'watch', '--clear-screen=false', 'server/api.ts');
run('node_modules/tsx/dist/cli.mjs', 'watch', '--clear-screen=false', 'server/worker.ts');
run('node_modules/next/dist/bin/next', 'dev', 'web', '-p', PORT);
console.log(`\n  LawSoft is starting at ${process.env.APP_URL}\n`);
