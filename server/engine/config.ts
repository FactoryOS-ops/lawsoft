import { asSystem, HttpError, type Q, type Row } from '../db.ts';
import type { Condition, Entity, Field, Permission, PortalRule, Relation, Report, Rule, State, Template, Transition } from './types.ts';
import { checkConfig, checkRecords, type Problem } from './check.ts';

export const TABLES = ['entity_definitions', 'field_definitions', 'relationship_definitions', 'enum_definitions', 'enum_options',
  'workflow_definitions', 'workflow_states', 'workflow_transitions', 'roles', 'permissions', 'view_definitions',
  'portal_visibility_rules', 'document_templates', 'rule_definitions', 'message_templates', 'report_definitions',
  'dashboard_definitions', 'translations', 'tenant_settings'] as const;
export type Table = typeof TABLES[number];
export type Raw = Record<Table, Record<string, any>>;

export class Config {
  entities: Record<string, Entity>;
  fields: Record<string, Field[]> = {};
  relations: Relation[];
  settings: Record<string, any>;
  constructor(public raw: Raw, public version: string) {
    this.entities = raw.entity_definitions;
    for (const e of Object.keys(this.entities)) this.fields[e] = [];
    for (const [k, spec] of Object.entries(raw.field_definitions)) {
      const [entity, key] = k.split('.');
      this.fields[entity]?.push({ order: 1000, ...spec, entity, key });
    }
    for (const f of Object.values(this.fields)) f.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
    this.relations = Object.entries(raw.relationship_definitions)
      .map(([k, s]) => ({ ...s, from: k.split('.')[0], field: k.split('.')[1] }))
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
    this.settings = Object.fromEntries(Object.entries(raw.tenant_settings).map(([k, v]) => [k, v.value]));
  }
  entity(e: string): Entity {
    if (!Object.hasOwn(this.entities, e)) throw new HttpError(404, 'There is no such record type');
    return this.entities[e];
  }
  field(e: string, k: string) { return this.fields[e]?.find(f => f.key === k); }
  relation(e: string, field: string) { return this.relations.find(r => r.from === e && r.field === field); }
  options(name: string): { value: string; label: string; order: number }[] {
    return Object.entries(this.raw.enum_options).filter(([k]) => k.startsWith(name + '.'))
      .map(([k, s]) => ({ value: k.slice(name.length + 1), label: s.label, order: s.order ?? 99 }))
      .sort((a, b) => a.order - b.order);
  }
  states(e: string): State[] {
    if (!this.raw.workflow_definitions[e]) return [];
    return Object.entries(this.raw.workflow_states).filter(([k]) => k.startsWith(e + '.'))
      .map(([k, s]) => ({ ...s, key: k.slice(e.length + 1) })).sort((a, b) => a.order - b.order);
  }
  /** Nearest move forward comes first, moves back come last. */
  transitions(e: string): Transition[] {
    const at = Object.fromEntries(this.states(e).map((s, i) => [s.key, i])), far = (t: Transition) => at[t.to] > at[t.from] ? at[t.to] - at[t.from] : 1000 + at[t.from] - at[t.to];
    return Object.entries(this.raw.workflow_transitions).filter(([k]) => k.startsWith(e + '.'))
      .map(([k, s]) => { const [from, to] = k.slice(e.length + 1).split('>'); return { ...s, from, to } as Transition; }).sort((a, b) => far(a) - far(b));
  }
  permission(role: string, e: string): Permission | undefined { return this.raw.permissions[`${role}.${e}`]; }
  portal(e: string): PortalRule | undefined { return this.raw.portal_visibility_rules[e]; }
  rules(): (Rule & { key: string })[] { return Object.entries(this.raw.rule_definitions).map(([key, s]) => ({ ...s, key })); }
  template(k: string): Template | undefined { return Object.hasOwn(this.raw.document_templates, k) ? this.raw.document_templates[k] : undefined; }
  report(k: string): Report | undefined { return Object.hasOwn(this.raw.report_definitions, k) ? this.raw.report_definitions[k] : undefined; }
  /** A translated label, or the label written in the configuration itself. */
  t(lang: string, key: string, fallback: string): string { return this.raw.translations[`${lang}:${key}`]?.text ?? fallback; }
  get timezone(): string { return this.settings.timezone ?? 'Asia/Kolkata'; }
}

