import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { asSystem, asUser, DATA_DIR, type Row } from './db.ts';
import { loadConfig } from './engine/config.ts';
import type { Ctx } from './engine/access.ts';
import type { RuleAction } from './engine/types.ts';
import { mergeFields } from './engine/rules.ts';
import { localDate } from './engine/values.ts';

const smtp = process.env.SMTP_URL ? nodemailer.createTransport(process.env.SMTP_URL) : null;
export async function sendEmail(to: string, subject: string, text: string) {
  if (smtp) { await smtp.sendMail({ from: process.env.MAIL_FROM, to, subject, text }); return; }
  if (process.env.NODE_ENV === 'production') throw new Error('SMTP_URL is not set, so email cannot be sent');
  const dir = join(DATA_DIR, 'outbox'); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.txt`), `To: ${to}\nSubject: ${subject}\n\n${text}\n`);
}

/** One adapter per channel. Adding SMS or WhatsApp means adding an entry here; rules do not change. */
export const channels: Record<string, (user: Row, subject: string, body: string) => Promise<void>> = {
  in_app: async () => {}, // the notification row is the message
  email: (u, subject, body) => sendEmail(u.email, subject, body),
};

/** A context for background work: no person, staff view of one firm. */
export const asFirm = <T>(tenantId: string, fn: (c: Ctx) => Promise<T>) =>
  asUser({ tenantId, userId: null, audience: 'staff', clientId: null }, async q => {
    const { cfg, tenant } = await loadConfig(q, tenantId);
    return fn({ q, cfg, tenant, tenantId, userId: null, audience: 'staff', clientId: null, roles: [], userName: '', lang: 'en', system: true, env: { today: localDate(cfg.timezone), me: null } });
  });

/** Work out who a message is for, write it in their language, and record one notification per channel. */
export async function expandNotify(tenantId: string, p: { action: Extract<RuleAction, { type: 'notify' }>; entity: string; record_id: string; key: string; by?: string | null }) {
  const prepared = await asFirm(tenantId, async c => {
    const { rows: [row] } = await c.q.query('select * from records where id = $1 and deleted_at is null', [p.record_id]);
    if (!row) return [];
    const people = new Map<string, Row>();
    for (const to of p.action.to) for (const u of await recipients(c, p.entity, row, to)) if (u.id !== p.by) people.set(u.id, u);
    const out: Row[] = [], fields = new Map<string, Record<string, string>>();
    for (const u of people.values()) {
      const lang = u.lang ?? 'en';
      if (!fields.has(lang)) fields.set(lang, await mergeFields({ ...c, lang }, p.entity, row));
      for (const ch of p.action.channels) {
        const t = c.cfg.raw.message_templates[`${p.action.message}.${ch}.${lang}`] ?? c.cfg.raw.message_templates[`${p.action.message}.${ch}.en`];
        const text = (s = '') => s.replace(/\{\{([\w.]+)\}\}/g, (_, k) => fields.get(lang)![k] ?? '');
        out.push({ user: u.id, channel: ch, subject: text(t.subject), body: text(t.body), key: `${p.key}:${ch}:${u.id}` });
      }
    }
    return out;
  });
  if (prepared.length) await asSystem(async q => {
    for (const n of prepared) {
      const { rows: [made] } = await q.query(`insert into notifications (tenant_id, user_id, channel, subject, body, entity, record_id, dedupe_key) values ($1,$2,$3,$4,$5,$6,$7,$8)
        on conflict (tenant_id, dedupe_key) do nothing returning id`, [tenantId, n.user, n.channel, n.subject, n.body, p.entity, p.record_id, n.key]);
      if (made) await q.query(`insert into jobs (tenant_id, kind, payload) values ($1,'deliver',$2)`, [tenantId, JSON.stringify({ id: made.id })]);
    }
  });
}

/** "assigned_lawyer", "case.assigned_lawyer", "role:admin" or "client". */
async function recipients(c: Ctx, entity: string, row: Row, to: string): Promise<Row[]> {
  const cols = 'u.id, u.lang';
  if (to.startsWith('role:')) return (await c.q.query(`select ${cols} from users u join user_roles r on r.user_id = u.id where r.tenant_id = $1 and r.role = $2 and u.active`, [c.tenantId, to.slice(5)])).rows;
  if (to === 'client') return (await c.q.query(`with recursive up(id, d) as (select $2::uuid, 0 union select l.to_id, d + 1 from up join record_links l on l.from_id = up.id and l.client_path where d < 5)
      select ${cols} from user_roles r join users u on u.id = r.user_id where r.tenant_id = $1 and r.client_record_id in (select id from up) and u.active`, [c.tenantId, row.id])).rows;
  const [a, b] = to.split('.');
  let id = row.data[a];
  if (b) id = (await c.q.query('select data from records where id = $1', [id ?? null])).rows[0]?.data[b];
  return id ? (await c.q.query(`select ${cols} from users u where u.id = $1 and u.active`, [id])).rows : [];
}
