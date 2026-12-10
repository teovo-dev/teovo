// Teovo's own tables. Core tables are always created; a feature's tables only when that feature is on.
// Nothing here touches the app's tables. Ids of tenants and users are text, so any app's ids fit.

export interface Migration { id: string; sql: string }

export interface SchemaOptions {
  /** Features switched on in createAssistant({ features }). Only their tables are created. */
  features?: { proposals?: boolean; files?: boolean }
  /**
   * Row-level rules that match the app's own tenancy, as SQL expressions returning text. When given, every
   * tv_ table gets rules so a user sees only their own tenant's rows (and only their own threads).
   * Example for scoops on Supabase: { tenant: 'public.current_business_id()::text', user: 'auth.uid()::text' }.
   */
  rls?: RlsRules | 'server-only'
}

/** Row-level rules built from the app's own tenancy (see SchemaOptions.rls). */
export interface RlsRules {
  /** SQL returning the current tenant id as text, e.g. "current_setting('app.tenant', true)". */
  tenant: string
  /** SQL returning the current user id as text, e.g. "auth.uid()::text". */
  user: string
  /**
   * The database roles the app's server connects as (a restricted role that sets app.tenant and app.user per
   * transaction). Only they may write, and only their own tenant's rows. Default: any role that is not one of the
   * browser's API roles (Supabase's anon and authenticated). Never list anon or authenticated here: the browser can
   * sign in as those, and Teovo's tables are written only by the server.
   */
  roles?: string[]
  /**
   * Roles that may read (never write) a person's own conversations straight from the database: tv_threads (without
   * the summary) and tv_messages. Default: none, so the browser reaches Teovo's tables only through the server.
   * `npx teovo init --supabase` sets ['authenticated'].
   */
  readers?: string[]
}

/** The roles a browser can use on Supabase's API. They never write Teovo's tables. */
export const API_ROLES = ['anon', 'authenticated']

const core: Migration = {
  id: '0001_core',
  sql: `
create table if not exists tv_threads (
  id          uuid primary key,
  tenant_id   text not null,
  user_id     text not null,
  title       text,
  created_at  timestamptz not null default now(),
  archived_at timestamptz
);
create index if not exists tv_threads_owner on tv_threads (tenant_id, user_id, created_at desc);

create table if not exists tv_messages (
  seq         bigserial primary key,
  id          text not null,
  thread_id   uuid not null references tv_threads (id) on delete cascade,
  role        text not null check (role in ('user', 'assistant', 'system')),
  parts       jsonb not null,
  metadata    jsonb,
  created_at  timestamptz not null default now(),
  unique (thread_id, id)
);

create table if not exists tv_runs (
  id             uuid primary key,
  thread_id      uuid not null references tv_threads (id) on delete cascade,
  tenant_id      text not null,
  user_id        text not null,
  model          text,
  prompt_version text,
  status         text not null default 'running' check (status in ('running', 'done', 'failed', 'stopped')),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  error          text
);

create table if not exists tv_run_steps (
  id           bigserial primary key,
  run_id       uuid not null references tv_runs (id) on delete cascade,
  seq          int not null,
  type         text not null,
  tool_call_id text,
  name         text,
  input        jsonb,
  output       jsonb,
  truncated    boolean not null default false,
  error        text,
  duration_ms  int,
  created_at   timestamptz not null default now()
);
create index if not exists tv_run_steps_run on tv_run_steps (run_id, seq);

create table if not exists tv_usage (
  id         bigserial primary key,
  tenant_id  text not null,
  user_id    text not null,
  run_id     uuid,
  provider   text not null,
  model      text not null,
  unit       text not null,
  amount     numeric not null,
  created_at timestamptz not null default now()
);

create table if not exists tv_usage_daily (
  tenant_id text not null,
  user_id   text not null default '',
  day       date not null,
  unit      text not null,
  amount    numeric not null default 0,
  primary key (tenant_id, user_id, day, unit)
);

create table if not exists tv_budgets (
  tenant_id text not null,
  user_id   text not null default '',
  unit      text not null,
  period    text not null default 'day' check (period in ('day', 'month')),
  "limit"   numeric not null,
  primary key (tenant_id, user_id, unit, period)
);

create table if not exists tv_tenant_settings (
  tenant_id    text primary key,
  enabled      boolean not null default true,
  instructions text,
  glossary     jsonb,
  tools_off    jsonb
);`,
}

