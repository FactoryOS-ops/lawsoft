import { HttpError, type Q, type Scope } from '../db.ts';
import type { Config, Tenant } from './config.ts';
import type { Action, Field, Permission, ScopeKind } from './types.ts';
import { formulaRefs, type Env } from './values.ts';

/** Everything the engine needs to know about one request. */
export interface Ctx extends Scope {
  q: Q; cfg: Config; tenant: Tenant; roles: string[]; userName: string; lang: string; env: Env;
  /** Set only while a rule is acting on behalf of the firm. Row-level security still applies. */
  system?: boolean; depth?: number;
}

const list = (s?: ScopeKind | ScopeKind[]): ScopeKind[] => !s ? [] : Array.isArray(s) ? s : [s];
const perms = (c: Ctx, e: string): Permission[] => c.roles.map(r => c.cfg.permission(r, e)).filter(p => !!p);

/** Which rows this person may apply an action to. An empty list means none. */
export function scopes(c: Ctx, e: string, a: Action): ScopeKind[] {
  if (c.system) return ['all'];
  if (c.audience === 'client') return a === 'view' && c.cfg.portal(e) ? ['all'] : []; // row-level security narrows this to their own
  return [...new Set(perms(c, e).flatMap(p => list(p.actions[a])))];
}
export function need(c: Ctx, e: string, a: Action): ScopeKind[] {
  c.cfg.entity(e);
  const s = scopes(c, e, a);
  if (!s.length) throw new HttpError(403, 'Your role does not allow this');
  return s;
}

/** Fields this person may see. Hidden in every role they hold means hidden. */
export function visible(c: Ctx, e: string): Field[] {
  const all = c.cfg.fields[e] ?? [];
  if (c.system) return all;
  if (c.audience === 'client') { const p = c.cfg.portal(e); return p ? all.filter(f => p.fields.includes(f.key)) : []; }
  const ps = perms(c, e).filter(p => list(p.actions.view).length);
  const shown = (entity: string, key: string) => entity === e
    ? ps.some(p => !p.hide?.includes(key))
    : perms(c, entity).some(p => list(p.actions.view).length && !p.hide?.includes(key));
  return all.filter(f => {
    if (!shown(e, f.key)) return false;
    if (f.type !== 'computed') return true;
    const r = formulaRefs(f.formula!); // a total must not reveal a field that is itself hidden
    return r.fields.every(x => shown(e, x)) && r.sums.every(s => shown(s.entity, s.field));
  });
}
export function writable(c: Ctx, e: string, a: 'create' | 'edit'): Set<string> {
  const ps = perms(c, e).filter(p => list(p.actions[a]).length);
  return new Set((c.cfg.fields[e] ?? []).filter(f => f.type !== 'computed' && (c.system || ps.some(p => !p.hide?.includes(f.key) && !p.readonly?.includes(f.key)))).map(f => f.key));
}
/** Moves open to this person from a stage. */
export const moves = (c: Ctx, e: string, state: string | null) =>
  c.audience === 'client' ? [] : c.cfg.transitions(e).filter(t => t.from === state && (c.system || t.roles.some(r => c.roles.includes(r))));

/** SQL that limits rows of `r` to the given scopes. */
export function scopeSql(c: Ctx, s: ScopeKind[], p: any[]): string {
  if (s.includes('all')) return 'true';
  p.push(c.userId); const me = `$${p.length}::uuid`;
  const parts: string[] = [];
  if (s.includes('own')) parts.push(`r.owner_id = ${me}`);
  if (s.includes('assigned')) parts.push(`r.assignees @> array[${me}]`,
    `exists (select 1 from record_links l join records up on up.id = l.to_id where l.from_id = r.id and l.scope_path and up.deleted_at is null and up.assignees @> array[${me}])`);
  return parts.length ? `(${parts.join(' or ')})` : 'false';
}
