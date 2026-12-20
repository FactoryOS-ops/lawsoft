import { z } from 'zod';
import type { Q } from '../db.ts';
import type { Config, Raw, Table } from './config.ts';
import { evalFormula, formulaRefs, isEmpty, matches, parse } from './values.ts';

export interface Problem { level: 'error' | 'warning'; message: string }

const str = z.string().min(1), opt = z.string().optional(), num = z.number().optional(), yes = z.boolean().optional();
const cond = z.strictObject({ field: str, op: z.enum(['eq', 'ne', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty', 'changed']), value: z.any().optional() })
  .refine(c => !['in', 'not_in'].includes(c.op) || Array.isArray(c.value), 'needs a list of values');
const scope = z.enum(['own', 'assigned', 'all']), scopes = z.union([scope, z.array(scope).min(1)]).optional();
const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('notify'), to: z.array(str).min(1), message: str, channels: z.array(z.enum(['in_app', 'email'])).min(1) }),
  z.strictObject({ type: z.literal('set_field'), target: opt, field: str, value: z.any() }),
  z.strictObject({ type: z.literal('create_record'), entity: str, values: z.record(z.string(), z.any()) }),
]);
const filterList = z.array(cond).optional(), any = z.looseObject({});
const SHAPES: Record<Table, z.ZodType> = {
  entity_definitions: z.strictObject({ label: str, plural: str, icon: opt, title: str, sensitive: yes, order: num, share_files_when: opt, links: z.array(z.strictObject({ label: str, url: z.url({ protocol: /^https$/ }) })).optional() }),
  field_definitions: z.strictObject({
    label: str, type: z.enum(['text', 'longtext', 'number', 'money', 'date', 'datetime', 'enum', 'multienum', 'bool', 'user', 'link', 'file', 'computed']),
    order: num, required: yes, required_unless: cond.optional(), required_when: cond.optional(), default: z.any().optional(), enum: opt, to: opt, help: opt,
    searchable: yes, filterable: yes, assigns: yes, formula: opt, result: z.enum(['money', 'number']).optional(),
    min: num, max: num, max_length: num, pattern: opt, pattern_help: opt, unique: yes }),
  relationship_definitions: z.strictObject({ to: str, label_many: str, client_path: yes, scope_path: yes, order: num }),
  enum_definitions: z.strictObject({ label: str }),
  enum_options: z.strictObject({ label: str, order: num }),
  workflow_definitions: z.strictObject({ label: str }),
  workflow_states: z.strictObject({ label: str, order: z.number(), initial: yes, final: yes, require: z.array(str).optional() }),
  workflow_transitions: z.strictObject({ label: opt, roles: z.array(str).min(1) }),
  roles: z.strictObject({ label: str, admin: yes, portal: yes }),
  permissions: z.strictObject({ actions: z.strictObject({ view: scopes, create: scopes, edit: scopes, delete: scopes, export: scopes }), hide: z.array(str).optional(), readonly: z.array(str).optional() }),
  view_definitions: any, dashboard_definitions: any,
  portal_visibility_rules: z.strictObject({ when: filterList, fields: z.array(str), show_state: yes }),
  document_templates: z.strictObject({ label: str, entity: str, doc_type: opt, output: z.array(z.enum(['docx', 'pdf'])).min(1), roles: z.array(str), file: opt, docx_base64: str }),
  rule_definitions: z.strictObject({ label: opt, entity: str, on: z.enum(['created', 'updated', 'saved', 'transition', 'date']), to_state: opt, date_field: opt, offset_days: z.number().int().optional(), when: filterList, actions: z.array(action).min(1) }),
  message_templates: z.strictObject({ subject: opt, body: str }),
  report_definitions: z.strictObject({ label: str, entity: str, roles: z.array(str), filters: filterList, group_by: opt, totals: z.array(z.strictObject({ field: opt, fn: z.enum(['count', 'sum']), label: str })).optional(), columns: z.array(str).optional(), sort: opt }),
  translations: z.strictObject({ text: str }),
  tenant_settings: z.strictObject({ value: z.any() }),
};
const N = '[a-z][a-z0-9_]*';
const KEYS: Partial<Record<Table, RegExp>> = {
  entity_definitions: new RegExp(`^${N}$`), field_definitions: new RegExp(`^${N}\\.${N}$`), relationship_definitions: new RegExp(`^${N}\\.${N}$`),
  enum_options: new RegExp(`^${N}\\.[a-z0-9_]+$`), workflow_states: new RegExp(`^${N}\\.${N}$`), workflow_transitions: new RegExp(`^${N}\\.${N}>${N}$`),
  permissions: new RegExp(`^${N}\\.${N}$`), roles: new RegExp(`^${N}$`),
};

