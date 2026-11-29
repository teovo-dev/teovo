# Architecture

Teovo is three npm packages an app installs together, plus a command line. The app keeps its own tools, rules,
sign-in and database; Teovo owns the chat panel, the server handler and its own `tv_` tables.

```mermaid
flowchart LR
  subgraph Browser
    Screen["App screens<br/>useAssistantContext({ path, title, record })"]
    Panel["@teovo/react<br/>AssistantProvider + AssistantPanel"]
    Screen --> Panel
  end

  subgraph Server["App server (Node, Cloudflare Workers, Cloud Run)"]
    Handler["@teovo/server<br/>createAssistant(config).fetch"]
    Loop["Tool loop<br/>(Vercel AI SDK streamText)"]
    AppCode["App callbacks<br/>identify, asUser, tools, cards,<br/>screen, suggestions"]
    Handler --> Loop
    Handler <--> AppCode
    Loop <--> AppCode
  end

  subgraph Models
    M1["Model 1 (e.g. Gemini)"]
    M2["Model 2 (backup)"]
  end

  subgraph Postgres
    TV["@teovo/db: tv_ tables<br/>threads, messages, runs, steps,<br/>usage, budgets, settings, proposals"]
    AppDB["App's own tables"]
  end

  Panel -- "POST /chat (new message only)" --> Handler
  Handler -- "UI message stream:<br/>text, data-step, data-card,<br/>data-action, data-suggestions" --> Panel
  Panel -- "POST /cards/:id/confirm | skip | undo<br/>GET /suggestions, GET/PUT /settings" --> Handler
  Loop --> M1
  Loop -. "fails before any output" .-> M2
  Handler --> TV
  AppCode -- "as the signed-in user<br/>(row-level rules)" --> AppDB
  CLI["npx teovo<br/>init, generate, migrate, status, prune"] --> TV
```

## Packages

| Package | Runs in | Holds |
| --- | --- | --- |
| `@teovo/server` | The app's own server | The handler, tool loop, cards, limits, run log, screens, suggestions, tenant settings |
| `@teovo/react` | The browser | The provider, the panel, cards, chips, and the screen-context hook |
| `@teovo/db` | Postgres | Migrations (tables follow the features that are on), row-level rules, the storage adapters (`postgresStorage` for SQL, `supabaseStorage` for servers that reach Supabase only through its API), `prune` |
| `teovo` | A terminal or CI | `npx teovo init`, `generate`, `migrate`, `status`, `prune` |

## One message, start to finish

1. The panel sends only the new message, the thread id and the screen (path, title, open record). The server keeps the history.
2. The handler asks the app who the user is (`identify`). No identity means 401.
3. It checks the tenant's settings (switched off means 403) and the limits: replies running at once, then messages and tokens for the person and the tenant, by day or month. Over a limit means 429 with a sentence. Nothing is saved before these checks pass.
4. It loads the thread, but only one that belongs to this tenant and this user (otherwise 404), and the last 30 messages. Earlier cards are given to the model with their status now: confirmed, skipped, undone or expired.
5. It builds the system prompt in a fixed order:
   - the app's instructions
   - the tenant's notes and glossary
   - the rule for untrusted text
   - the screen, fenced as untrusted because the browser and the records supplied it
6. The tool loop runs on the first model; if that fails before saying anything, the next one is tried. Tools come in three kinds:
   - **read** looks something up, as the user (`asUser`).
   - **propose** returns a card and changes nothing.
   - **action** offers a button.

   Tools a role may not use, or the tenant switched off, are never offered.
7. Text, tool steps, cards and buttons stream to the panel. Follow-up suggestions are sent last, as a transient part that is not saved.
8. The run, each tool step (inputs and outputs cut past a limit) and the token usage are saved, on the model that actually answered.
9. The user presses Confirm. `POST /cards/:id/confirm` does three things:
   - finds the card in the user's own threads
   - checks the record hasn't changed since the card was prepared (the applier's `current`, fingerprinted when the
     card was made)
   - claims the card with a compare-and-set, so a double tap applies once

   Then it calls the app's own `apply` as the user, and fingerprints the record again. Undo works for 10 minutes for
   the person who confirmed, and is refused if the record changed after Confirm (another change, a second payment),
   so it never writes over it.

## Endpoints