const proposals: Migration = {
  id: '0002_proposals',
  sql: `
create table if not exists tv_proposals (
  id             uuid primary key,
  thread_id      uuid not null references tv_threads (id) on delete cascade,
  run_id         uuid not null,
  kind           text not null,
  title          text not null,
  before         jsonb,
  after          jsonb,
  payload        jsonb,
  status         text not null default 'shown' check (status in ('shown', 'waiting_for_approval', 'confirmed', 'skipped', 'undone', 'expired')),
  decided_by     text,
  decided_at     timestamptz,
  reversible     boolean,
  undo           jsonb,
  record_version text,
  undone_at      timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists tv_proposals_thread on tv_proposals (thread_id, created_at);`,
}

const proposalSources: Migration = {
  id: '0004_proposal_sources',
  sql: `alter table tv_proposals add column if not exists untrusted_sources jsonb;`,
}

const proposalFields: Migration = {
  id: '0006_proposal_fields',
  sql: `alter table tv_proposals add column if not exists fields jsonb;`,
}

/**
 * Two functions for apps that reach the tables through an HTTP API instead of SQL (Supabase's, with
 * supabaseStorage): adding to a running total, and listing threads by latest activity. Plain SQL apps never call
 * them. They run as the caller (security invoker), so row-level rules still apply.
 */
const apiFunctions: Migration = {
  id: '0007_api_functions',
  sql: `
create or replace function tv_add_usage_daily(p_tenant text, p_user text, p_day date, p_unit text, p_amount numeric)
returns void language sql security invoker as $$
  insert into tv_usage_daily (tenant_id, user_id, day, unit, amount) values (p_tenant, p_user, p_day, p_unit, p_amount), (p_tenant, '', p_day, p_unit, p_amount)
  on conflict (tenant_id, user_id, day, unit) do update set amount = tv_usage_daily.amount + excluded.amount
$$;
create or replace function tv_list_threads(p_tenant text, p_user text, p_limit int)
returns table (id uuid, tenant_id text, user_id text, title text, created_at timestamptz, updated_at timestamptz)
language sql stable security invoker as $$
  select t.id, t.tenant_id, t.user_id, t.title, t.created_at,
         coalesce((select max(m.created_at) from tv_messages m where m.thread_id = t.id), t.created_at) as updated_at
  from tv_threads t where t.tenant_id = p_tenant and t.user_id = p_user and t.archived_at is null
  order by 6 desc limit p_limit
$$;
revoke all on function tv_add_usage_daily(text, text, date, text, numeric) from public;
revoke all on function tv_list_threads(text, text, int) from public;`,
}

/** Thumbs up or down on a reply, kept with its run. */
const ratings: Migration = {
  id: '0009_ratings',
  sql: `alter table tv_runs add column if not exists rating smallint check (rating in (-1, 1));
alter table tv_runs add column if not exists rating_note text;
alter table tv_runs add column if not exists rated_at timestamptz;`,
}

/** Who proposed, confirmed, skipped or undid each change, and when; and the questions the assistant couldn't answer. */
const auditAndMisses: Migration = {
  id: '0010_audit_misses',
  sql: `
create table if not exists tv_card_events (
  id         bigserial primary key,
  card_id    uuid not null,
  thread_id  uuid not null,
  tenant_id  text not null,
  user_id    text not null,
  kind       text not null,
  title      text not null,
  event      text not null check (event in ('proposed', 'confirmed', 'skipped', 'undone', 'expired')),
  at         timestamptz not null default now()
);
create index if not exists tv_card_events_tenant on tv_card_events (tenant_id, at desc);

create table if not exists tv_misses (
  id         bigserial primary key,
  tenant_id  text not null,
  user_id    text not null,
  thread_id  uuid,
  run_id     uuid,
  question   text not null,
  reason     text not null,
  at         timestamptz not null default now()
);
create index if not exists tv_misses_tenant on tv_misses (tenant_id, at desc);`,
}

/** A tenant's privacy notice and whether pictures are allowed; and, in the switches row, models taken out of service. */
const privacySwitches: Migration = {
  id: '0011_privacy_switches',
  sql: `alter table tv_tenant_settings add column if not exists privacy jsonb;
alter table tv_tenant_settings add column if not exists models_off jsonb;`,
}

/** One card for many records (items), and the version of the tool that made a card. */
const cardItemsVersions: Migration = {
  id: '0012_card_items_versions',
  sql: `alter table tv_proposals add column if not exists items jsonb;
alter table tv_proposals add column if not exists version int;`,
}

