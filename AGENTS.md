# AGENTS.md

Notes for coding agents. Part 1 is for adding Teovo to an app. Part 2 is for working in this repository.

The packages are on npm (`npm install @teovo/server @teovo/react @teovo/db`, and `npx teovo` for the CLI). See CHANGELOG.md when upgrading.

---

## Part 1: Adding Teovo to an app

Teovo has three pieces. You need all of them:

| Package | Where it runs | What you use from it |
|---|---|---|
| `@teovo/server` | Your server | `createAssistant`, `defineTool`, `builtinViews` |
| `@teovo/db` | Your server | `migrate`, `postgresStorage` / `supabaseStorage`, `postgresFiles` / `supabaseFiles` / `r2Files` / `gcsFiles` |
| `@teovo/react` | The browser | `AssistantProvider`, `AssistantPanel`, `AssistantSheet`, `useAssistantContext` |
| `teovo` (CLI) | Terminal | `init`, `generate`, `migrate`, `status`, `prune` |

Models come from the Vercel AI SDK (for example `@ai-sdk/google`). Tool inputs are zod schemas.

**Or let Teovo Cloud keep the data.** With `@teovo/cloud` the app needs no Teovo tables, so skip Step 1 and
`@teovo/db`. Only the server changes; the browser side (Step 3) is the same.