/** Configuration is tested like code: shapes, keys and every cross-reference. */
export function checkConfig(raw: Raw): Problem[] {
  const out: Problem[] = [];
  const err = (message: string) => { out.push({ level: 'error', message }); };
  for (const [table, shape] of Object.entries(SHAPES) as [Table, z.ZodType][])
    for (const [key, spec] of Object.entries(raw[table] ?? {})) {
      if (KEYS[table] && !KEYS[table].test(key)) err(`${table} ${key}: the key is not in the right format`);
      const r = shape.safeParse(spec);
      if (!r.success) for (const i of r.error.issues) err(`${table} ${key}: ${i.path.join('.') || 'row'} ${i.message}`);
    }
  if (out.length) return out;

  const F = raw.field_definitions, has = (e: string, f: string) => f === '_state' || `${e}.${f}` in F;
  const ent = (where: string, e: string) => { if (!(e in raw.entity_definitions)) err(`${where}: there is no entity "${e}"`); };
  const fld = (where: string, e: string, f: string) => { if (!has(e, f)) err(`${where}: there is no field "${e}.${f}"`); };
  const role = (where: string, r: string) => { if (!(r in raw.roles)) err(`${where}: there is no role "${r}"`); };
  const conds = (where: string, e: string, cs?: any[]) => cs?.forEach(c => fld(where, e, c.field));

  for (const [k, f] of Object.entries(F)) {
    const e = k.split('.')[0], w = `field ${k}`;
    ent(w, e);
    if (/enum$/.test(f.type) && !(f.enum in raw.enum_definitions)) err(`${w}: there is no pick-list "${f.enum}"`);
    if (f.type === 'link') { ent(w, f.to); if (raw.relationship_definitions[k]?.to !== f.to) err(`${w}: needs a matching row in relationship_definitions`); }
    if (f.type === 'computed') try {
      if (!f.formula) throw new Error('needs a formula');
      evalFormula(f.formula, () => 1);
      const refs = formulaRefs(f.formula);
      refs.fields.forEach(x => { fld(w, e, x); if (F[`${e}.${x}`]?.type === 'computed') err(`${w}: a formula cannot use another computed field`); });
      refs.sums.forEach(s => { fld(w, s.entity, s.field); if (!Object.entries(raw.relationship_definitions).some(([r, v]) => r.startsWith(s.entity + '.') && v.to === e)) err(`${w}: ${s.entity} is not linked to ${e}`); });
    } catch (x: any) { err(`${w}: ${x.message}`); }
    conds(w, e, [f.required_unless, f.required_when].filter(Boolean));
    if (f.pattern) try { new RegExp(f.pattern); } catch { err(`${w}: the pattern is not valid`); }
  }
  for (const [k, r] of Object.entries(raw.relationship_definitions)) { ent(`relationship ${k}`, r.to); if (F[k]?.type !== 'link') err(`relationship ${k}: needs a link field with the same key`); }
  for (const k of Object.keys(raw.enum_options)) if (!(k.split('.')[0] in raw.enum_definitions)) err(`enum option ${k}: there is no such pick-list`);
  for (const e of Object.keys(raw.workflow_definitions)) {
    ent(`workflow ${e}`, e);
    const first = Object.entries(raw.workflow_states).filter(([k, s]) => k.startsWith(e + '.') && s.initial);
    if (first.length !== 1) err(`workflow ${e}: mark exactly one stage as initial`);
  }
  for (const [k, s] of Object.entries(raw.workflow_states)) (s.require ?? []).forEach((f: string) => fld(`stage ${k}`, k.split('.')[0], f));
  for (const [k, t] of Object.entries(raw.workflow_transitions)) {
    const [e, pair] = k.split('.');
    for (const s of pair.split('>')) if (!(`${e}.${s}` in raw.workflow_states)) err(`move ${k}: there is no stage "${s}"`);
    t.roles.forEach((r: string) => role(`move ${k}`, r));
  }
  for (const [k, p] of Object.entries(raw.permissions)) {
    const [r, e] = k.split('.'); role(`permission ${k}`, r); ent(`permission ${k}`, e);
    [...p.hide ?? [], ...p.readonly ?? []].forEach(f => fld(`permission ${k}`, e, f));
    if (raw.roles[r]?.portal) err(`permission ${k}: portal roles are controlled by portal_visibility_rules only`);
  }
  for (const [e, p] of Object.entries(raw.portal_visibility_rules)) { ent(`portal rule ${e}`, e); p.fields.forEach((f: string) => fld(`portal rule ${e}`, e, f)); conds(`portal rule ${e}`, e, p.when); }
  for (const [k, v] of Object.entries(raw.view_definitions)) if (v.entity) {
    ent(`view ${k}`, v.entity);
    [...v.columns ?? [], ...v.filters ?? [], ...(v.sections ?? []).flatMap((s: any) => s.fields), ...(v.date_field ? [v.date_field] : [])].forEach((f: string) => fld(`view ${k}`, v.entity, f));
  }
  for (const [k, r] of Object.entries(raw.rule_definitions)) {
    const w = `rule ${k}`; ent(w, r.entity); conds(w, r.entity, r.when);
    if (r.on === 'date') { if (!r.date_field) err(`${w}: needs date_field`); else fld(w, r.entity, r.date_field); }
    for (const a of r.actions) {
      for (const v of a.type === 'create_record' ? Object.values(a.values) : a.type === 'set_field' ? [a.value] : []) {
        const m = typeof v === 'string' && /^\{\{(\w+)(?:\.(\w+))?\}\}$/.exec(v);
        if (m && m[1] !== 'id') { fld(w, r.entity, m[1]); if (m[2]) fld(w, F[`${r.entity}.${m[1]}`]?.to ?? '?', m[2]); }
      }
      if (a.type === 'notify') for (const c of a.channels) if (!(`${a.message}.${c}.en` in raw.message_templates)) err(`${w}: there is no message "${a.message}.${c}.en"`);
      if (a.type === 'create_record') { ent(w, a.entity); Object.keys(a.values).forEach(f => fld(w, a.entity, f)); }
      if (a.type === 'set_field') {
        const target = a.target ? F[`${r.entity}.${a.target}`]?.to : r.entity;
        if (!target) err(`${w}: "${a.target}" is not a link on ${r.entity}`); else fld(w, target, a.field);
      }
    }
  }
  for (const [k, r] of Object.entries(raw.report_definitions)) {
    const w = `report ${k}`; ent(w, r.entity); conds(w, r.entity, r.filters); r.roles.forEach((x: string) => role(w, x));
    [...r.columns ?? [], ...(r.group_by ? [r.group_by] : []), ...(r.totals ?? []).flatMap((t: any) => t.field ? [t.field] : [])].forEach((f: string) => fld(w, r.entity, f));
  }
  for (const [k, d] of Object.entries(raw.dashboard_definitions)) for (const t of d.tiles ?? []) if (!(t.report in raw.report_definitions)) err(`dashboard ${k}: there is no report "${t.report}"`);
  for (const [k, t] of Object.entries(raw.document_templates)) { ent(`template ${k}`, t.entity); t.roles.forEach((r: string) => role(`template ${k}`, r)); }
  return out;
}