/** A card's change in plain sentences (Proposal.lines). */
const cardLines: Migration = {
  id: '0013_card_lines',
  sql: `alter table tv_proposals add column if not exists lines jsonb;`,
}

/** What made each card (its tool, form or tick list), so Confirm can check that it is still allowed. */
const cardSource: Migration = {
  id: '0019_card_source',
  sql: `alter table tv_proposals add column if not exists source text;`,
}

/** Pictures kept in an object store (Supabase Storage, R2) only need their owner row here, not the bytes. */
const fileIndex: Migration = {
  id: '0008_file_index',
  sql: `alter table tv_files alter column bytes drop not null;`,
}

const formats: Migration = {
  id: '0003_tenant_formats',
  sql: `alter table tv_tenant_settings add column if not exists formats jsonb;`,
}

const files: Migration = {
  id: '0005_files',
  sql: `
create table if not exists tv_files (
  id         uuid primary key,
  tenant_id  text not null,
  user_id    text not null,
  thread_id  uuid not null references tv_threads (id) on delete cascade,
  media_type text not null,
  filename   text,
  size       int not null,
  bytes      bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists tv_files_age on tv_files (created_at);`,
}

/**
 * 'server-only': only the server's own key (which bypasses row-level security) can use the tables. Row-level
 * security is on with no policies, so a signed-in browser calling the database API directly sees nothing and can
 * change nothing (it could otherwise delete its usage rows to get past a limit). On Supabase the API roles also
 * lose the right to call Teovo's functions.
 */
function serverOnlyMigration(tables: string[]): Migration {
  const sql = tables.map((t) => `alter table ${t} enable row level security;`).join('\n') + `
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on ${tables.join(', ')} to service_role;
    perform 1;
    declare q text; begin
      for q in select format('grant usage, select on sequence %s to service_role', s.relname) from pg_class s
        join pg_depend d on d.objid = s.oid join pg_class t on t.oid = d.refobjid
        where s.relkind = 'S' and t.relname = any(array['${tables.join("','")}']) and t.relnamespace = s.relnamespace
      loop execute q; end loop;
    end;
    grant execute on function tv_add_usage_daily(text, text, date, text, numeric), tv_list_threads(text, text, int) to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on ${tables.join(', ')} from anon, authenticated;
    revoke all on function tv_add_usage_daily(text, text, date, text, numeric) from anon, authenticated;
    revoke all on function tv_list_threads(text, text, int) from anon, authenticated;
  end if;
end $$;`
  return { id: 'server_only', sql }
}

function rlsMigration(tables: string[], rls: RlsRules): Migration {
  const to = (rls.roles?.length ? rls.roles : ['public']).join(', ')
  const own = `tenant_id = (${rls.tenant}) and user_id = (${rls.user})`
  const viaThread = `exists (select 1 from tv_threads t where t.id = thread_id and t.tenant_id = (${rls.tenant}) and t.user_id = (${rls.user}))`
  const rule: Record<string, string> = {
    tv_threads: own, tv_runs: own, tv_messages: viaThread, tv_proposals: viaThread,
    tv_run_events: `exists (select 1 from tv_runs r where r.id = run_id and r.tenant_id = (${rls.tenant}) and r.user_id = (${rls.user}))`,
    tv_run_steps: `exists (select 1 from tv_runs r where r.id = run_id and r.tenant_id = (${rls.tenant}) and r.user_id = (${rls.user}))`,
    tv_files: own, tv_card_events: own, tv_misses: own, tv_usage: own, tv_usage_daily: `tenant_id = (${rls.tenant})`, tv_budgets: `tenant_id = (${rls.tenant})`, tv_tenant_settings: `tenant_id = (${rls.tenant})`,
  }
  const sql = tables.map((t) =>
    `alter table ${t} enable row level security;\n` +
    `drop policy if exists ${t}_own on ${t};\n` +
    `create policy ${t}_own on ${t} for all to ${to} using (${rule[t]}) with check (${rule[t]});`).join('\n')
  return { id: `rls_${tables.join('_').replace(/tv_/g, '').slice(0, 40)}`, sql }
}

const runViewer: Migration = {
  id: '0014_run_viewer',
  sql: `alter table tv_runs add column if not exists question text;
create index if not exists tv_runs_tenant_started on tv_runs (tenant_id, started_at desc);
create index if not exists tv_usage_run on tv_usage (run_id) where run_id is not null;`,
}