export interface Change { table: Table; key: string; op?: 'set' | 'remove' | 'inherit'; spec?: any }
export interface Tenant { id: string; slug: string; name: string; pack_id: string; pack_version: number; config_version: number }

async function rowsAt(q: Q, table: Table, pack: string, tenant: string | null, version: number): Promise<Map<string, { op: string; spec: any }>> {
  const { rows } = await q.query(`select distinct on (key) key, op, spec from ${table}
     where pack_id = $1 and tenant_id is not distinct from $2::uuid and version <= $3 order by key, version desc`, [pack, tenant, version]);
  return new Map(rows.map((r: Row) => [r.key, { op: r.op, spec: r.spec }]));
}

/** Shared pack rows first, then the firm's own rows on top. The firm's version wins. */
async function build(q: Q, pack: string, packVersion: number, tenant: string | null, tenantVersion: number): Promise<Raw> {
  const raw = {} as Raw;
  for (const t of TABLES) {
    const out: Record<string, any> = {};
    const layers = [await rowsAt(q, t, pack, null, packVersion)];
    if (tenant) layers.push(await rowsAt(q, t, pack, tenant, tenantVersion));
    for (const layer of layers) for (const [k, r] of layer) {
      if (r.op === 'set') out[k] = r.spec;
      else if (r.op === 'remove') delete out[k];
    }
    raw[t] = out;
  }
  return raw;
}

const cache = new Map<string, Config>();
/** The versions are read on every request, so a publish takes effect at once with no restart. */
export async function loadConfig(q: Q, tenantId: string): Promise<{ cfg: Config; tenant: Tenant }> {
  const { rows: [t] } = await q.query('select * from tenants where id = $1', [tenantId]);
  if (!t) throw new HttpError(401, 'This firm no longer exists');
  const id = `${t.id}:${t.pack_version}.${t.config_version}`;
  let cfg = cache.get(id);
  if (!cfg) {
    cfg = new Config(await build(q, t.pack_id, t.pack_version, t.id, t.config_version), `${t.pack_version}.${t.config_version}`);
    if (cache.size > 200) cache.clear();
    cache.set(id, cfg);
  }
  return { cfg, tenant: t };
}

function applyChanges(raw: Raw, packRaw: Raw | null, changes: Change[]): Raw {
  const next = structuredClone(raw);
  for (const c of changes) {
    if (!TABLES.includes(c.table)) throw new HttpError(400, `Unknown configuration table: ${c.table}`);
    if (c.op === 'remove') delete next[c.table][c.key];
    else if (c.op === 'inherit') {
      if (packRaw?.[c.table][c.key] !== undefined) next[c.table][c.key] = packRaw[c.table][c.key];
      else delete next[c.table][c.key];
    } else next[c.table][c.key] = c.spec;
  }
  return next;
}

async function insertRows(q: Q, pack: string, tenant: string | null, version: number, changes: Change[]) {
  for (const c of changes) await q.query(
    `insert into ${c.table} (pack_id, tenant_id, key, version, op, spec) values ($1,$2,$3,$4,$5,$6)`,
    [pack, tenant, c.key, version, c.op ?? 'set', JSON.stringify(c.spec ?? {})]);
}

export class ConfigRejected extends Error {
  constructor(public problems: Problem[]) { super(problems.map(p => p.message).join('\n')); }
}

/** Check a set of changes against the rules and the firm's saved records, then publish them as one new version. */
export async function publish(slug: string, changes: Change[], by: string, note: string, opts: { dryRun?: boolean; accept?: boolean } = {}) {
  return asSystem(async q => {
    const { rows: [t] } = await q.query('select * from tenants where slug = $1 for update', [slug]);
    if (!t) throw new HttpError(404, `No firm called ${slug}`);
    const raw = await build(q, t.pack_id, t.pack_version, t.id, t.config_version);
    const packRaw = await build(q, t.pack_id, t.pack_version, null, 0);
    const next = applyChanges(raw, packRaw, changes);
    const problems = checkConfig(next);
    if (!problems.length) problems.push(...await checkRecords(q, t.id, new Config(raw, 'old'), new Config(next, 'new')));
    if (problems.some(p => p.level === 'error') || (problems.length && !opts.accept)) throw new ConfigRejected(problems);
    if (opts.dryRun) return { version: t.config_version, problems, dryRun: true };
    const version = t.config_version + 1;
    await insertRows(q, t.pack_id, t.id, version, changes);
    await finish(q, t.pack_id, t.id, version, by, note);
    await q.query('update tenants set config_version = $2 where id = $1', [t.id, version]);
    return { version, problems, dryRun: false };
  });
}

