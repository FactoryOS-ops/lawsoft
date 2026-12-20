import { HttpError, type Row } from '../db.ts';
import { scopes, visible, type Ctx } from './access.ts';
import { list, type Rec } from './records.ts';
import type { Report } from './types.ts';
import { matches, round2 } from './values.ts';

const computed = (c: Ctx, r: Report, k: string) => c.cfg.field(r.entity, k)?.type === 'computed';

/** A report is offered only if its role list and every field it uses are open to this person. */
export function canRun(c: Ctx, r: Report): boolean {
  if (c.audience !== 'staff' || !r.roles.some(x => c.roles.includes(x)) || !scopes(c, r.entity, 'view').length) return false;
  const seen = new Set(['_state', ...visible(c, r.entity).map(f => f.key)]);
  return [...r.filters?.map(f => f.field) ?? [], ...r.columns ?? [], ...r.totals?.flatMap(t => t.field ? [t.field] : []) ?? [], ...r.group_by ? [r.group_by] : []].every(k => seen.has(k));
}

export async function run(c: Ctx, key: string) {
  const r = c.cfg.report(key);
  if (!r || !canRun(c, r)) throw new HttpError(404, 'There is no such report');
  const filters = r.filters ?? [];
  let { rows } = await list(c, r.entity, { filters: filters.filter(f => !computed(c, r, f.field)), sort: r.sort, limit: null });
  for (const f of filters.filter(f => computed(c, r, f.field))) rows = rows.filter(x => matches(f, x.data, x.state, c.env));
  const totals = r.totals ?? [{ fn: 'count', label: 'Count' }];
  const add = (set: Rec[]) => totals.map(t => t.fn === 'count' ? set.length : round2(set.reduce((n, x) => n + Number(x.data[t.field!] ?? 0), 0)));
  let groups: { label: string; value: any; totals: number[] }[] | undefined;
  if (r.group_by) {
    const by = new Map<any, Rec[]>();
    for (const x of rows) { const v = r.group_by === '_state' ? x.state : x.data[r.group_by]; by.set(v, [...by.get(v) ?? [], x]); }
    const order: Row = Object.fromEntries((r.group_by === '_state' ? c.cfg.states(r.entity).map(s => s.key) : []).map((k, i) => [k, i]));
    groups = [...by].map(([value, set]) => ({ value, label: nameOf(c, r, value, set[0]), totals: add(set) }))
      .sort((a, b) => r.group_by === '_state' ? order[a.value] - order[b.value] : b.totals.at(-1)! - a.totals.at(-1)! || a.label.localeCompare(b.label));
  }
  return { key, label: c.cfg.t(c.lang, `report.${key}`, r.label), entity: r.entity, columns: r.columns ?? [], group_by: r.group_by,
    total_fields: totals.map(t => ({ label: t.label, money: !!t.field && isMoney(c, r.entity, t.field) })), totals: add(rows), groups, rows };
}
const isMoney = (c: Ctx, e: string, k: string) => { const f = c.cfg.field(e, k); return f?.type === 'money' || f?.result === 'money'; };
function nameOf(c: Ctx, r: Report, v: any, row: Rec): string {
  if (v === null || v === undefined || v === '') return 'Not set';
  if (r.group_by === '_state') return c.cfg.t(c.lang, `state.${r.entity}.${v}`, c.cfg.states(r.entity).find(s => s.key === v)?.label ?? v);
  const f = c.cfg.field(r.entity, r.group_by!)!;
  if (f.type === 'enum') return c.cfg.t(c.lang, `option.${f.enum}.${v}`, c.cfg.options(f.enum!).find(o => o.value === v)?.label ?? v);
  return row.refs[f.key] ?? String(v);
}
