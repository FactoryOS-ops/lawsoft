-- LawSoft schema. Safe to run repeatedly. Works on any Postgres 15+ including Supabase.
create extension if not exists pg_trgm;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'lawsoft_app') then
    create role lawsoft_app nologin nobypassrls;
  end if;
  execute format('grant lawsoft_app to %I', current_user);
end $$;

-- ---------------------------------------------------------------- platform
create table if not exists packs (
  id text primary key,
  version int not null default 0
);

create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  pack_id text not null references packs(id),
  pack_version int not null default 0,
  config_version int not null default 0,
  staging_of uuid references tenants(id),
  last_sweep date,
  last_backup date,
  created_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  name text not null,
  phone text,
  password_hash text,
  lang text not null default 'en',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- firm data
create table if not exists records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  entity text not null,
  data jsonb not null default '{}',
  title text not null default '',
  state text,
  owner_id uuid references users(id),
  assignees uuid[] not null default '{}',
  config_version text not null,
  rev int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (tenant_id, id)
);
create index if not exists records_entity on records (tenant_id, entity, created_at desc) where deleted_at is null;
create index if not exists records_assignees on records using gin (assignees);
create index if not exists records_title on records using gin (title gin_trgm_ops);

-- Both ends carry the tenant, so a link can never cross firms.
create table if not exists record_links (
  tenant_id uuid not null,
  from_id uuid not null,
  to_id uuid not null,
  relation text not null,
  client_path boolean not null default false,
  scope_path boolean not null default false,
  primary key (from_id, relation),
  foreign key (tenant_id, from_id) references records (tenant_id, id),
  foreign key (tenant_id, to_id) references records (tenant_id, id)
);
create index if not exists record_links_to on record_links (to_id, relation);

create table if not exists user_roles (
  user_id uuid not null references users(id),
  tenant_id uuid not null references tenants(id),
  role text not null,
  client_record_id uuid,
  primary key (user_id, tenant_id, role),
  foreign key (tenant_id, client_record_id) references records (tenant_id, id)
);

create table if not exists files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  record_id uuid,
  field text,
  name text not null,
  mime text not null,
  size bigint not null,
  storage_path text not null,
  shared_with_client boolean not null default false,
  uploaded_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, record_id) references records (tenant_id, id)
);
create index if not exists files_record on files (record_id);

create table if not exists audit_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references tenants(id),
  at timestamptz not null default now(),
  user_id uuid,
  action text not null,
  entity text,
  record_id uuid,
  detail jsonb not null default '{}'
);
create index if not exists audit_tenant on audit_log (tenant_id, id desc);
create index if not exists audit_record on audit_log (record_id, id desc);

create table if not exists events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references tenants(id),
  at timestamptz not null default now(),
  type text not null,
  entity text,
  record_id uuid,
  detail jsonb not null default '{}'
);

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  user_id uuid not null references users(id),
  channel text not null,
  subject text not null default '',
  body text not null,
  record_id uuid,
  entity text,
  status text not null default 'queued',
  error text,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  read_at timestamptz,
  unique (tenant_id, dedupe_key)
);
create index if not exists notifications_user on notifications (user_id, created_at desc);

create table if not exists jobs (
  id bigint generated always as identity primary key,
  tenant_id uuid references tenants(id),
  kind text not null,
  payload jsonb not null default '{}',
  status text not null default 'queued',
  attempts int not null default 0,
  run_at timestamptz not null default now(),
  started_at timestamptz,
  error text,
  dedupe_key text unique,
  created_at timestamptz not null default now()
);
create index if not exists jobs_ready on jobs (run_at) where status = 'queued';

