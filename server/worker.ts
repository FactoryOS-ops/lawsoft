import { backups, runJobs, sweep } from './jobs.ts';

let stop = false, lastSweep = 0;
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { stop = true; });
console.log('worker ready');
while (!stop) {
  try {
    if (Date.now() - lastSweep > 60_000) { lastSweep = Date.now(); await sweep(); await backups(); }
    await runJobs();
  } catch (e: any) { console.error('worker:', e.message); }
  await new Promise(r => setTimeout(r, 1500));
}
process.exit(0);