/**
 * Long runs: tv_runs doubles as the queue (queued status, the job, which server holds it until when, tries, a stop
 * flag), and tv_run_events keeps each reply's stream in batches, so any server can send it, resume it or stop it.
 */
const longRuns: Migration = {
  id: '0015_long_runs',
  sql: `alter table tv_runs drop constraint if exists tv_runs_status_check;
alter table tv_runs add constraint tv_runs_status_check check (status in ('queued', 'running', 'done', 'failed', 'stopped'));
alter table tv_runs add column if not exists job jsonb;
alter table tv_runs add column if not exists worker text;
alter table tv_runs add column if not exists lease_until timestamptz;
alter table tv_runs add column if not exists attempts int not null default 0;
alter table tv_runs add column if not exists stop_requested_at timestamptz;
create index if not exists tv_runs_waiting on tv_runs (started_at) where status in ('queued', 'running');
create table if not exists tv_run_events (
  run_id     uuid not null references tv_runs (id) on delete cascade,
  attempt    int not null,
  seq        int not null,
  chunks     jsonb not null,
  created_at timestamptz not null default now(),
  primary key (run_id, attempt, seq)
);`,
}

/** A conversation's summary of its older messages, once they no longer fit in what the model sees. */
const threadSummary: Migration = {
  id: '0016_thread_summary',
  sql: `alter table tv_threads add column if not exists summary text;
alter table tv_threads add column if not exists summary_upto text;`,
}

/** Search over a person's conversations (History's search box), for apps on Supabase's API. */
const threadSearch: Migration = {
  id: '0017_thread_search',
  sql: `create or replace function tv_search_threads(p_tenant text, p_user text, p_query text, p_limit int)
returns table (id uuid, tenant_id text, user_id text, title text, created_at timestamptz, updated_at timestamptz)
language sql stable security invoker as $$
  select t.id, t.tenant_id, t.user_id, t.title, t.created_at,
         coalesce((select max(m.created_at) from tv_messages m where m.thread_id = t.id), t.created_at) as updated_at
  from tv_threads t
  where t.tenant_id = p_tenant and t.user_id = p_user and t.archived_at is null
    and (t.title ilike '%' || replace(replace(replace(p_query, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'
      or exists (select 1 from tv_messages m, jsonb_array_elements(m.parts) p where m.thread_id = t.id and p->>'type' = 'text'
        and p->>'text' ilike '%' || replace(replace(replace(p_query, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'))
  order by 6 desc limit p_limit
$$;
revoke all on function tv_search_threads(text, text, text, int) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function tv_search_threads(text, text, text, int) to service_role; end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function tv_search_threads(text, text, text, int) from anon, authenticated; end if;
end $$;`,
}

/** A tenant's own model key, encrypted by the server before it is stored (createAssistant tenantKeys). */
const tenantModelKey: Migration = {
  id: '0018_tenant_model_key',
  sql: `alter table tv_tenant_settings add column if not exists model_key text;`,
}

/** History: a person pins conversations to the top. */
const threadPins: Migration = {
  id: '0020_thread_pins',
  sql: `alter table tv_threads add column if not exists pinned_at timestamptz;`,
}

/**
 * A picture's owner row outlives its conversation, so pruning or wiping conversations never leaves a picture in an
 * object store (Supabase Storage) with nothing pointing at it. prune and wipe delete the rows themselves: pictures
 * kept in the table go with their conversation, and the store's own removeOlderThan clears the rest, files first.
 */
const filesOutliveThreads: Migration = {
  id: '0030_files_outlive_threads',
  sql: `do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'tv_files'::regclass and contype = 'f' loop
    execute format('alter table tv_files drop constraint %I', c.conname);
  end loop;
end $$;
create index if not exists tv_files_thread on tv_files (thread_id);`,
}

/** Running totals only ever go up: the function refuses a negative amount. */
const usageGuard: Migration = {
  id: '0031_usage_guard',
  sql: `create or replace function tv_add_usage_daily(p_tenant text, p_user text, p_day date, p_unit text, p_amount numeric)
returns void language plpgsql security invoker as $$
begin
  if p_amount is null or p_amount < 0 then raise exception 'tv_add_usage_daily: amount must be 0 or more'; end if;
  insert into tv_usage_daily (tenant_id, user_id, day, unit, amount) values (p_tenant, p_user, p_day, p_unit, p_amount), (p_tenant, '', p_day, p_unit, p_amount)
  on conflict (tenant_id, user_id, day, unit) do update set amount = tv_usage_daily.amount + excluded.amount;
end $$;
revoke all on function tv_add_usage_daily(text, text, date, text, numeric) from public;`,
}