-- ---------------------------------------------------------------- logins (engine only, never granted to lawsoft_app)
create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users(id),
  tenant_id uuid not null references tenants(id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists login_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  kind text not null,             -- 'otp' or 'reset'
  secret_hash text not null,
  tries int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists login_attempts (
  id bigint generated always as identity primary key,
  key text not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_key on login_attempts (key, at);

-- ---------------------------------------------------------------- configuration
-- Every configuration table has the same shape. Rows are never changed in place:
-- a publish inserts a new row with a higher version, so any version can be rebuilt.
--   op = 'set'      this spec applies
--   op = 'remove'   the row is switched off
--   op = 'inherit'  a firm's own version is withdrawn; the shared pack applies again
do $$
declare t text;
begin
  foreach t in array array[
    'entity_definitions','field_definitions','relationship_definitions','enum_definitions','enum_options',
    'workflow_definitions','workflow_states','workflow_transitions','roles','permissions','view_definitions',
    'portal_visibility_rules','document_templates','rule_definitions','message_templates','report_definitions',
    'dashboard_definitions','translations','tenant_settings']
  loop
    execute format($f$
      create table if not exists %1$I (
        id bigint generated always as identity primary key,
        pack_id text not null references packs(id),
        tenant_id uuid references tenants(id),
        key text not null,
        version int not null,
        op text not null default 'set' check (op in ('set','remove','inherit')),
        spec jsonb not null default '{}',
        unique nulls not distinct (pack_id, tenant_id, key, version)
      )$f$, t);
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists read on %I', t);
    execute format($f$create policy read on %I for select to lawsoft_app
      using (tenant_id is null or tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$f$, t);
    execute format('grant select on %I to lawsoft_app', t);
  end loop;
end $$;

create table if not exists config_versions (
  id bigint generated always as identity primary key,
  pack_id text not null references packs(id),
  tenant_id uuid references tenants(id),
  version int not null,
  note text not null default '',
  published_by text not null,
  published_at timestamptz not null default now(),
  unique nulls not distinct (pack_id, tenant_id, version)
);

-- ---------------------------------------------------------------- row-level security
-- The API sets these three settings at the start of every transaction. If they are
-- missing, every policy below evaluates to "no rows".
create or replace function app_tenant() returns uuid language sql stable as
  $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;
create or replace function app_user() returns uuid language sql stable as
  $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
create or replace function app_client() returns uuid language sql stable as
  $$ select nullif(current_setting('app.client_id', true), '')::uuid $$;
create or replace function app_is_staff() returns boolean language sql stable as
  $$ select coalesce(current_setting('app.audience', true), '') = 'staff' $$;

-- True when a record is the client's own record or leads up to it through links marked client_path.
create or replace function app_client_reaches(rid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  with recursive up(id, depth) as (
    select rid, 0
    union
    select l.to_id, up.depth + 1 from up
      join record_links l on l.from_id = up.id and l.client_path and l.tenant_id = app_tenant()
     where up.depth < 5
  )
  select app_client() is not null and exists (select 1 from up where id = app_client())
$$;

-- Display names only, and only for people in the same firm.
create or replace function app_user_name(uid uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select u.name from users u
   where u.id = uid and exists (select 1 from user_roles r where r.user_id = u.id and r.tenant_id = app_tenant())
$$;

create or replace function refuse_change() returns trigger language plpgsql as
  $$ begin raise exception 'The audit log is append-only'; end $$;
drop trigger if exists audit_append_only on audit_log;
create trigger audit_append_only before update or delete or truncate on audit_log
  for each statement execute function refuse_change();

alter table tenants enable row level security;
alter table users enable row level security;
alter table user_roles enable row level security;
alter table records enable row level security;
alter table record_links enable row level security;
alter table files enable row level security;
alter table audit_log enable row level security;
alter table events enable row level security;
alter table notifications enable row level security;
alter table jobs enable row level security;
alter table sessions enable row level security;
alter table login_challenges enable row level security;
alter table login_attempts enable row level security;
alter table config_versions enable row level security;
alter table packs enable row level security;

do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public' and policyname like 'ls_%' loop
    execute format('drop policy %I on %I', p.policyname, p.tablename);
  end loop;
end $$;

create policy ls_tenant on tenants for select to lawsoft_app using (id = app_tenant());
create policy ls_users on users for select to lawsoft_app using (
  id = app_user() or (app_is_staff() and exists (
    select 1 from user_roles r where r.user_id = users.id and r.tenant_id = app_tenant())));
create policy ls_roles on user_roles for select to lawsoft_app using (
  tenant_id = app_tenant() and (app_is_staff() or user_id = app_user()));

create policy ls_rec_staff on records for all to lawsoft_app
  using (tenant_id = app_tenant() and app_is_staff())
  with check (tenant_id = app_tenant() and app_is_staff());
create policy ls_rec_client on records for select to lawsoft_app
  using (tenant_id = app_tenant() and deleted_at is null and app_client_reaches(id));

create policy ls_link_staff on record_links for all to lawsoft_app
  using (tenant_id = app_tenant() and app_is_staff())
  with check (tenant_id = app_tenant() and app_is_staff());
create policy ls_link_client on record_links for select to lawsoft_app
  using (tenant_id = app_tenant() and app_client_reaches(from_id) and app_client_reaches(to_id));

create policy ls_file_staff on files for all to lawsoft_app
  using (tenant_id = app_tenant() and app_is_staff())
  with check (tenant_id = app_tenant() and app_is_staff());
create policy ls_file_client on files for select to lawsoft_app
  using (tenant_id = app_tenant() and shared_with_client and record_id is not null and app_client_reaches(record_id));

create policy ls_audit_write on audit_log for insert to lawsoft_app
  with check (tenant_id = app_tenant() and user_id is not distinct from app_user());
create policy ls_audit_read on audit_log for select to lawsoft_app
  using (tenant_id = app_tenant() and app_is_staff());
create policy ls_events on events for all to lawsoft_app
  using (tenant_id = app_tenant() and app_is_staff()) with check (tenant_id = app_tenant() and app_is_staff());
create policy ls_notif_staff on notifications for insert to lawsoft_app
  with check (tenant_id = app_tenant() and app_is_staff());
create policy ls_notif_own on notifications for select to lawsoft_app
  using (tenant_id = app_tenant() and user_id = app_user());
create policy ls_notif_read on notifications for update to lawsoft_app
  using (tenant_id = app_tenant() and user_id = app_user()) with check (tenant_id = app_tenant() and user_id = app_user());
create policy ls_jobs on jobs for insert to lawsoft_app
  with check (tenant_id = app_tenant() and app_is_staff());
create policy ls_cfgv on config_versions for select to lawsoft_app
  using (tenant_id = app_tenant() and app_is_staff());

grant usage on schema public to lawsoft_app;
grant select on tenants, user_roles, config_versions to lawsoft_app;
grant select (id, email, name, phone, lang, active) on users to lawsoft_app;
grant select, insert, update on records, files to lawsoft_app;
grant select, insert, update, delete on record_links to lawsoft_app;
grant select, insert on audit_log, events to lawsoft_app;
grant select, insert on notifications to lawsoft_app;
grant update (read_at) on notifications to lawsoft_app;
grant insert on jobs to lawsoft_app;

-- Supabase exposes the public schema through its own REST API; shut that door.
do $$ declare r text; begin
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke execute on all functions in schema public from %I', r);
    end if;
  end loop;
end $$;
revoke execute on function app_client_reaches(uuid), app_user_name(uuid) from public;
grant execute on function app_client_reaches(uuid), app_user_name(uuid) to lawsoft_app;
