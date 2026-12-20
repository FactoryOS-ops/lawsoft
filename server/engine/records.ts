import { HttpError, type Row } from '../db.ts';
import { moves, need, scopes, scopeSql, visible, writable, type Ctx } from './access.ts';
import { needed } from './check.ts';
import type { Action, Condition, Field, ScopeKind } from './types.ts';
import { evalFormula, format, formulaRefs, isEmpty, parse, token, UUID } from './values.ts';
import { runRules } from './rules.ts';

export interface Rec { id: string; entity: string; title: string; state: string | null; rev: number; owner_id: string | null; created_at: string; updated_at: string; data: Row; refs: Record<string, any> }
export interface ListOptions { search?: string; filters?: Condition[]; sort?: string; limit?: number | null; offset?: number }

// Field keys are checked against a strict pattern when configuration is published, so they are safe inside SQL.
function expr(f: Field): string {
  const raw = `r.data->>'${f.key}'`;
  if (f.type === 'number' || f.type === 'money') return `(${raw})::numeric`;
  if (f.type === 'bool') return `coalesce((${raw})::boolean, false)`;
  return `(${raw})`;
}

export function conditionSql(c: Ctx, entity: string, cond: Condition, p: any[]): string {
  const f = cond.field === '_state' ? null : c.cfg.field(entity, cond.field);
  if (f === undefined || f?.type === 'computed') throw new HttpError(400, `Cannot filter by ${cond.field}`);
  const x = f ? expr(f) : 'r.state';
  let v = token(cond.value, c.env);
  if (cond.op === 'empty') return `nullif(r.data->>'${f?.key}', '') is null`;
  if (cond.op === 'not_empty') return `nullif(r.data->>'${f?.key}', '') is not null`;
  const check = (y: any) => {
    if (f && (f.type === 'number' || f.type === 'money')) { if (!Number.isFinite(Number(y))) throw new HttpError(400, `${f.label} needs a number`); return Number(y); }
    if (f?.type === 'bool') return y === true || y === 'true';
    return String(y);
  };
  const cast = f && (f.type === 'number' || f.type === 'money') ? 'numeric' : f?.type === 'bool' ? 'boolean' : 'text';
  if (cond.op === 'in' || cond.op === 'not_in') {
    p.push((Array.isArray(v) ? v : [v]).map(check));
    if (f?.type === 'multienum') return `${cond.op === 'in' ? '' : 'not '}coalesce(r.data->'${f.key}' ?| $${p.length}::text[], false)`;
    const any = `${x} = any($${p.length}::${cast}[])`;
    return cond.op === 'in' ? any : `(${any}) is not true`;
  }
  p.push(check(v)); const n = `$${p.length}::${cast}`;
  if (f?.type === 'multienum') return `coalesce(r.data->'${f.key}' ? $${p.length}::text, false)`;
  const ops: Record<string, string> = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' };
  if (cond.op === 'ne') return `${x} is distinct from ${n}`;
  if (!ops[cond.op]) throw new HttpError(400, `Cannot filter with ${cond.op}`);
  return `${x} ${ops[cond.op]} ${n}`;
}

function baseWhere(c: Ctx, entity: string, s: ScopeKind[], p: any[]): string[] {
  p.push(c.tenantId, entity);
  const where = [`r.tenant_id = $${p.length - 1}`, `r.entity = $${p.length}`, 'r.deleted_at is null', scopeSql(c, s, p)];
  if (c.audience === 'client') for (const w of c.cfg.portal(entity)?.when ?? []) where.push(conditionSql(c, entity, w, p));
  return where;
}