/**
 * The audit trail (trail.ts in @teovo/server): one row per entry, chained by hash per tenant. Append-only: a trigger
 * refuses every update, delete and truncate, except two narrow ones made by functions that run as the tables' owner:
 * tv_erase_audit blanks summary and details on a wipe (the hashes stay, so the chain still checks), and
 * tv_prune_audit deletes entries older than a number of days, only when prune is asked to (--audit-days). `at` is
 * kept as the exact text that was hashed. Wipes and pruned conversations leave the trail alone.
 */
const auditTrail: Migration = {
  id: '0032_audit_trail',
  sql: `create table if not exists tv_audit (
  tenant_id    text not null,
  seq          bigint not null check (seq > 0),
  at           text not null,
  actor_id     text not null,
  actor_kind   text not null check (actor_kind in ('user', 'app', 'system')),
  actor_role   text,
  action       text not null,
  target_type  text,
  target_id    text,
  thread_id    text,
  run_id       text,
  summary      text not null,
  details      jsonb,
  request      jsonb,
  content_hash text not null,
  prev_hash    text,
  hash         text not null,
  erased_at    timestamptz,
  primary key (tenant_id, seq)
);
create index if not exists tv_audit_actor on tv_audit (tenant_id, actor_id, seq desc);
create or replace function tv_audit_guard() returns trigger language plpgsql as $$
declare owner_ok boolean := (select c.relowner = r.oid from pg_class c, pg_roles r where c.oid = tg_relid and r.rolname = current_user);
begin
  if tg_op = 'DELETE' and owner_ok and current_setting('teovo.audit', true) = 'prune' then return old; end if;
  if tg_op = 'UPDATE' and owner_ok and current_setting('teovo.audit', true) = 'erase'
     and (new.tenant_id, new.seq, new.at, new.actor_id, new.actor_kind, new.actor_role, new.action, new.target_type, new.target_id,
          new.thread_id, new.run_id, new.request, new.content_hash, new.prev_hash, new.hash)
         is not distinct from
         (old.tenant_id, old.seq, old.at, old.actor_id, old.actor_kind, old.actor_role, old.action, old.target_type, old.target_id,
          old.thread_id, old.run_id, old.request, old.content_hash, old.prev_hash, old.hash)
  then return new; end if;
  raise exception 'tv_audit is append-only: % is refused (a wipe erases summaries with tv_erase_audit; prune --audit-days removes old entries)', lower(tg_op);
end $$;
drop trigger if exists tv_audit_append_only on tv_audit;
create trigger tv_audit_append_only before update or delete on tv_audit for each row execute function tv_audit_guard();
drop trigger if exists tv_audit_no_truncate on tv_audit;
create trigger tv_audit_no_truncate before truncate on tv_audit for each statement execute function tv_audit_guard();
create or replace function tv_erase_audit(p_tenant text, p_actor text) returns int language plpgsql security definer as $$
declare n int;
begin
  perform set_config('teovo.audit', 'erase', true);
  update tv_audit set summary = '', details = null, erased_at = now()
    where tenant_id = p_tenant and (p_actor is null or actor_id = p_actor) and erased_at is null;
  get diagnostics n = row_count;
  perform set_config('teovo.audit', '', true);
  return n;
end $$;
create or replace function tv_prune_audit(p_days int) returns int language plpgsql security definer as $$
declare n int;
begin
  if p_days is null or p_days < 1 then raise exception 'tv_prune_audit: days must be 1 or more'; end if;
  perform set_config('teovo.audit', 'prune', true);
  delete from tv_audit where at::timestamptz < now() - make_interval(days => p_days);
  get diagnostics n = row_count;
  perform set_config('teovo.audit', '', true);
  return n;
end $$;
do $$ begin
  execute format('alter function tv_erase_audit(text, text) set search_path = %I, pg_temp', current_schema());
  execute format('alter function tv_prune_audit(int) set search_path = %I, pg_temp', current_schema());
end $$;
revoke all on function tv_erase_audit(text, text) from public;
revoke all on function tv_prune_audit(int) from public;
revoke all on function tv_audit_guard() from public;`,
}

