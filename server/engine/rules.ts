import type { Row } from '../db.ts';
import type { Ctx } from './access.ts';
import { create, fetchRow, update } from './records.ts';
import { format, isEmpty, localDate, matches, token } from './values.ts';

const MAX_DEPTH = 3; // a rule may set off another rule, but never an endless chain

/** "{{next_date}}" gives the stored value itself, "{{hearing.court}}" follows a link; other text is used as written. */
async function fill(v: any, row: Row, c: Ctx) {
  const m = typeof v === 'string' && /^\{\{(\w+)(?:\.(\w+))?\}\}$/.exec(v);
  if (!m) return token(v, c.env);
  if (!m[2]) return m[1] === 'id' ? row.id : row.data[m[1]];
  const { rows: [up] } = await c.q.query('select data from records where id = $1', [row.data[m[1]] ?? null]);
  return up?.data[m[2]] ?? null;
}

/** Field changes happen at once, in the same transaction. Messages are queued for the worker. */
export async function runRules(c: Ctx, type: 'created' | 'updated' | 'transition', entity: string, row: Row, before: Row | null) {
  const depth = (c.depth ?? 0) + 1;
  if (depth > MAX_DEPTH) return;
  const sys: Ctx = { ...c, system: true, depth };
  for (const r of c.cfg.rules()) {
    if (r.entity !== entity || (r.on !== type && !(r.on === 'saved' && type !== 'transition'))) continue;
    if (r.on === 'transition' && r.to_state && r.to_state !== row.state) continue;
    if (!(r.when ?? []).every(w => matches(w, row.data, row.state, c.env, before ?? undefined))) continue;
    for (const a of r.actions) {
      if (a.type === 'set_field') {
        const value = await fill(a.value, row, c);
        if (!a.target) await update(sys, entity, row.id, { [a.field]: value });
        else if (row.data[a.target]) {
          const to = c.cfg.field(entity, a.target)!.to!, target = await fetchRow(sys, to, row.data[a.target]);
          if (target.data[a.field] !== value) await update(sys, to, target.id, { [a.field]: value });
        }
      }
      if (a.type === 'create_record') {
        const values: Row = {};
        for (const [k, v] of Object.entries(a.values)) values[k] = await fill(v, row, c);
        await create(sys, a.entity, values);
      }
      if (a.type === 'notify') await c.q.query(`insert into jobs (tenant_id, kind, payload) values ($1,'notify',$2)`,
        [c.tenantId, JSON.stringify({ rule: r.key, action: a, record_id: row.id, entity, by: c.userId, key: `${r.key}:${row.id}:${row.rev}` })]);
    }
  }
}

/** Every value a document or message can use: {{client.name}}, {{case.court}}, {{firm.name}}, {{today}}. */
export async function mergeFields(c: Ctx, entity: string, row: Row): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const add = async (e: string, r: Row, depth: number) => {
    if (`${e}.title` in out) return;
    out[`${e}.title`] = r.title;
    const st = c.cfg.states(e).find(s => s.key === r.state); if (st) out[`${e}.stage`] = c.cfg.t(c.lang, `state.${e}.${st.key}`, st.label);
    for (const f of c.cfg.fields[e]) {
      const v = r.data[f.key];
      if (isEmpty(v)) { out[`${e}.${f.key}`] = ''; continue; }
      if (f.type === 'user') out[`${e}.${f.key}`] = (await c.q.query('select app_user_name($1) as n', [v])).rows[0]?.n ?? '';
      else if (f.type === 'link') {
        const { rows: [up] } = await c.q.query('select * from records where id = $1 and deleted_at is null', [v]);
        out[`${e}.${f.key}`] = up?.title ?? '';
        if (up && depth < 3) await add(up.entity, up, depth + 1);
      } else if (f.type !== 'computed' && f.type !== 'file')
        out[`${e}.${f.key}`] = format(f, v, (n, x) => c.cfg.t(c.lang, `option.${n}.${x}`, c.cfg.options(n).find(o => o.value === x)?.label ?? x), true);
    }
  };
  await add(entity, row, 0);
  for (const [k, v] of Object.entries(c.cfg.settings)) if (k.startsWith('firm_') && typeof v === 'string') out['firm.' + k.slice(5)] = v;
  out['firm.name'] ??= c.tenant.name;
  out.today = format({ type: 'date' } as any, localDate(c.cfg.timezone), () => '');
  return out;
}
