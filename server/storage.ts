import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { DATA_DIR } from './db.ts';

const PROD = process.env.NODE_ENV === 'production';
if (PROD && (process.env.LAWSOFT_SECRET ?? '').length < 32) throw new Error('LAWSOFT_SECRET must be at least 32 characters in production');
const SECRET = process.env.LAWSOFT_SECRET || randomBytes(32).toString('hex'); // local links stop working on restart, which is fine

/** Private file storage. Swap these two functions to move files to Supabase Storage or S3. */
const root = resolve(DATA_DIR, 'files');
const at = (p: string) => { const full = resolve(root, p); if (!full.startsWith(root + sep)) throw new Error('Bad storage path'); return full; };
export async function putFile(tenantId: string, bytes: Uint8Array): Promise<string> {
  const path = join(tenantId, randomUUID());
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), bytes, { mode: 0o600 });
  return path;
}
export const getFile = (path: string) => readFile(at(path));

const sign = (s: string) => createHmac('sha256', SECRET).update(s).digest('base64url');
/** A download link that works for two minutes. */
export function signLink(fileId: string) { const exp = Date.now() + 120_000, body = `${fileId}.${exp}`; return `${body}.${sign(body)}`; }
export function readLink(token: string): string | null {
  const [id, exp, sig] = token.split('.');
  if (!sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(sign(`${id}.${exp}`));
  return a.length === b.length && timingSafeEqual(a, b) && Number(exp) > Date.now() ? id : null;
}

/** Accept only common office files, and only when the contents match the extension. */
const TYPES: Record<string, { mime: string; magic: (b: Uint8Array) => boolean }> = {
  pdf: { mime: 'application/pdf', magic: b => ascii(b, 4) === '%PDF' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: b => ascii(b, 2) === 'PK' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: b => ascii(b, 2) === 'PK' },
  doc: { mime: 'application/msword', magic: b => b[0] === 0xd0 && b[1] === 0xcf },
  jpg: { mime: 'image/jpeg', magic: b => b[0] === 0xff && b[1] === 0xd8 },
  png: { mime: 'image/png', magic: b => b[0] === 0x89 && ascii(b.slice(1), 3) === 'PNG' },
  txt: { mime: 'text/plain; charset=utf-8', magic: b => !b.slice(0, 4096).includes(0) },
};
const ascii = (b: Uint8Array, n: number) => Buffer.from(b.slice(0, n)).toString('latin1');
export const MAX_FILE = 25 * 1024 * 1024;
export function fileType(name: string, bytes: Uint8Array): string | null {
  const ext = name.split('.').pop()!.toLowerCase().replace('jpeg', 'jpg'), t = Object.hasOwn(TYPES, ext) ? TYPES[ext] : null;
  return t && t.magic(bytes) ? t.mime : null;
}