const FUNCTIONS = ['tv_add_usage_daily(text, text, date, text, numeric)', 'tv_list_threads(text, text, int)', 'tv_search_threads(text, text, text, int)', 'tv_erase_audit(text, text)', 'tv_prune_audit(int)', 'tv_audit_guard()']
/** Functions the app's server calls (supabaseStorage through the API, postgresStorage for the trail). */
const SERVER_FUNCTIONS = FUNCTIONS.filter((f) => !f.startsWith('tv_prune_audit') && !f.startsWith('tv_audit_guard'))

/** A short, stable hash (FNV-1a), so a migration's id changes when what it was built from changes. */
function shortHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

const roleList = (roles: string[]) => roles.map((r) => (/^[a-z_][a-z0-9_$]*$/.test(r) ? r : `"${r.replace(/"/g, '""')}"`)).join(', ')

/**
 * Who may do what with Teovo's tables, in one migration that always runs last and whose id carries a hash of the
 * tables, the mode and the rules, so changing any of them (a new feature's table, other tenancy SQL, switching to
 * server-only) applies it again. See docs/decisions/0003-database-roles.md.
 *
 * - Every mode: the browser's API roles (anon, authenticated) lose every right on every tv_ table, sequence and
 *   function, tv_migrations included. Teovo's tables are written only by the server.
 * - 'server-only': row-level security on, no policies (and Teovo's earlier policies dropped): only roles that bypass
 *   it (Supabase's service_role, the tables' owner) see anything.
 * - rls: Teovo's earlier policies are replaced by a write policy for the server's roles (never the API roles), and,
 *   for `readers`, a read-only policy on a person's own conversations and messages.
 */
function accessMigration(tables: string[], rls: SchemaOptions['rls']): Migration {
  const mode = rls === 'server-only' ? 'server_only' : rls ? 'rls' : 'none'
  const all = [...tables, 'tv_migrations']
  const readers = rls && rls !== 'server-only' ? rls.readers ?? [] : []
  const arr = (xs: string[]) => `array[${xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(', ')}]`
  const parts: string[] = []
  if (mode !== 'none') {
    parts.push(all.map((t) => `alter table ${t} enable row level security;`).join('\n'))
    // Teovo's own policies, from this migration or the older ones (_own); an app's own policies are left alone.
    parts.push(`do $$ declare p record; begin
  for p in select policyname, tablename from pg_policies where schemaname = current_schema() and tablename = any(${arr(all)})
    and policyname in (tablename || '_own', tablename || '_server', tablename || '_read') loop
    execute format('drop policy %I on %I', p.policyname, p.tablename);
  end loop;
end $$;`)
  } else {
    parts.push(`alter table tv_migrations enable row level security;`)
  }
  if (rls && rls !== 'server-only') {
    const bad = (rls.roles ?? []).filter((r) => API_ROLES.includes(r))
    if (bad.length) throw new Error(`rls.roles lists ${bad.join(', ')}: those are the browser's roles and may not write Teovo's tables. List the role your server connects as, or leave roles out.`)
    const to = rls.roles?.length ? roleList(rls.roles) : 'public'
    const tenant = `(${rls.tenant})`, user = `(${rls.user})`
    const notApi = `current_user::text <> all (${arr(API_ROLES)})`
    const own = `tenant_id = ${tenant} and user_id = ${user}`
    const ownThread = `exists (select 1 from tv_threads t where t.id = thread_id and t.tenant_id = ${tenant} and t.user_id = ${user})`
    const ownRun = `exists (select 1 from tv_runs r where r.id = run_id and r.tenant_id = ${tenant} and r.user_id = ${user})`
    const rule: Record<string, string> = {
      tv_threads: own, tv_messages: ownThread, tv_proposals: ownThread, tv_run_events: ownRun, tv_run_steps: ownRun,
      // A run points only at a conversation of the same person.
      tv_runs: `${own} and exists (select 1 from tv_threads t where t.id = thread_id and t.tenant_id = tv_runs.tenant_id and t.user_id = tv_runs.user_id)`,
      tv_files: own, tv_card_events: own, tv_misses: own, tv_usage: own,
      tv_usage_daily: `tenant_id = ${tenant}`, tv_budgets: `tenant_id = ${tenant}`, tv_tenant_settings: `tenant_id = ${tenant}`, tv_audit: `tenant_id = ${tenant}`,
      // A person's own memories, and the tenant's business ones (anyone in it may read and write those).
      tv_memories: `tenant_id = ${tenant} and (user_id = ${user} or business)`,
      tv_reports: own,
      // The screen map is the tenant's: anyone in it adds what they saw; an admin's Hide is a row with no person.
      tv_screen_controls: `tenant_id = ${tenant}`,
    }
    parts.push(tables.filter((t) => rule[t]).map((t) =>
      `create policy ${t}_server on ${t} for all to ${to} using ((${rule[t]}) and ${notApi}) with check ((${rule[t]}) and ${notApi});`).join('\n'))
    if (readers.length) {
      parts.push(`create policy tv_threads_read on tv_threads for select to ${roleList(readers)} using (${own});
create policy tv_messages_read on tv_messages for select to ${roleList(readers)} using (${ownThread});`)
    }
  }
  const tableList = all.join(', ')
  /** A loop running `template` (a format() string with one %I) for each sequence behind these tables. */
  const eachSequence = (template: string) => `for q in select format('${template}', s.relname) from pg_class s
      join pg_depend d on d.objid = s.oid join pg_class t on t.oid = d.refobjid
      where s.relkind = 'S' and t.relname = any(${arr(all)}) and t.relnamespace = s.relnamespace
        and s.relnamespace = (select oid from pg_namespace where nspname = current_schema())
    loop execute q; end loop;`
  parts.push(`do $$ declare q text; begin
  if exists (select 1 from pg_roles where rolname = 'anon') and exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on ${tableList} from anon, authenticated;
    ${eachSequence('revoke all on sequence %I from anon, authenticated')}
    revoke all on function ${FUNCTIONS.join(', ')} from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on ${tables.filter((t) => t !== 'tv_audit').join(', ')} to service_role;
    grant select, insert on tv_audit to service_role;
    revoke update, delete, truncate on tv_audit from service_role;
    ${eachSequence('grant usage, select on sequence %I to service_role')}
    grant execute on function ${SERVER_FUNCTIONS.join(', ')} to service_role;
  end if;
end $$;
revoke all on function ${FUNCTIONS.join(', ')} from public;`)
  if (readers.length) {
    const others = readers.filter((r) => !API_ROLES.includes(r))
    if (others.length) parts.push(`revoke all on ${tableList} from ${roleList(others)};`)
    parts.push(`grant select (id, tenant_id, user_id, title, created_at, archived_at) on tv_threads to ${roleList(readers)};
grant select on tv_messages to ${roleList(readers)};`)
  }
  if (rls && rls !== 'server-only' && rls.roles?.length) {
    parts.push(`revoke update, delete, truncate on tv_audit from ${roleList(rls.roles)};
grant execute on function ${SERVER_FUNCTIONS.join(', ')} to ${roleList(rls.roles)};`)
  }
  const hash = shortHash(JSON.stringify({ mode, tables: all, rls }))
  return { id: `0040_access_${mode}_${hash}`, sql: parts.join('\n') }
}