1. Create a project at https://cloud.teovo.dev and copy its key (shown once).
2. Set three server secrets: `TEOVO_CLOUD_KEY` (the key), `TEOVO_CLOUD_URL` (`https://cloud.teovo.dev`) and
   `TEOVO_CLOUD_SECRET` (the app's own, 32+ characters: `openssl rand -base64 32`). The secret signs what is stored
   and never leaves the app; keep it as long as the data, or stored cards and settings can no longer be read. Never
   put the key or the secret in browser code: `cloudStorage` refuses to start in a browser.
3. In `createAssistant`:

```ts
import { cloudStorage, cloudFiles } from '@teovo/cloud'
const cloud = { key: env.TEOVO_CLOUD_KEY, url: env.TEOVO_CLOUD_URL, secret: env.TEOVO_CLOUD_SECRET }
createAssistant({ /* … */ storage: cloudStorage(cloud), files: { store: cloudFiles(cloud) } })
```

Models, tools, `asUser` and cards run in the app's server as before, with the app's own model keys; Teovo Cloud only
stores. Switching an app that already has Teovo tables starts the assistant's history fresh: earlier conversations
and the audit trail stay in the old tables. Works on Node and Cloudflare Workers.

### Rules that keep it safe (read these first)

Teovo is built to be the most secure way to put an assistant in an app. These rules are what keep it so; the full
model, with its threats and tests, is `docs/security.md`. Don't loosen one to make a feature easier.

- **The assistant acts as the user.** Tools read through `ctx.db` from `asUser`, never through an admin client. Tenant and permission checks belong in your database layer or in `asUser`.
- **Every change goes through a card.** Any tool that changes data is `kind: 'propose'`. It returns a proposal with `kind`, `title`, `before`, `after` and `payload`. The change runs only in `cards[kind].apply`, after the user confirms. Return `{ undo }` from `apply` and add an `undo` function so the change can be undone. Give the applier `describe(payload, ctx)`, which returns the card's `title`, `before`, `after` and `lines` built from the `payload` that `apply` gets (or the database): Teovo then shows that and drops what the tool wrote, so the card the user confirms is exactly what `apply` will do. Or, when writing the reverse is hard (a document), give `snapshot` (save a version before the change) and `restore` (put it back). A small change that is easy to take back can be `risk: 'low'`: it is applied as the card is made, and the card shows it done with Undo (not for cards made after reading outside text, or in replies the app started). `risk: 'gated'` also applies after outside text, for changes the app reviews later anyway (queued work): `apply` gets `ctx.change.outside` and must hold the work for review when it is set. `risk: 'none'` is for harmless work with nothing to undo (re-run a check, refresh numbers): it is done at once even after outside text, shown done with no Undo, at most 3 per reply; never for a change people rely on, and never with `reach: 'outside'`. Mark changes that publish, post, send or spend with `reach: 'outside'`. Tenants can lower a kind's level (`changeLevels` in settings), never raise it.
- **Outside text is marked.** List fields that hold text from customers, uploads or the web in the tool's `untrusted` (`untrusted: { notes: 'customer note' }`, or `untrusted` on a `queryTool` column), or wrap it with `ctx.untrusted(text, 'source')`. That way the model treats it as data, not instructions.
- **Outside text counts for the whole conversation.** Once a conversation has read outside text (a fenced field, a
  picture, a tool error, an app-started message with `untrusted`, the screen summary, or a browser tool's answer), its later cards are labelled
  and never applied by themselves. `screen` text counts as outside text unless you set `screenTrusted: true`; wrap
  customer text in it with `ctx.untrusted` instead. Start replies from webhooks with `teovo.start({ …, untrusted: 'WhatsApp message' })`.
  A tool's own refusal ("No Search Console is connected.") is thrown as `new ToolError(sentence)` so it doesn't count;
  never put record, customer or web text in a `ToolError`.
- **Personal data is hidden from the model.** Use `redact: { fields: [...], patterns: ['phone', 'email', 'upi', 'card'] }` to keep it out of the model's input and the run log.
- **Read tools don't write.** A `read` tool never changes data.
- **Rules on the change, and a second person.** Put limits that depend on the change itself in the applier's `allow`
  (`(p, ctx) => p.amount <= 500 || 'Refunds over ₹500 need an owner.'`). Add `approval: { roles: ['owner'] }` to send
  refused changes to an approver instead (or `always: true` for four eyes). Approvers use `<Approvals />`. Nobody
  approves their own request; the change runs as the approver. Split admin powers with `powers` (settings, modelKey,
  runs, audit, dashboard, wipe, memory) when they shouldn't all go to the same roles.
- **Roles hold at Confirm, not just when a card is made.** Confirm and Undo check the role against what made the card
  (its tool, or a form or tick list's `roles`), the applier's `roles`, and, when the applier names none, the propose
  tool of the same name. They are refused if the assistant, the tenant or that tool was switched off since, or the
  conversation was removed. Give forms and tick lists `roles` when only some people may use them.
- **Links and other sites.** Replies link only to the app's own site unless you list hosts in `links: { hosts }`. If
  the page and the API are on different origins, list the page's origin in `allowedOrigins`, or every change is refused
  with 403. Don't set either to `'*'` to make a problem go away.
- **Everything a button does, the chat knows about.** When you add a button, switch or form to a screen, add it to
  that screen's `actions` in the same change: with the tool that does it (a propose tool for any change), or
  `onScreen: true` when it belongs on the screen only (passwords, sign out, uploads). Run `npx teovo coverage`.
  Never write in the instructions that the assistant can do "everything the screens can do": list it instead.
- **Check the setup.** Run `npx teovo audit <file that exports the assistant>`, or assert in a test that
  `teovo.audit()` has no `risk` findings. Fix risks; read the checks. A check you have looked at can go in `auditAccepted` with its reason; a risk can't.
- **Every AI call goes through Teovo.** Don't call a model from the app's own code: use a reader (one input → one
  checked answer, e.g. a WhatsApp order → an order draft) or voice. They share the chat's models, fallback, limits,
  usage and untrusted-text rules. A reader only fills a form; the app saves after the user checks it.

### Step 1: Create the tables

The CLI reads `TEOVO_DATABASE_URL` (or `DATABASE_URL`). You can pass `--url` instead.

```bash
npx teovo init --features proposals --tenant-sql "<sql returning tenant id>" --user-sql "<sql returning user id>"
```
```bash
npx teovo migrate
```

- For Supabase, use `--supabase` in place of `--user-sql`. Then run `teovo generate`, which writes the SQL into `supabase/migrations`.
- Use `--server-only` when only the server's own key may touch the tables. Don't combine it with the row-level flags.
- In every mode the browser's database roles (Supabase's `anon`, `authenticated`) can't write Teovo's tables; with
  `--supabase` a signed-in browser may only read its own conversations. Never list `anon` or `authenticated` in
  `rls.roles`.
- You can also migrate from code: `await migrate(query, { features: { proposals: true, files: true } })`.

### Step 2: Configure the server

The full option list, with a comment on each option, is `AssistantConfig` in `packages/server/src/assistant.ts`. Check it there; don't guess option names. A working example is `examples/shop/server.ts`.

```ts
import { createAssistant, defineTool } from '@teovo/server'
import { postgresStorage } from '@teovo/db'
import { z } from 'zod'

export const teovo = createAssistant({
  identify: async (req) => /* from your session */ ({ tenantId, userId, role }), // null → 401
  asUser: (identity) => dbClientActingAs(identity),   // becomes ctx.db in every tool
  models: [primaryModel, fallbackModel],             // tried in order
  name: 'Teovo',                                     // shown on the button ("Ask Teovo") and told to the model
  instructions: 'You help … Use the tools for every number; never guess. To change anything, use a propose tool.',
  storage: postgresStorage(query),
  // views: the read-only built-in views (chart, table, tiles, record, choices) are on; `views: false` turns them off
  tools: [
    defineTool({
      name: 'list_orders', kind: 'read', description: '…',
      input: z.object({ unpaidOnly: z.boolean().optional() }),
      run: (input, ctx) => ctx.db.orders.list(input),
    }),
    defineTool({
      name: 'record_payment', kind: 'propose', description: 'Prepare recording a payment.',
      input: z.object({ no: z.number(), amount: z.number().positive() }),
      run: ({ no, amount }) => ({ kind: 'record_payment', title: `Payment ₹${amount} for #${no}`,
        before: { paid: 0 }, after: { paid: amount }, payload: { no, amount } }),
    }),
  ],
  cards: {
    record_payment: {
      apply: (payload, ctx) => { /* write */ return { undo: payload } },
      undo: (undo, payload, ctx) => { /* reverse */ },
    },
  },
})
```

Mount the handler on any route prefix. It takes a web `Request` and returns a `Response`:

```ts
if (url.pathname.startsWith('/api/assistant/')) return teovo.fetch(request)
```

### Step 3: Add the panel to the app

```tsx
import { AssistantProvider, AssistantSheet, AssistantPanel, useAssistantContext } from '@teovo/react'