/** What would this change do to records the firm has already saved? */
export async function checkRecords(q: Q, tenant: string, old: Config, next: Config): Promise<Problem[]> {
  const out: Problem[] = [];
  const { rows } = await q.query('select id, entity, data, state from records where tenant_id = $1 and deleted_at is null', [tenant]);
  const count = new Map<string, { n: number; level: Problem['level'] }>();
  const add = (m: string, level: Problem['level']) => { const c = count.get(m) ?? { n: 0, level }; c.n++; count.set(m, c); };
  const env = { today: '2000-01-01', me: null };
  for (const r of rows) {
    if (!next.entities[r.entity]) { add(`belong to "${r.entity}", which this change removes`, 'error'); continue; }
    if (r.state && !next.states(r.entity).some(s => s.key === r.state)) add(`are in the ${r.entity} stage "${r.state}", which this change removes`, 'error');
    for (const f of old.fields[r.entity] ?? []) if (!isEmpty(r.data[f.key]) && !next.field(r.entity, f.key)) add(`have a value in ${r.entity}.${f.key}, which this change removes`, 'warning');
    for (const f of next.fields[r.entity]) {
      const was = old.field(r.entity, f.key);
      if (was && JSON.stringify(was) === JSON.stringify(f) && !/enum/.test(f.type)) continue;
      if (f.type === 'computed') continue;
      const v = r.data[f.key];
      if (isEmpty(v)) { if (needed(f, r.data, r.state, env) && !(was && needed(was, r.data, r.state, env))) add(`have no ${r.entity}.${f.key}, which becomes required`, 'warning'); continue; }
      try { parse(f, v, n => next.options(n)); }
      catch { let ok = false; try { if (was) { parse(was, v, n => old.options(n)); ok = true; } } catch { /* already invalid before this change */ } if (ok || !was) add(`hold a value in ${r.entity}.${f.key} that is no longer valid`, 'error'); }
    }
  }
  for (const [m, c] of count) out.push({ level: c.level, message: `${c.n} saved record${c.n === 1 ? '' : 's'} ${m}` });
  return out;
}

export function needed(f: { required?: boolean; required_unless?: any; required_when?: any }, data: any, state: string | null, env: { today: string; me: string | null }) {
  return !!f.required || !!(f.required_unless && !matches(f.required_unless, data, state, env)) || !!(f.required_when && matches(f.required_when, data, state, env));
}