/** Tenant settings: how far each kind of change may go without Confirm (lowered from the app's levels). */
const changeLevels: Migration = {
  id: '0033_change_levels',
  sql: `alter table tv_tenant_settings add column if not exists change_levels jsonb;`,
}

/** Memory: what the assistant remembers for a person or a whole tenant, and lessons it suggests. */
const memories: Migration = {
  id: '0034_memories',
  sql: `create table if not exists tv_memories (
  id            uuid primary key,
  tenant_id     text not null,
  user_id       text not null,
  business      boolean not null default false,
  text          text not null check (length(text) <= 1000),
  status        text not null check (status in ('active', 'suggested')),
  created_by    text not null,
  created_role  text,
  outside       jsonb,
  thread_id     uuid,
  uses          int not null default 0,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists tv_memories_person on tv_memories (tenant_id, user_id);
create index if not exists tv_memories_business on tv_memories (tenant_id) where business;`,
}

/** Reports: documents the assistant wrote, one row per version (`first_id` ties the versions together). */
const reports: Migration = {
  id: '0035_reports',
  sql: `create table if not exists tv_reports (
  id          uuid primary key,
  first_id    uuid not null,
  version     int not null check (version > 0),
  tenant_id   text not null,
  user_id     text not null,
  thread_id   uuid not null,
  run_id      uuid,
  title       text not null check (length(title) <= 200),
  sections    jsonb not null,
  created_at  timestamptz not null default now(),
  unique (first_id, version)
);
create index if not exists tv_reports_person on tv_reports (tenant_id, user_id, first_id);`,
}

/** Runs: the mode a reply answered in (createAssistant \`modes\`), for the run viewer and traces. */
const runMode: Migration = {
  id: '0036_run_mode',
  sql: `alter table tv_runs add column if not exists mode text check (mode is null or length(mode) <= 40);`,
}