export async function list(c: Ctx, entity: string, o: ListOptions = {}): Promise<{ rows: Rec[]; total: number }> {
  const s = need(c, entity, 'view');
  const seen = visible(c, entity), p: any[] = [];
  const mustSee = (k: string) => {
    if (k === '_state') { if (c.audience === 'client' && !c.cfg.portal(entity)?.show_state) throw new HttpError(403, 'That is not available'); return; }
    if (!seen.some(f => f.key === k)) throw new HttpError(403, 'You cannot filter or sort by that field');
  };
  const where = baseWhere(c, entity, s, p);
  for (const f of o.filters ?? []) { mustSee(f.field); where.push(conditionSql(c, entity, f, p)); }
  if (o.search?.trim()) {
    p.push(`%${o.search.trim().replace(/[\\%_]/g, '\\$&')}%`);
    where.push('(' + ['r.title', ...seen.filter(f => f.searchable).map(f => `(r.data->>'${f.key}')`)].map(x => `${x} ilike $${p.length}`).join(' or ') + ')');
  }
  let order = 'r.created_at desc';
  if (o.sort) {
    const desc = o.sort.startsWith('-'), k = o.sort.replace(/^-/, '');
    const col = { _created: 'r.created_at', _updated: 'r.updated_at', title: 'r.title' }[k];
    if (col) order = `${col} ${desc ? 'desc' : 'asc'}`;
    else if (k === '_state') { mustSee(k); order = `array_position($${p.push(c.cfg.states(entity).map(x => x.key))}::text[], r.state) ${desc ? 'desc' : 'asc'}`; }
    else { mustSee(k); const f = c.cfg.field(entity, k)!; if (f.type === 'computed') throw new HttpError(400, 'Cannot sort by a calculated field'); order = `${expr(f)} ${desc ? 'desc' : 'asc'} nulls last`; }
  }
  const page = o.limit === null ? '' : ` limit ${Math.min(Math.max(Math.trunc(o.limit ?? 50) || 50, 1), 500)} offset ${Math.max(Math.trunc(o.offset ?? 0) || 0, 0)}`;
  const { rows } = await c.q.query(`select r.*, count(*) over() as n from records r where ${where.join(' and ')} order by ${order}, r.id${page}`, p);
  return { rows: await present(c, entity, rows), total: rows.length ? Number(rows[0].n) : 0 };
}

/** The stored row, only if this person may apply `action` to it. Anything else looks like it does not exist. */
export async function fetchRow(c: Ctx, entity: string, id: string, action: Action = 'view', lock = false): Promise<Row> {
  const s = need(c, entity, action);
  if (!UUID.test(id)) throw new HttpError(404, 'Not found');
  const p: any[] = [];
  const where = baseWhere(c, entity, s, p);
  p.push(id);
  const { rows: [r] } = await c.q.query(`select r.* from records r where ${where.join(' and ')} and r.id = $${p.length}${lock ? ' for update' : ''}`, p);
  if (r) return r;
  if (action !== 'view') { await fetchRow(c, entity, id, 'view'); throw new HttpError(403, 'Your role does not allow this for this record'); }
  throw new HttpError(404, 'Not found');
}

export async function get(c: Ctx, entity: string, id: string) {
  const row = await fetchRow(c, entity, id);
  if (c.cfg.entity(entity).sensitive) await audit(c, 'view', entity, id);
  const [rec] = await present(c, entity, [row]);
  const can = async (a: Action) => {
    const s = scopes(c, entity, a); if (!s.length) return false;
    const p: any[] = [id]; return !!(await c.q.query(`select 1 from records r where r.id = $1 and ${scopeSql(c, s, p)}`, p)).rowCount;
  };
  const edit = await can('edit');
  return { ...rec, can: { edit, delete: await can('delete') }, moves: edit ? moves(c, entity, row.state).map(t => ({ to: t.to, label: t.label, require: required(c, entity, row, t.to) })) : [] };
}

/** Fields still needed before a record can enter a stage. */
function required(c: Ctx, entity: string, row: Row, to: string) {
  const st = c.cfg.states(entity).find(s => s.key === to);
  return c.cfg.fields[entity].filter(f => f.type !== 'computed' && isEmpty(row.data[f.key]) && (st?.require?.includes(f.key) || needed(f, row.data, to, c.env))).map(f => f.key);
}

