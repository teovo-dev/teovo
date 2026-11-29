# 0003. Only the server writes Teovo's tables; the browser at most reads its own conversations

Status: accepted, 29 Nov 2026.

## Question

In `rls` mode the row-level rules served two kinds of client at once:

1. **The browser's API roles.** On Supabase, anyone with the public key is `anon`, and a signed-in person is
   `authenticated`. Supabase grants both every right on every new table in `public` by default.
2. **The app's server.** Either a role that bypasses row-level security (Supabase's `service_role`, the tables'
   owner), or a restricted role that sets `app.tenant` and `app.user` per transaction (`rls.roles`).

The old policies were `for all to public` with one rule per table ("my tenant" or "my rows"). That rule is right for
the server and wrong for the browser: the full audit showed a signed-in person could rewrite their run's job so a
worker would run as someone else (DB-1), rewrite the tenant's instructions, switch the tenant off, clear `tools_off`,
raise budgets and zero usage (DB-2), rewrite or delete card events, misses and the run log (DB-3), forge cards and
add `system` messages (DB-5), and, in every mode, mark future migrations as done so security migrations would be
skipped (DB-6). What should the model be?

## Decision

1. **The browser never writes a `tv_` table.** In every mode (none, `rls`, `server-only`) a migration revokes every
   right `anon` and `authenticated` hold on every Teovo table, sequence and function, `tv_migrations` included. This
   is done with grants, not policies: a missing privilege is refused before any policy is looked at, and it holds
   even if someone later adds a careless policy.
2. **Writes are for the server.** In `rls` mode each table gets one write policy, `<table>_server`, for the roles
   in `rls.roles` (default: any role), with the app's rule and `current_user` not an API role. `rls.roles` may not
   list `anon` or `authenticated`; `migrations()` refuses that config. `service_role` gets the rights it needs
   explicitly. A run may only point at a conversation of the same person, even for the server.
3. **Reading is opt-in and narrow.** `rls.readers` names roles that may read a person's own conversations straight
   from the database: `tv_threads` (not the summary) and `tv_messages`, through `<table>_read` select policies and
   column grants. Nothing else: not runs (the job), not settings (`model_key`), not cards (`payload`, `undo`), not
   usage, not the audit trail. The default is no readers. `teovo init --supabase` sets `readers: ['authenticated']`,
   which is the most a browser is ever allowed.
4. **`server-only` is the recommended Supabase setup** when nothing in the browser reads Teovo's tables:
   `supabaseStorage` with the service role, row-level security on, no policies.
5. **One access migration, always last, with a hash in its id.** `0040_access_<mode>_<hash>` covers every table
   the current features need. Its id hashes the mode, the tables and the rules, so changing the tenancy SQL, the
   roles, the readers or the features, or switching to `server-only`, applies it again. It drops Teovo's own
   policies (`_own`, `_server`, `_read`) before creating new ones, so switching modes leaves nothing behind; an app's
   own policies on `tv_` tables are left alone. Applied migrations are never edited; installs are fixed by
   `npx teovo migrate`.
6. **The audit trail is append-only in the database.** `tv_audit` refuses update, delete and truncate in a trigger,
   for every role including the owner, except two functions that run as the owner: `tv_erase_audit` (a wipe blanks
   summary and details; the hashes stay) and `tv_prune_audit` (only from `prune --audit-days`). No role but the
   owner holds update or delete on it.
7. **The worker trusts the row, not the job.** `restore()` refuses a claimed run whose job names a person other than
   the run's owner, so even a row written some other way can't make a worker act as someone else.

## Not done: FORCE ROW LEVEL SECURITY (DB-8)

`force row level security` makes policies apply to the tables' owner too. It was considered and left out:

- The browser's roles are never owners, so it adds nothing against the threats above.
- On Supabase both server roles (`postgres`, `service_role`) have `BYPASSRLS`, so it would change nothing there.
- On a plain Postgres where the server or `teovo prune` connects as the owner, it would silently scope prune, the
  long-run worker's cross-tenant queue and `teovo status` to "no tenant", and they would see nothing.

The owner is the trusted maintenance role. Apps that want the server under the rules connect it as a restricted
role (`rls.roles`), as the architecture page says.

## What it costs

- An app that read Teovo's tables from the browser with a for-all policy now gets "permission denied" for anything
  but its own conversations and messages (with `readers`). That was the hole.
- An app whose server signed in as `authenticated` (a user's token) and wrote through it no longer works. That setup
  was never supported (`supabaseStorage` asks for the service role, and the queue works across tenants), and it is
  the setup the audit broke.
- A new `tv_` table must be added to the access migration's table list. `access.test.ts` checks that no API role
  holds any right on any `tv_` table, so forgetting fails CI.