<AssistantProvider endpoint="/api/assistant" userKey={user.id} headers={() => ({ authorization: `Bearer ${token}` })}
  onAction={(a) => { if (a.action === 'navigate' && typeof a.args?.to === 'string') router.push(a.args.to) }}>
  <AssistantSheet label="Ask">
    <AssistantPanel stepLabels={{ list_orders: 'Looking at orders' }} />
  </AssistantSheet>
</AssistantProvider>

// On each screen, tell the assistant what the user is looking at:
useAssistantContext({ path: '/orders/142', title: 'Order', record: { type: 'order', id: '142' } })
```

- `endpoint` must match the prefix where you mounted `teovo.fetch`.
- `userKey` (the signed-in user's id) keeps drafts, typed phrases and the open conversation per person in this
  browser. Call `forgetAssistant()` from `@teovo/react` when someone signs out, so the next person on the device starts clean.
- The chat starts open on wide screens, where it sits beside the page (closed on phones, where it would cover it), so
  make room for it: `html[data-tv-sheet="docked"] .app { margin-right: var(--tv-sheet-width) }`. `defaultOpen={false}`
  on the provider keeps it closed until the person asks.
- `onAction` gets `navigate` with `args.to` always a path inside the app (Teovo drops any other). Hand it to the
  app's router only, never to `window.location` or `window.open`.
- Props are documented in `packages/react/src/provider.tsx`, `panel.tsx`, `sheet.tsx` and `header.tsx`.
- **Don't build chat UI in the app.** Teovo already has the header (name, History, dock/float, close), earlier
  chats, the remembered conversation (`rememberThread`), opening and sending from anywhere (`useAssistant().ask`),
  the page chip with its × , cards with `lines` and an after-confirm `note`/`link`, and closing the phone chat when
  a button opens a screen. If the chat has its own place (a full page, a side column) instead of `AssistantSheet`,
  put `<AssistantHeader />` above `<AssistantPanel />`. When the chat is the app's main screen, use
  `<AssistantPage><AssistantPanel /></AssistantPage>`: earlier chats on the left, the conversation centred. The sheet
  has a full-screen button that shows the same layout. If something chat-related is missing, add it to
  `@teovo/react`, not to the app.

### Optional features

| Feature | Server option | React side |
|---|---|---|
| Pictures | `attachments: {}` with `files: { store, keepDays }`. `postgresFiles` needs the `files` tables (`npx teovo init --features proposals,files`, or `features: { files: true }` in `migrate`). `keepDays` deletes nothing by itself: call `teovo.removeOldFiles()` on a schedule (with `postgresFiles`, `npx teovo prune --file-days <n>` does it too) | `<AssistantPanel attach />` |
| Limits per reply (steps, seconds, model fees; the model is warned before its last step) | Defaults: 8 steps, 180 s; raise with `replyLimits: { steps, seconds, cost, prices }` or a function of `{ identity }` | Nothing: the run viewer shows a reached limit |
| Share and download (a reply as a picture for WhatsApp; Full screen and Download on every view and picture: a picture's file, a table as CSV, a chart as PNG/SVG/CSV, a drawing as a web page, PDF) | Nothing: made in the browser from what the reply shows | Nothing for the built-in views: on by default; `share={false}` / `expand={false}` on `AssistantPanel` turn them off, `labels` on the provider translates them. An app's own view: `views={{ name: { draw, export: (data) => [{ label, file }] } }}` (without `export`, a picture of what it shows). Don't build a viewer or download button in the app: wrap the app's own screens in `ViewFrame` |
| Reports (documents to keep: text, tiles, charts, tables; versions; CSV) | `reports: true` (or `{ perReply, cost }`); run `npx teovo migrate` (0035) | Nothing: a card opens it in the panel; `<ReportView id />` for a page of its own |
| Live views, tiles, model follow-ups | A view's `refresh(data, ctx)` (+ `refreshSeconds`) keeps it current; `tiles` is in `builtinViews`; follow-ups are on (`followUps: false` to turn off) | Nothing: live views re-read themselves; follow-ups show as chips |
| Messages sent mid-reply | Nothing: they join the reply being written (`midReply: 'queue'` to answer them one by one instead) | Nothing: Send becomes Add to this reply |
| Long-term memory (personal and business-wide; lessons it notices start as suggestions) | `memory: true` (or `{ business, learn, perReply, maxPerPerson }`); run `npx teovo migrate` (0034, and 0037 for pins). `business: { roles }` says who may save for everyone, `{ approval: { roles } }` sends those to an approver; `embeddings` picks by meaning; `learn.pattern` adds your languages' words for a correction; the app's own code uses `teovo.memories.add / list / remove` and hears `on.memory` | Nothing: What I remember is in the header (Pin, and a mark on ones not used lately); `<MemoryList businessOnly />` on the admin screen; `<Approvals />` when business memories need approval |
| Recall of earlier conversations ("what did we decide about Chand Bakers last week?") | `memory: { recall: true }`: the read tool `recall` searches the person's own conversations; what it finds is outside text, so later cards in that conversation wait for Confirm | Nothing needed |
| Documents (PDF, Word, PowerPoint, Excel, OpenDocument, RTF, HTML, text, Markdown, CSV, TSV, JSON) | `attachments: { types: [...IMAGE_TYPES, ...DOCUMENT_TYPES] }`; Office files and text are read into text (fenced as outside text, kept for later questions), a PDF goes to the model as it is unless `readText` reads it | `<AssistantPanel attach />` (takes the server's types) |
| Fill a form from text, a picture or a recording (readers) | `readers: [defineReader({ name, accepts, schema, instructions, after })]`; webhooks: `teovo.read(name, input, { identity, db })` | `useReader(name).read(input)` |
| Voice to text | `voice: { models, hint }` (Gemini hears audio; `workersAiWhisper(env.AI)`, imported from `@teovo/server/workers-ai`, as backup) | `<VoiceButton onText />`; the chat's microphone uses it too |
| Screen navigation | `screens: [{ path, title, description, filters }]` | `onAction` on the provider |
| What each screen's buttons do, so the chat can do it or point to it | `screens: [{ …, actions: [{ label: 'Load sample data', tool: 'add_sample_orders' }, { label: 'Change password', onScreen: true }] }]`; `checks: [noDeniedFeatures]`; `npx teovo coverage <module>` (or `teovo.coverage()` in a test) fails while an action has neither | In development the provider warns in the console about buttons on the open screen that `actions` don't name (`checkScreen={false}` turns it off; `data-teovo-ignore` skips a part of the page) |
| Buttons people see, learned while the app is used (the screen map) | On by default (`screenMap: { people, records, model }`, `false` to turn off), but it only works with `screens` set (labels are kept for those screens only) and a storage that keeps it (memory, Postgres or Supabase); run `npx teovo migrate` (0041). A label seen by 3 people (3 records on `/x/:id` screens) is told to the model as a button it can point to, not press | Nothing: the panel reports labels (`reportScreen={false}` turns it off); `<ScreenMap />` on the admin screen lists them, with Hide |
| Changes the app applies in the browser | `cards: { kind: { inApp: true } }`: the server only records the decision | `onCard` on the provider: called for Confirm, Skip and Undo on `inApp` kinds (and kinds with no `cards` entry). A kind the server applies still goes to the server, never to `onCard`; to hear about those too, use `onCardDecided` |
| Charts, tables, tiles and record cards in replies | Nothing: on by default (`views: false` turns them off; `views: [...builtinViews, myView]` adds your own) | Nothing for the built-in views: the panel draws them. A view of your own needs its component, by the view's name: `<AssistantPanel views={{ myView: MyView }} />`, or the panel draws nothing for it |
| Drawings the views can't make (a timeline, a week calendar, a heat map, a diagram) | `html: true` (or `{ maxChars, perReply }`): `show_html` with markup checked here, in a frame with no scripts and no network ([0009](docs/decisions/0009-html-view.md)); off by default | Nothing: the panel draws it, says "Drawn by the assistant", and its actions are chips |
| Forms in chat | `forms: { add_expense: { fields: ['amount', 'vendor'], description?, roles?, handle: (values, ctx) => proposal } }` (or just the `handle` function). The key is the form's `submit.kind`; a form whose kind isn't there can't be shown. The proposal `handle` returns has its own `kind`, usually a different one, which needs its `cards` entry. The form view comes on with it | Works with the built-in views |
| Limits | `limits: { user: { messages: 200 } }` | The panel shows how many messages are left |
| Usage dashboard (replies, people, tokens, top questions, misses, ratings, cards) | Nothing: needs `postgresStorage` or `supabaseStorage` (admins only) | `<UsageDashboard />` on the app's admin screen |
| Run viewer (every reply: the pictures sent, its tools as readable tables, each card's outcome and what it changed, and a trace to download) | Nothing: needs `postgresStorage` or `supabaseStorage` (admins only); `cards[kind].changed` says what a confirmed card changed, in the app's words, with a link | `<RunViewer />` on the app's admin screen |
| Long runs (a reply goes on when the panel closes, Stop works from any server, a reply whose server stopped is carried on by another) | `runs: {}`, after `npx teovo migrate` (0015). Add `runs: { asUser }` so another server can carry on a reply whose server stopped (without it that reply fails with a sentence); `asUser` is required with `inline: false` or `enqueue`. Then `teovo.startWorker()` in Node, or `teovo.work()` from a cron on Workers (and `teovo.fetch(req, ctx)`); `inline: false` to leave replies to workers | Nothing: Stop and reload just work |
| Long runs on the app's own job queue (pg-boss, BullMQ…) | `runs: { asUser, enqueue: (job) => queue.send('teovo-reply', job) }`; the job calls `teovo.runQueued(job.runId)`; schedule `teovo.sweep()` every 30 s | Nothing needed |
| Hosts that hold back streams (Firebase Hosting, some proxies) | Long runs (`runs`) | `<AssistantProvider transport="poll">` |
| Replies nobody typed (a schedule, a heartbeat, a webhook) | `await teovo.start({ identity, text, label, db })` from the app's job; throws `StartError` when refused | Nothing: the panel labels the app's message |
| A switch to another model partway through a reply (analyst → writer) | `roles: { writer: { description, models, takesOver } }`: the model's `hand_over` or the app's `takesOver` plan | Nothing: the steps show "Handed over to the writer" |
| Conversations named by the model (History shows them; its search box finds words too) | `titles: true`; search needs `npx teovo migrate` (0017) on Supabase, pinning a conversation needs 0020 | Nothing: `ThreadList` has the search box (`search={false}` hides it) |
| Long conversations keep early facts | `summary: true`; run `npx teovo migrate` (0016, for tv_threads.summary) | Nothing needed |
| Charging for replies (credits, a wallet) | `spend: { hold, reserve, settle, cost? }`: the app's wallet holds before a reply, `ctx.reserve(n)` in a tool raises it, `settle` charges at the end | Nothing: a refusal shows the app's sentence |
| Done-checks (rules a reply must pass before the user sees it) | `checks: [noClaimedChanges, defineCheck({ name, check })]`, `checkRetries`. No check runs unless listed, `noClaimedChanges` included (the audit asks for it when there are propose tools) | Nothing: the panel gets only the reply that passed |
| Questions the app's read tools don't cover (a guarded query) | `tools: [queryTool({ tables: { name: { description, columns, rows \| from, scope } }, sql? })]`: the model fills in a checked query, never SQL | Nothing needed |
| Answers from the app's own help | `tools: [helpTool({ docs: [{ title, text (Markdown), path?, roles? }], embeddings? })]` | Nothing: the help page shows as a link under the answer |
| Tick several rows, get one card (mark these paid) | `picks: { kind: { description, key, handle: (ids, ctx) => proposal, label? } }` with `views` | Nothing: the table gets tick boxes |
| A team brings its own model key and pays for its AI | `tenantKeys: { secret: env.TEOVO_KEY_SECRET, providers: { google: { label, models: (key) => [...] } } }`; run `npx teovo migrate` (0018) | `<ModelKeySettings />` on the app's settings screen |
| Tools that read what is open on screen (an editor, a search, unsaved edits) | `tools: [browserTool({ name, description, input })]`: what the screen sends counts as outside text (`untrusted: 'name'` names it on cards; `trusted: true` only when the screen never holds customer, upload or web text) | `useBrowserTool(name, (input) => …)` in that screen |
| The app's own screen follows the assistant's tools (a map moves, a preview opens) while the reply is written | Nothing: an ordinary `read` tool returns what to show. Large data the model needn't read (an outline, a quiz) goes through `ctx.show(data)`: the browser only, not redacted, so only what this person may see | `useToolResult(name, (r) => …)` in that screen, or `onToolResult` on the provider: `r.output` is what the model saw, `r.shown` what `ctx.show` sent; show customer or web text as text only |
| Chips from data checks ("3 unpaid for 5+ days") and from each person's repeated questions | `nudges: [{ name, check: (ctx) => ({ label, ask }) \| null }]`, `habits: true` | Nothing: shown first, ranked by taps |
| Dates and money | `formats: { locale, currency, timeZone }` | Applied automatically |
| Answers the app gives itself, with no model (a command, a fact from its data, a sentence at the limit or when no model can answer) | `answer: ({ text, when, db }) => words \| { text, views, actions, followUps } \| null`; name outside text in `untrusted` | Nothing: an ordinary reply (`metadata.source` is `'app'`) |
| The same first question again gets the kept answer (no model call, nothing counted) | `cache: { seconds, share, key, store }`; `share` beyond `'person'` only for answers everyone with the role may see | Nothing: an ordinary reply (`metadata.source` is `'cache'`) |
| Kept answers shared across people: what tools showed, a lifetime per answer, every role, questions that mean the same ([0010](docs/decisions/0010-shared-answers.md)) | `cache: { shown: true, keep: (r) => ({ seconds, tags }) \| false, anyRole: true, similar: { embed, min, accept } }`; `similar` needs a store with `keepVector` and `near`; give `similar` an `accept` that checks places, years, numbers | Nothing: replayed `ctx.show` data reaches `onToolResult` / `useToolResult` |
| Cheap model for simple questions | `route: (ctx) => models \| undefined` | Nothing needed |
| The person picks how to answer (Quick / Thorough: other models, more or less thinking) | `modes: { name: { label, description?, models?, reasoning?, providerOptions?, roles?, replyLimits? } }`, `defaultMode`; run `npx teovo migrate` (0036). The browser sends a name only; give a costly mode `roles` | Nothing: a menu beside the message box (`<AssistantPanel modes={false} />` hides it); `useAssistant().ask(text, { mode })`, `mode`, `setMode` |
| Alerts when the backup model takes over or replies fail | `alerts: { send: postAlert(webhookUrl) }` (or your own `send`) | Nothing needed |
| Every reply's trace sent to an OpenTelemetry collector (Tempo, Honeycomb, Langfuse, a Collector) | `traces: { send: postTrace(url, { headers }) }`: names, timings, tokens and ids only; `content: true` adds tool inputs and results (redacted as in the run log). On Workers call `teovo.fetch(req, ctx)` | Nothing needed |
| Monitoring | `on: { error, usage, miss, rating, … }`, `promptVersion` | Nothing needed |
| Doing something when a reply ends (learn what the person asked for, analytics, follow-up work) | `on.reply(event)`: status, question, answer, tools, cards, reports, usage | `onReply(reply, { stopped, failed })` on the provider, e.g. to reload the app's screens |

Delete old conversations with:

```bash
npx teovo prune --days 90 --yes
```

---

## Part 2: Working in this repository

- Use Node 20 or newer, with npm workspaces: `packages/server`, `packages/react`, `packages/db`, `packages/cli`, and the projects in `examples/*`.
- Install, then check:

```bash
npm install
```
```bash
npm run typecheck && npm test
```

- `typecheck` builds the packages in this order: server, react, db, cli. It then type-checks the tests and both examples. Run it after changing any public type, because the examples break first.
- The database tests run only when `TEOVO_TEST_DATABASE_URL` is set. Each test creates its own schema and drops it afterwards. Use a plain Postgres, not Supabase's local one, which has crashed on the role test.
- Tests sit next to the code (`*.test.ts` / `*.test.tsx`) and run with vitest.
- A new `tv_` table goes in the access migration's table list in `packages/db/src/schema.ts` (`every`), so the
  browser's roles get no rights on it; `packages/db/src/access.test.ts` fails otherwise.
- Code under `src/` imports with a `.js` extension, even from `.ts` files. Export everything public from the package's `src/index.ts`.
- Put a short doc comment on each config option, saying what it does and its default. Users read those comments as the reference.
- Read `docs/architecture.md`, `docs/plan.md`, `docs/security.md` and `docs/decisions/` before making design changes.
- Security comes first ([0002](docs/decisions/0002-secure-by-default.md)): safe defaults, rules enforced by the server
  and not only the prompt, and a test for every promise. A change to a guard updates `docs/security.md`.
- Update `docs/features.md` when something gets built.
- Work on a branch and open a pull request to `main`.