async function finish(q: Q, pack: string, tenant: string, version: number, by: string, note: string) {
  await q.query('insert into config_versions (pack_id, tenant_id, version, note, published_by) values ($1,$2,$3,$4,$5)', [pack, tenant, version, note, by]);
  await q.query(`insert into audit_log (tenant_id, action, detail) values ($1,'config_published',$2)`, [tenant, JSON.stringify({ version, note, by })]);
  await q.query(`insert into jobs (tenant_id, kind) values ($1,'build_indexes')`, [tenant]);
}

/** Restore an earlier version by publishing it again as a new one, so history is never rewritten. */
export async function rollback(slug: string, to: number, by: string, opts: { accept?: boolean } = {}) {
  const changes = await asSystem(async q => {
    const { rows: [t] } = await q.query('select * from tenants where slug = $1', [slug]);
    if (!t) throw new HttpError(404, `No firm called ${slug}`);
    if (!Number.isInteger(to) || to < 0 || to >= t.config_version) throw new HttpError(400, `Choose a version from 0 to ${t.config_version - 1}`);
    const out: Change[] = [];
    for (const table of TABLES) {
      const now = await rowsAt(q, table, t.pack_id, t.id, t.config_version);
      const then = await rowsAt(q, table, t.pack_id, t.id, to);
      for (const [key, cur] of now) {
        const old = then.get(key) ?? { op: 'inherit', spec: {} };
        if (JSON.stringify(old) !== JSON.stringify(cur)) out.push({ table, key, op: old.op as Change['op'], spec: old.spec });
      }
    }
    return out;
  });
  if (!changes.length) throw new HttpError(400, 'That version is the same as the current one');
  return publish(slug, changes, by, `Rolled back to version ${to}`, opts);
}

/** Publish the shared pack from its files. Firms move to the new version only if their own data passes the checks. */
export async function publishPack(pack: string, raw: Raw, by: string, note: string) {
  return asSystem(async q => {
    const bad = checkConfig(raw);
    if (bad.length) throw new ConfigRejected(bad);
    await q.query('insert into packs (id) values ($1) on conflict do nothing', [pack]);
    const { rows: [p] } = await q.query('select * from packs where id = $1 for update', [pack]);
    const now = await build(q, pack, p.version, null, 0);
    const changes: Change[] = [];
    for (const table of TABLES) {
      for (const [key, spec] of Object.entries(raw[table] ?? {})) if (stable(now[table][key]) !== stable(spec)) changes.push({ table, key, spec });
      for (const key of Object.keys(now[table])) if (!(key in (raw[table] ?? {}))) changes.push({ table, key, op: 'remove' });
    }
    const version = changes.length ? p.version + 1 : p.version;
    if (changes.length) {
      await insertRows(q, pack, null, version, changes);
      await q.query('insert into config_versions (pack_id, version, note, published_by) values ($1,$2,$3,$4)', [pack, version, note, by]);
      await q.query('update packs set version = $2 where id = $1', [pack, version]);
    }
    const firms: { slug: string; moved: boolean; problems: Problem[] }[] = [];
    const { rows } = await q.query('select * from tenants where pack_id = $1 and pack_version <> $2', [pack, version]);
    for (const t of rows) {
      const before = new Config(await build(q, pack, t.pack_version, t.id, t.config_version), 'old');
      const after = await build(q, pack, version, t.id, t.config_version);
      const problems = checkConfig(after);
      if (!problems.length) problems.push(...await checkRecords(q, t.id, before, new Config(after, 'new')));
      if (!problems.length) {
        await q.query('update tenants set pack_version = $2 where id = $1', [t.id, version]);
        await q.query(`insert into jobs (tenant_id, kind) values ($1,'build_indexes')`, [t.id]);
      }
      firms.push({ slug: t.slug, moved: !problems.length, problems });
    }
    return { version, changed: changes.length, firms };
  });
}

/** JSON with sorted keys: Postgres does not keep the order keys were written in. */
export const stable = (v: any): string => JSON.stringify(v, (_, x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x) ?? '';

export type { Condition };
