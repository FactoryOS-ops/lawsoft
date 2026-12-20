import type { Condition, Field } from './types.ts';
import type { Row } from '../db.ts';

export const isEmpty = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const localDate = (tz: string, at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
export const localTime = (tz: string, at = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
export function addDays(date: string, n: number) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

export interface Env { today: string; me: string | null }
export function token(v: any, env: Env): any {
  if (Array.isArray(v)) return v.map(x => token(x, env));
  if (v === '$me') return env.me;
  const m = typeof v === 'string' && /^\$today(?:([+-])(\d{1,4}))?$/.exec(v);
  return m ? addDays(env.today, m[1] ? Number(m[1] + m[2]) : 0) : v;
}

/** One small set of operators, shared by rules, required checks, portal visibility and reports. */
export function matches(c: Condition, data: Row, state: string | null, env: Env, before?: Row): boolean {
  const v = c.field === '_state' ? state : data[c.field];
  const want = token(c.value, env);
  switch (c.op) {
    case 'eq': return typeof want === 'boolean' ? !!v === want : v === want;
    case 'ne': return typeof want === 'boolean' ? !!v !== want : v !== want;
    case 'in': return want.includes(v);
    case 'not_in': return !want.includes(v);
    case 'gt': return !isEmpty(v) && v > want;
    case 'gte': return !isEmpty(v) && v >= want;
    case 'lt': return !isEmpty(v) && v < want;
    case 'lte': return !isEmpty(v) && v <= want;
    case 'empty': return isEmpty(v);
    case 'not_empty': return !isEmpty(v);
    case 'changed': return !before || JSON.stringify(before[c.field] ?? null) !== JSON.stringify(v ?? null);
    default: return false; // an unknown operator never matches
  }
}

// ---------------------------------------------------------------- formulas: + - * / ( ) numbers, fields, sum(entity.field)
const TOKEN = /\s*(sum\([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\)|[a-z][a-z0-9_]*|\d+(?:\.\d+)?|[-+*/()])/y;
function lex(src: string) {
  const out: string[] = []; TOKEN.lastIndex = 0; const s = src.trim();
  while (TOKEN.lastIndex < s.length) { const m = TOKEN.exec(s); if (!m) throw new Error(`The formula "${src}" is not valid`); out.push(m[1]); }
  return out;
}
export function formulaRefs(src: string) {
  const toks = lex(src);
  return {
    fields: toks.filter(t => /^[a-z][a-z0-9_]*$/.test(t)),
    sums: toks.filter(t => t.startsWith('sum(')).map(t => { const [entity, field] = t.slice(4, -1).split('.'); return { entity, field, key: t }; }),
  };
}
export function evalFormula(src: string, get: (name: string) => number): number {
  const t = lex(src); let i = 0;
  const atom = (): number => {
    const x = t[i++];
    if (x === undefined) throw new Error(`The formula "${src}" is incomplete`);
    if (x === '(') { const v = sum(); if (t[i++] !== ')') throw new Error(`The formula "${src}" is missing a bracket`); return v; }
    if (x === '-') return -atom();
    if (/^\d/.test(x)) return Number(x);
    if (/^[a-z]/.test(x)) return get(x) || 0;
    throw new Error(`The formula "${src}" is not valid`);
  };
  const product = () => { let v = atom(); while (t[i] === '*' || t[i] === '/') { const op = t[i++], r = atom(); v = op === '*' ? v * r : r === 0 ? 0 : v / r; } return v; };
  const sum = () => { let v = product(); while (t[i] === '+' || t[i] === '-') v = t[i++] === '+' ? v + product() : v - product(); return v; };
  const v = sum();
  if (i !== t.length) throw new Error(`The formula "${src}" is not valid`);
  return round2(v);
}

// ---------------------------------------------------------------- validation
/** Turns submitted input into a stored value, or throws a message for the person filling in the form. */
export function parse(f: Field, v: any, options: (name: string) => { value: string }[]): any {
  if (typeof v === 'string') v = v.trim();
  if (isEmpty(v)) return f.type === 'bool' ? false : null;
  const bad = (m: string) => { throw new Error(m); };
  switch (f.type) {
    case 'text': case 'longtext': {
      if (typeof v !== 'string') bad('Enter text');
      const max = f.max_length ?? (f.type === 'text' ? 300 : 20000);
      if (v.length > max) bad(`Use ${max} characters or fewer`);
      if (f.pattern && !new RegExp(f.pattern).test(v)) bad(f.pattern_help ?? 'This is not in the right format');
      return v;
    }
    case 'number': case 'money': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, ''));
      if (!Number.isFinite(n) || Math.abs(n) > 1e13) bad('Enter a number');
      const min = f.min ?? (f.type === 'money' ? 0 : undefined);
      if (min !== undefined && n < min) bad(min === 0 ? 'This cannot be negative' : `Enter ${min} or more`);
      if (f.max !== undefined && n > f.max) bad(`Enter ${f.max} or less`);
      return f.type === 'money' ? round2(n) : n;
    }
    case 'date': {
      if (typeof v !== 'string' || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(v)) bad('Enter a valid date');
      const d = new Date(v + 'T00:00:00Z');
      if (isNaN(+d) || d.toISOString().slice(0, 10) !== v) bad('Enter a valid date');
      return v;
    }
    case 'datetime': { const d = new Date(v); if (isNaN(+d)) bad('Enter a valid date and time'); return d.toISOString(); }
    case 'enum': if (!options(f.enum!).some(o => o.value === v)) bad('Choose one of the options'); return v;
    case 'multienum': {
      if (!Array.isArray(v)) bad('Choose from the options');
      const ok = new Set(options(f.enum!).map(o => o.value));
      if (v.some((x: any) => !ok.has(x))) bad('Choose from the options');
      return [...new Set(v)];
    }
    case 'bool': if (typeof v !== 'boolean') bad('Choose yes or no'); return v;
    case 'user': case 'link': case 'file': if (typeof v !== 'string' || !UUID.test(v)) bad('Choose one from the list'); return v;
    default: return null;
  }
}

/** Plain-text form of a value, for documents, messages and spreadsheets. */
export function format(f: Field, v: any, label: (name: string, value: string) => string, doc = false): string {
  if (isEmpty(v)) return '';
  switch (f.type === 'computed' ? f.result ?? 'number' : f.type) {
    case 'money': return doc ? `Rs. ${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}/-` : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    case 'number': return String(v);
    case 'date': return new Date(v + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    case 'datetime': return new Date(v).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
    case 'enum': return label(f.enum!, v);
    case 'multienum': return v.map((x: string) => label(f.enum!, x)).join(', ');
    case 'bool': return v ? 'Yes' : 'No';
    default: return String(v);
  }
}
