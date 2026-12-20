import { asSystem, migrate, type Row } from './db.ts';
import { publishPack, TABLES } from './engine/config.ts';
import { DUMP } from './jobs.ts';
import { readPack } from './pack.ts';

export async function installPack(name: string, by: string, note = 'Pack update') { return publishPack(name, readPack(name), by, note); }

export async function createFirm(p: { slug: string; name: string; pack: string; settings?: Record<string, any> }): Promise<string> {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(p.slug)) throw new Error('Use lower-case letters, numbers and dashes for the short name');
  return asSystem(async q => {
    const { rows: [pack] } = await q.query('select * from packs where id = $1', [p.pack]);
    if (!pack) throw new Error(`Pack ${p.pack} is not installed. Run: npm run migrate`);
    const { rows: [t] } = await q.query('insert into tenants (slug, name, pack_id, pack_version, config_version) values ($1,$2,$3,$4,1) returning id', [p.slug, p.name, p.pack, pack.version]);
    for (const [k, v] of Object.entries({ firm_name: p.name, ...p.settings })) await q.query(`insert into tenant_settings (pack_id, tenant_id, key, version, spec) values ($1,$2,$3,1,$4)`, [p.pack, t.id, k, JSON.stringify({ value: v })]);
    await q.query(`insert into config_versions (pack_id, tenant_id, version, note, published_by) values ($1,$2,1,'Firm created','system')`, [p.pack, t.id]);
    await q.query(`insert into jobs (tenant_id, kind) values ($1,'build_indexes')`, [t.id]);
    return t.id;
  });
}

const insert = async (q: any, table: string, rows: Row[], skip: string[] = []) => {
  for (const r of rows) {
    const cols = Object.keys(r).filter(k => !skip.includes(k));
    await q.query(`insert into ${table} (${cols.map(c => `"${c}"`).join(',')}) overriding system value values (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
      cols.map(c => r[c] !== null && typeof r[c] === 'object' && !Array.isArray(r[c]) ? JSON.stringify(r[c]) : r[c]));
  }
};

/** Bring a firm back from an export or a daily backup. Refuses to write over a firm that is still there. */
export async function restoreFirm(dump: Row) {
  if (dump.format !== 'lawsoft-export-1') throw new Error('This is not a LawSoft export');
  await migrate();
  await asSystem(async q => {
    if ((await q.query('select 1 from tenants where id = $1 or slug = $2', [dump.tenant.id, dump.tenant.slug])).rowCount) throw new Error(`A firm called ${dump.tenant.slug} is already here`);
    const { rows: [pack] } = await q.query('select version from packs where id = $1', [dump.tenant.pack_id]);
    if (!pack || pack.version < dump.tenant.pack_version) throw new Error(`Install the ${dump.tenant.pack_id} pack, version ${dump.tenant.pack_version} or later, first`);
    await insert(q, 'tenants', [{ ...dump.tenant, staging_of: null }]);
    for (const u of dump.users) {
      const { rows: [same] } = await q.query('select id from users where id = $1 or email = $2', [u.id, u.email]);
      if (same && same.id !== u.id) throw new Error(`${u.email} already has a different account here`);
      if (!same) await insert(q, 'users', [u]);
    }
    // Sequence-numbered tables get new numbers so they cannot clash with other firms.
    for (const t of DUMP) await insert(q, t, dump[t] ?? [], ['audit_log', 'events', 'config_versions', ...TABLES].includes(t) ? ['id'] : []);
  });
}

/** A separate copy of a firm for trying configuration first. It shares no rows with the live firm. */
export async function makeStaging(slug: string) {
  return asSystem(async q => {
    const { rows: [t] } = await q.query('select * from tenants where slug = $1', [slug]);
    if (!t) throw new Error(`No firm called ${slug}`);
    if (t.staging_of) throw new Error('That is already a staging copy');
    const name = `${slug}-staging`;
    if ((await q.query('select 1 from tenants where slug = $1', [name])).rowCount) throw new Error(`${name} already exists`);
    const { rows: [s] } = await q.query(`insert into tenants (slug, name, pack_id, pack_version, config_version, staging_of) values ($1,$2,$3,$4,$5,$6) returning id`, [name, `${t.name} (staging)`, t.pack_id, t.pack_version, t.config_version, t.id]);
    for (const table of TABLES) await q.query(`insert into ${table} (pack_id, tenant_id, key, version, op, spec) select pack_id, $2, key, version, op, spec from ${table} where tenant_id = $1`, [t.id, s.id]);
    await q.query(`insert into config_versions (pack_id, tenant_id, version, note, published_by, published_at) select pack_id, $2, version, note, published_by, published_at from config_versions where tenant_id = $1`, [t.id, s.id]);
    await q.query('create temp table ids on commit drop as select id as old, gen_random_uuid() as new from records where tenant_id = $1 and deleted_at is null', [t.id]);
    await q.query(`insert into records (id, tenant_id, entity, data, title, state, owner_id, assignees, config_version, created_at, updated_at)
      select i.new, $2, r.entity, coalesce((select jsonb_object_agg(e.key, coalesce(to_jsonb(x.new::text), e.value)) from jsonb_each(r.data) e left join ids x on jsonb_typeof(e.value) = 'string' and x.old::text = e.value #>> '{}'), '{}'),
        r.title, r.state, r.owner_id, r.assignees, r.config_version, r.created_at, r.updated_at from records r join ids i on i.old = r.id where r.tenant_id = $1`, [t.id, s.id]);
    await q.query(`insert into record_links select $2, a.new, b.new, l.relation, l.client_path, l.scope_path from record_links l join ids a on a.old = l.from_id join ids b on b.old = l.to_id where l.tenant_id = $1`, [t.id, s.id]);
    // Staff can open the copy. Clients and uploaded files are left out on purpose.
    await q.query(`insert into user_roles (user_id, tenant_id, role) select user_id, $2, role from user_roles where tenant_id = $1 and client_record_id is null`, [t.id, s.id]);
    return name;
  });
}