/** Memories: pinned ones are given to every reply, before the ones picked for the question. */
const memoryPins: Migration = {
  id: '0037_memory_pins',
  sql: `alter table tv_memories add column if not exists pinned boolean not null default false;`,
}

/** A signature column for stores the app doesn't run itself (@teovo/cloud): on memories, and on cards (their state). */
const memorySeals: Migration = { id: '0038_memory_seals', sql: `alter table tv_memories add column if not exists seal text;` }
const cardSeals: Migration = { id: '0039_card_seals', sql: `alter table tv_proposals add column if not exists seal text;` }

/**
 * The screen map (decision 0008): buttons people saw on each screen, one row per tenant, screen pattern, label, person
 * and record (a hash of its id, '' for none). A row with user_id '' marks a label an admin hid from the model.
 */
const screenControls: Migration = {
  id: '0041_screen_controls',
  sql: `create table if not exists tv_screen_controls (
  tenant_id  text not null,
  screen     text not null check (length(screen) <= 300),
  label      text not null check (length(label) <= 60),
  user_id    text not null,
  record     text not null default '' check (length(record) <= 64),
  first_at   timestamptz not null default now(),
  seen_at    timestamptz not null default now(),
  primary key (tenant_id, screen, label, user_id, record)
);`,
}

/** The migrations for these options, in order. */
export function migrations(options: SchemaOptions = {}): Migration[] {
  const list: Migration[] = [core]
  const tables = ['tv_threads', 'tv_messages', 'tv_runs', 'tv_run_steps', 'tv_usage', 'tv_usage_daily', 'tv_budgets', 'tv_tenant_settings']
  if (options.features?.proposals) { list.push(proposals); tables.push('tv_proposals') }
  list.push(formats)
  if (options.features?.proposals) list.push(proposalSources, proposalFields)
  if (options.features?.files) { list.push(files); tables.push('tv_files') }
  list.push(apiFunctions, ratings)
  if (options.features?.files) list.push(fileIndex)
  const suffix = `${options.features?.proposals ? 'with_proposals' : 'core'}${options.features?.files ? '_files' : ''}`
  if (options.rls === 'server-only') list.push({ ...serverOnlyMigration(tables), id: `0101_server_only_${suffix}` })
  else if (options.rls) list.push({ ...rlsMigration(tables, options.rls), id: `0100_rls_${suffix}` })
  // Tables added later get their rules in their own migration, so apps that already ran the ones above get them too.
  list.push(auditAndMisses, privacySwitches)
  if (options.features?.proposals) list.push(cardItemsVersions, cardLines)
  list.push(runViewer)
  const later = ['tv_card_events', 'tv_misses']
  if (options.rls === 'server-only') list.push({ ...serverOnlyMigration(later), id: '0111_server_only_audit_misses' })
  else if (options.rls) list.push({ ...rlsMigration(later, options.rls), id: '0110_rls_audit_misses' })
  list.push(longRuns)
  if (options.rls === 'server-only') list.push({ ...serverOnlyMigration(['tv_run_events']), id: '0115_server_only_run_events' })
  else if (options.rls) list.push({ ...rlsMigration(['tv_run_events'], options.rls), id: '0115_rls_run_events' })
  list.push(threadSummary, threadSearch, tenantModelKey)
  if (options.features?.proposals) list.push(cardSource)
  list.push(threadPins)
  if (options.features?.files) list.push(filesOutliveThreads)
  list.push(usageGuard, auditTrail, changeLevels, memories, reports, runMode, memoryPins)
  list.push(memorySeals)
  if (options.features?.proposals) list.push(cardSeals)
  list.push(screenControls)
  // Last: who may do what, over every table above (its id changes when the tables or the rules do).
  const every = [...tables, ...later, 'tv_run_events', 'tv_audit', 'tv_memories', 'tv_reports', 'tv_screen_controls']
  list.push(accessMigration(every, options.rls))
  return list
}

/** Tables each feature needs, for the start-up check. */
export const FEATURE_TABLES: Record<string, string[]> = {
  core: ['tv_threads', 'tv_messages', 'tv_runs', 'tv_run_steps', 'tv_run_events', 'tv_usage', 'tv_usage_daily', 'tv_budgets', 'tv_tenant_settings', 'tv_card_events', 'tv_misses', 'tv_audit', 'tv_memories', 'tv_reports', 'tv_screen_controls', 'tv_migrations'],
  proposals: ['tv_proposals'],
  files: ['tv_files'],
}
