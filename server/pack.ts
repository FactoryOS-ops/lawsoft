import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { TABLES, type Raw } from './engine/config.ts';

/** Read a pack folder: one YAML file per configuration table, plus Word templates. */
export function readPack(name: string): Raw {
  const dir = new URL(`../packs/${name}/`, import.meta.url), raw = {} as Raw;
  for (const t of TABLES) { const f = new URL(`${t}.yaml`, dir); raw[t] = existsSync(f) ? parse(readFileSync(f, 'utf8')) ?? {} : {}; }
  for (const t of Object.values(raw.document_templates)) t.docx_base64 = readFileSync(new URL(`templates/${t.file}`, dir)).toString('base64');
  return raw;
}