/** Shape rows for this person: only visible fields, with calculated values and readable names for links. */
export async function present(c: Ctx, entity: string, rows: Row[]): Promise<Rec[]> {
  if (!rows.length) return [];
  const seen = visible(c, entity), ids = rows.map(r => r.id);
  const sums = new Map<string, Map<string, number>>();
  for (const f of seen) if (f.type === 'computed') for (const s of formulaRefs(f.formula!).sums) if (!sums.has(s.key)) {
    const rel = c.cfg.relations.find(r => r.from === s.entity && r.to === entity)!;
    const { rows: got } = await c.q.query(`select l.to_id, sum((r.data->>'${s.field}')::numeric) as v from record_links l join records r on r.id = l.from_id
      where l.relation = $1 and l.to_id = any($2::uuid[]) and r.deleted_at is null group by 1`, [`${s.entity}.${rel.field}`, ids]);
    sums.set(s.key, new Map(got.map((g: Row) => [g.to_id, Number(g.v)])));
  }
  const pick = (t: string) => [...new Set(rows.flatMap(r => seen.filter(f => f.type === t).map(f => r.data[f.key])).filter(Boolean))];
  const names = new Map<string, any>();
  const links = pick('link'), users = [...new Set([...pick('user'), ...(c.audience === 'staff' ? rows.map(r => r.owner_id).filter(Boolean) : [])])], files = pick('file');
  if (links.length) for (const r of (await c.q.query('select id, title, entity from records where id = any($1::uuid[])', [links])).rows)
    if (c.audience === 'staff' || c.cfg.portal(r.entity)) names.set(r.id, r.title);
  if (users.length) for (const r of (await c.q.query('select u as id, app_user_name(u) as name from unnest($1::uuid[]) u', [users])).rows) names.set(r.id, r.name);
  if (files.length) for (const r of (await c.q.query('select id, name, size, mime from files where id = any($1::uuid[])', [files])).rows) names.set(r.id, { name: r.name, size: Number(r.size), mime: r.mime });
  const showState = c.audience === 'staff' || c.cfg.portal(entity)?.show_state;
  return rows.map(r => {
    const data: Row = {}, refs: Row = {};
    for (const f of seen) {
      if (f.type === 'computed') data[f.key] = evalFormula(f.formula!, n => n.startsWith('sum(') ? sums.get(n)?.get(r.id) ?? 0 : Number(r.data[n] ?? 0));
      else { data[f.key] = r.data[f.key] ?? null; if (names.has(r.data[f.key])) refs[f.key] = names.get(r.data[f.key]); }
    }
    return { id: r.id, entity, title: r.title, state: showState ? r.state : null, rev: r.rev, owner_id: c.audience === 'staff' ? r.owner_id : null,
      created_at: r.created_at, updated_at: r.updated_at, data, refs: c.audience === 'staff' ? { ...refs, _owner: names.get(r.owner_id) } : refs };
  });
}