Mounted under one path in the app's server, e.g. `app.all('/api/assistant/*', teovo.fetch)`.

| Call | Purpose |
| --- | --- |
| `POST /chat` | Send a message; the reply streams back. Header `x-teovo-thread` carries the thread id |
| `POST /cards/:id/confirm`, `/skip`, `/undo` | Decide a card |
| `GET /suggestions?path&title&recordType&recordId` | Chips and the input hint for a screen |
| `GET /settings`, `PUT /settings` | A tenant's own settings (owner and admin) |
| `GET /threads`, `GET /threads/:id`, `POST /threads/:id/archive` | List, reopen and remove conversations |
| `POST /threads/:id/views/:viewId/submit` | Send a form the assistant showed; it becomes a card |
| `GET /threads/:id/stream` | Long runs: the reply this conversation is waiting for, from its start (204 when none) |
| `POST /threads/:id/stop`, `POST /runs/:id/stop` | Long runs: stop a reply from any server |
| `POST /chat` with `transport: 'poll'`, then `GET /runs/:id/poll?attempt&after&wait` | Long-poll transport: 202 with the run id, then the reply's batches as they come (`done`, or `reset` when another server picked it up) |

Long runs keep their queue in `tv_runs` (status `queued`, the job, the server holding it and until when, tries, a stop
flag) and each reply's stream in `tv_run_events`, in batches per try. A claim succeeds only on the tries it read, so
exactly one server wins without locks, which also works through Supabase's API. A server renews its lease every 2 s
and hears Stop then; one that misses its lease is taken over, and the new try first sends again everything up to the
last finished tool step. A panel reading a reply that is taken over gets a transient `data-resumed` part and reads it
afresh.

Scheduling and running are separate. Teovo's own workers take the next reply with `FOR UPDATE SKIP LOCKED` (on
Postgres), highest priority first: 10 for a person waiting, 0 for a reply the app started. An app that already has a
job queue (pg-boss, BullMQ, Cloud Tasks, Cloudflare Queues) gives `runs.enqueue`: Teovo hands it each reply, the queue
decides when and where it runs (its priorities, concurrency and autoscaling), and the app's job calls
`teovo.runQueued(runId)`, which claims and runs it with the same lease, resume, Stop and stream. A reply whose server
died is handed back to the queue (`again`) within seconds, by `teovo.sweep()` or by a server streaming it, whatever the
queue's own redelivery time. At scale the limits are the model providers and each running reply's writes (a heartbeat
every 2 s, stream batches every 300 ms), not the queue.

## Stream parts

Teovo uses the Vercel AI SDK's UI message stream (decision [0001](decisions/0001-wire-format.md)), so its React hooks read it as is.

| Part | Carries |
| --- | --- |
| `text` | The reply |
| `data-step` | A tool starting and finishing, updated in place by id |
| `data-card` | A change to confirm, with before and after values (never the undo data) |
| `data-action` | A button: open a screen or run an app action |
| `data-suggestions` | Follow-up chips (transient, not saved) |
| `data-view` | A view the assistant showed (choices, table, record, form, or the app's own), drawn by the panel |

Planned: `data-sources`.

## Tables

All prefixed `tv_`. Core tables are always created; a feature's tables only when the feature is on.

| Table | Holds |
| --- | --- |
| `tv_threads`, `tv_messages` | Conversations, per tenant and user |
| `tv_runs`, `tv_run_steps` | One row per reply, one per tool call |
| `tv_usage`, `tv_usage_daily` | Each usage event, and daily totals per person and per tenant |
| `tv_budgets` | A tenant's own limits, overriding the code's |
| `tv_tenant_settings` | On/off, notes, glossary, tools off |
| `tv_proposals` | Cards and their decisions (feature `proposals`) |
| `tv_card_events`, `tv_misses` | The older record of card decisions, and questions it couldn't answer |
| `tv_audit` | The audit trail, chained by hash per tenant; append-only (a trigger refuses changes) |
| `tv_files` | Pictures, or only their owner rows when the bytes are in an object store (feature `files`) |
| `tv_migrations` | Which migrations ran |

**Only the server writes these tables** ([decision 0003](decisions/0003-database-roles.md)). In every mode the
browser's database roles (Supabase's `anon` and `authenticated`) hold no right on any of them; the last migration,
`0040_access_…`, sets this up and runs again whenever the tables or the rules change.

With `rls` set, every table gets a write policy for the server built from the app's own tenancy, for example
`{ tenant: 'public.current_business_id()::text', user: 'auth.uid()::text' }` on Supabase, for the roles in
`rls.roles` (the role the server connects as; never `anon` or `authenticated`). `rls.readers` may read their own
conversations and messages, and nothing else; `teovo init --supabase` sets `readers: ['authenticated']`.

On plain Postgres, the app can say who is asking per transaction, and point the rules at those settings:

```sql
-- npx teovo init --tenant-sql "current_setting('app.tenant', true)" --user-sql "current_setting('app.user', true)"
begin;
select set_config('app.tenant', $1, true), set_config('app.user', $2, true);  -- true: only for this transaction
-- … Teovo's queries …
commit;
```

With `supabaseStorage`, use `rls: 'server-only'` (`npx teovo init --server-only`) instead: the server's own key reads
and writes the tables and Teovo scopes every call to one tenant and user, while a signed-in browser calling Supabase's
API directly sees nothing and can't touch its usage rows. Switching from `rls` to `server-only` drops Teovo's old
policies.

Retention: `teovo prune` deletes old conversations and usage detail, and on request card events, misses and audit
entries (`--card-event-days`, `--miss-days`, `--audit-days`). A wipe never deletes audit entries; it erases their
summaries. A picture's row stays until its file is gone: pictures in the table go with their conversation, pictures
in an object store are deleted by `teovo.removeOldFiles()` (`files.keepDays`), file first, then the row.

Use `set_config`, not `SET app.user = …`: `user` is a reserved word, so that line fails. The rules apply only to a
database role that is not the tables' owner and not a superuser; connect the app as such a role. Checked by hand on
27 Nov 2026: a user sees only their own conversations, writes for another business are refused, and with nothing set
no rows are visible.

## What the app keeps

- **Tools, prompts and card designs.** These are domain work.
- **Sign-in.** The app tells Teovo who the user is.
- **Applying a confirmed change.** The app's own `apply` code does it, as the user.
- **Billing.** Teovo records usage and offers hooks; the app charges.