// ---------------------------------------------------------------- writing
async function validate(c: Ctx, entity: string, input: Row, before: Row | null, state: string | null, extra: string[] = []): Promise<Row> {
  const may = writable(c, entity, before ? 'edit' : 'create'), errors: Record<string, string> = {};
  for (const k of Object.keys(input)) {
    const f = c.cfg.field(entity, k);
    if (!f || f.type === 'computed') throw new HttpError(400, `There is no field called ${k} that can be saved`);
    if (!may.has(k)) throw new HttpError(403, `Your role cannot change ${f.label}`);
  }
  const data: Row = { ...before };
  for (const f of c.cfg.fields[entity]) {
    if (f.type === 'computed') continue;
    let v = input[f.key];
    if (!(f.key in input)) { if (before) continue; v = token(f.default, c.env); }
    try { data[f.key] = parse(f, v, n => c.cfg.options(n)); } catch (e: any) { errors[f.key] = e.message; }
  }
  for (const f of c.cfg.fields[entity]) {
    if (f.type === 'computed' || errors[f.key]) continue;
    const v = data[f.key], changed = !before || v !== before[f.key];
    if (isEmpty(v)) {
      // Someone who cannot see a field is never blocked by it.
      if (may.has(f.key) && (extra.includes(f.key) || needed(f, data, state, c.env))) errors[f.key] = 'This is required';
      continue;
    }
    if (!changed) continue;
    if (f.type === 'link') {
      const ok = await fetchRow({ ...c }, f.to!, v).catch(e => { if (e instanceof HttpError) return null; throw e; });
      if (!ok) errors[f.key] = 'Choose one from the list';
    }
    if (f.type === 'user') {
      const { rowCount } = await c.q.query('select 1 from user_roles where user_id = $1 and tenant_id = $2 and client_record_id is null', [v, c.tenantId]);
      if (!rowCount) errors[f.key] = 'Choose one from the list';
    }
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Some details need attention', errors);
  return data;
}

/** A note on a hearing belongs to that hearing's case: shared parents are filled in, and must agree. */
async function inheritParents(c: Ctx, entity: string, input: Row, before: Row | null) {
  const links = c.cfg.fields[entity].filter(f => f.type === 'link');
  const out = { ...input };
  for (const via of links) {
    const id = out[via.key] ?? before?.[via.key];
    if (typeof id !== 'string' || !UUID.test(id)) continue;
    for (const f of links) {
      const up = f !== via && c.cfg.field(via.to!, f.key);
      if (!up || up.type !== 'link' || up.to !== f.to) continue;
      const { rows: [parent] } = await c.q.query('select data from records where id = $1 and entity = $2', [id, via.to]);
      const val = parent?.data[f.key]; if (!val) continue;
      if (f.key in out && !isEmpty(out[f.key]) && out[f.key] !== val) throw new HttpError(422, 'Some details need attention', { [via.key]: `This belongs to a different ${f.label.toLowerCase()}` });
      if (before && !(f.key in out) && before[f.key] === val) continue;
      out[f.key] = val;
    }
  }
  return out;
}

async function settle(c: Ctx, entity: string, id: string, data: Row, before: Row | null) {
  for (const f of c.cfg.fields[entity]) {
    if (before && data[f.key] === before[f.key]) continue;
    if (f.unique && !isEmpty(data[f.key])) {
      await c.q.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${c.tenantId}:${entity}.${f.key}`]);
      const { rows } = await c.q.query(`select title from records where tenant_id = $1 and entity = $2 and id <> $3 and deleted_at is null and lower(data->>'${f.key}') = lower($4)`, [c.tenantId, entity, id, data[f.key]]);
      if (rows.length) throw new HttpError(422, 'Some details need attention', { [f.key]: `Another record already has this ${f.label.toLowerCase()}` });
    }
    if (f.type === 'link') {
      const rel = c.cfg.relation(entity, f.key)!;
      await c.q.query('delete from record_links where from_id = $1 and relation = $2', [id, `${entity}.${f.key}`]);
      if (data[f.key]) await c.q.query(`insert into record_links (tenant_id, from_id, to_id, relation, client_path, scope_path) values ($1,$2,$3,$4,$5,$6)`,
        [c.tenantId, id, data[f.key], `${entity}.${f.key}`, !!rel.client_path, !!rel.scope_path]);
    }
    if (f.type === 'file' && data[f.key]) {
      // A file can be attached once, by the person who uploaded it.
      const { rowCount } = await c.q.query(`update files set record_id = $1, field = $2 where id = $3 and record_id is null and uploaded_by = $4`, [id, f.key, data[f.key], c.userId]);
      if (!rowCount) throw new HttpError(422, 'Some details need attention', { [f.key]: 'Upload the file again' });
    }
  }
  const share = c.cfg.entity(entity).share_files_when;
  await c.q.query('update files set shared_with_client = $2 where record_id = $1 and shared_with_client <> $2', [id, !!share && data[share] === true]);
}

const assignees = (c: Ctx, entity: string, d: Row) => [...new Set(c.cfg.fields[entity].filter(f => f.assigns && d[f.key]).map(f => d[f.key]))];

async function makeTitle(c: Ctx, entity: string, data: Row): Promise<string> {
  const tpl = c.cfg.entity(entity).title, parts: Record<string, string> = {};
  for (const [, k] of tpl.matchAll(/\{\{(\w+)\}\}/g)) {
    const f = c.cfg.field(entity, k), v = data[k];
    if (!f || isEmpty(v)) parts[k] = '';
    else if (f.type === 'link') parts[k] = (await c.q.query('select title from records where id = $1', [v])).rows[0]?.title ?? '';
    else if (f.type === 'user') parts[k] = (await c.q.query('select app_user_name($1) as n', [v])).rows[0]?.n ?? '';
    else parts[k] = format(f, v, (n, x) => c.cfg.options(n).find(o => o.value === x)?.label ?? x);
  }
  const t = tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => parts[k]).replace(/\s+/g, ' ').replace(/^[\s·,–-]+|[\s·,–-]+$/g, '').trim();
  return (t || c.cfg.entity(entity).label).slice(0, 400);
}
/** When a client is renamed, the titles of their cases follow. */
async function refreshTitles(c: Ctx, id: string, depth = 0) {
  if (depth > 3) return;
  const { rows } = await c.q.query('select r.id, r.entity, r.data, r.title, l.relation from record_links l join records r on r.id = l.from_id where l.to_id = $1 and r.deleted_at is null', [id]);
  for (const r of rows) {
    if (!c.cfg.entities[r.entity]?.title.includes(`{{${r.relation.split('.')[1]}}}`)) continue;
    const title = await makeTitle(c, r.entity, r.data);
    if (title !== r.title) { await c.q.query('update records set title = $2 where id = $1', [r.id, title]); await refreshTitles(c, r.id, depth + 1); }
  }
}

export async function audit(c: Ctx, action: string, entity: string | null, id: string | null, detail: Row = {}) {
  await c.q.query('insert into audit_log (tenant_id, user_id, action, entity, record_id, detail) values ($1,$2,$3,$4,$5,$6)',
    [c.tenantId, c.userId, action, entity, id, JSON.stringify(c.system ? { ...detail, by_rule: true } : detail)]);
}
async function emit(c: Ctx, type: 'created' | 'updated' | 'transition', entity: string, row: Row, before: Row | null) {
  await c.q.query('insert into events (tenant_id, type, entity, record_id, detail) values ($1,$2,$3,$4,$5)', [c.tenantId, type, entity, row.id, JSON.stringify({ state: row.state })]);
  await runRules(c, type, entity, row, before);
}

export async function create(c: Ctx, entity: string, raw: Row): Promise<string> {
  const s = need(c, entity, 'create');
  const input = await inheritParents(c, entity, raw, null);
  const state = c.cfg.states(entity).find(x => x.initial)?.key ?? null;
  const data = await validate(c, entity, input, null, state);
  const { rows: [row] } = await c.q.query(`insert into records (tenant_id, entity, data, title, state, owner_id, assignees, config_version)
    values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [c.tenantId, entity, JSON.stringify(data), await makeTitle(c, entity, data), state, c.userId, assignees(c, entity, data), c.cfg.version]);
  await settle(c, entity, row.id, data, null);
  if (!s.includes('all')) { // for example: hearing notes only on cases assigned to me
    const p: any[] = [row.id];
    if (!(await c.q.query(`select 1 from records r where r.id = $1 and ${scopeSql(c, s, p)}`, p)).rowCount) throw new HttpError(403, 'You can only add this to work assigned to you');
  }
  await audit(c, 'create', entity, row.id, { changes: Object.fromEntries(Object.entries(data).filter(([, v]) => !isEmpty(v) && v !== false).map(([k, v]) => [k, [null, v]])) });
  await emit(c, 'created', entity, row, null);
  return row.id;
}

async function write(c: Ctx, entity: string, row: Row, data: Row, state: string | null, type: 'updated' | 'transition') {
  const changes: Row = {};
  for (const k of new Set([...Object.keys(row.data), ...Object.keys(data)])) if (JSON.stringify(row.data[k] ?? null) !== JSON.stringify(data[k] ?? null)) changes[k] = [row.data[k] ?? null, data[k] ?? null];
  if (type === 'updated' && !Object.keys(changes).length) return;
  const title = await makeTitle(c, entity, data);
  const { rows: [after] } = await c.q.query(`update records set data = $2, title = $3, state = $4, assignees = $5, config_version = $6, rev = rev + 1, updated_at = now() where id = $1 returning *`,
    [row.id, JSON.stringify(data), title, state, assignees(c, entity, data), c.cfg.version]);
  await settle(c, entity, row.id, data, row.data);
  if (title !== row.title) await refreshTitles(c, row.id);
  await audit(c, type === 'transition' ? 'move' : 'update', entity, row.id, type === 'transition' ? { from: row.state, to: state, changes } : { changes });
  await emit(c, type, entity, after, row.data);
}
const fresh = (row: Row, rev?: number) => { if (rev !== undefined && rev !== row.rev) throw new HttpError(409, 'Someone else changed this record while you were editing. Reload it and try again.'); };

export async function update(c: Ctx, entity: string, id: string, raw: Row, rev?: number) {
  const row = await fetchRow(c, entity, id, 'edit', true); fresh(row, rev);
  const input = await inheritParents(c, entity, raw, row.data);
  await write(c, entity, row, await validate(c, entity, input, row.data, row.state), row.state, 'updated');
}

export async function transition(c: Ctx, entity: string, id: string, to: string, raw: Row = {}, rev?: number) {
  const row = await fetchRow(c, entity, id, 'edit', true); fresh(row, rev);
  if (!moves(c, entity, row.state).some(t => t.to === to)) throw new HttpError(403, 'That move is not allowed from the current stage');
  const st = c.cfg.states(entity).find(s => s.key === to)!;
  await write(c, entity, row, await validate(c, entity, raw, row.data, to, st.require), to, 'transition');
}

/** Records are hidden, not erased, and can be restored from the database. */
export async function remove(c: Ctx, entity: string, id: string) {
  await fetchRow(c, entity, id, 'delete', true);
  const { rows } = await c.q.query('select r.entity, count(*)::int as n from record_links l join records r on r.id = l.from_id where l.to_id = $1 and r.deleted_at is null group by 1', [id]);
  if (rows.length) throw new HttpError(409, `This still has ${rows.map((r: Row) => `${r.n} ${(r.n === 1 ? c.cfg.entities[r.entity].label : c.cfg.entities[r.entity].plural).toLowerCase()}`).join(', ')}. Remove those first.`);
  await c.q.query('update records set deleted_at = now(), rev = rev + 1 where id = $1', [id]);
  await audit(c, 'delete', entity, id);
}

/** Records that point at this one, grouped by kind. */
export async function related(c: Ctx, entity: string, id: string) {
  await fetchRow(c, entity, id);
  const out = [];
  for (const rel of c.cfg.relations.filter(r => r.to === entity)) {
    if (!scopes(c, rel.from, 'view').length || !visible(c, rel.from).some(f => f.key === rel.field)) continue;
    const { rows, total } = await list(c, rel.from, { filters: [{ field: rel.field, op: 'eq', value: id }], sort: c.cfg.raw.view_definitions[`${rel.from}.list`]?.related_sort ?? '-_created', limit: 100 });
    out.push({ entity: rel.from, field: rel.field, label: rel.label_many, rows, total, can_create: scopes(c, rel.from, 'create').length > 0 });
  }
  return out;
}

export async function history(c: Ctx, entity: string, id: string) {
  if (c.audience === 'client') throw new HttpError(403, 'That is not available');
  await fetchRow(c, entity, id);
  const seen = new Map(visible(c, entity).map(f => [f.key, f]));
  const { rows } = await c.q.query(`select id, at, action, detail, app_user_name(user_id) as who from audit_log where record_id = $1 and action <> 'view' order by id desc limit 200`, [id]);
  const ids = [...new Set(rows.flatMap((r: Row) => Object.entries(r.detail.changes ?? {}).filter(([k]) => /^(link|user)$/.test(seen.get(k)?.type ?? '')).flatMap(([, v]: any) => v)).filter(Boolean))];
  const names: Row = {};
  if (ids.length) {
    for (const r of (await c.q.query('select id, title from records where id = any($1::uuid[])', [ids])).rows) names[r.id] = r.title;
    for (const r of (await c.q.query('select u as id, app_user_name(u) as n from unnest($1::uuid[]) u', [ids])).rows) if (r.n) names[r.id] = r.n;
  }
  return rows.map((r: Row) => ({ id: r.id, at: r.at, action: r.action, who: r.who, by_rule: !!r.detail.by_rule, from: r.detail.from, to: r.detail.to, note: r.detail.name,
    changes: Object.entries(r.detail.changes ?? {}).filter(([k]) => seen.has(k)).map(([k, [a, b]]: any) => ({ field: k, before: names[a] ?? a, after: names[b] ?? b })) }));
}
