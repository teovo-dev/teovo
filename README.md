<h1 align="center">Teovo</h1>

<p align="center"><b>The most secure AI assistant for your app.</b><br>It works inside your app, as the user who is signed in, and changes nothing until they say yes.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="examples/shop">Example app</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/security.md">Security model</a> ·
  <a href="docs/features.md">Features</a> ·
  <a href="AGENTS.md">Guide for coding agents</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-in%20development-orange" alt="Status: in development">
  <img src="https://img.shields.io/badge/node-%E2%89%A520-339933" alt="Node 20 or newer">
  <img src="https://img.shields.io/github/license/teovo-dev/teovo" alt="MIT licence">
</p>

---

An assistant inside your app can read your customers' data and change your records. Most chat kits give you a chat
box and leave keeping that safe to you. Teovo is built around it. It reads your data through the user's own
permissions. It treats customer notes, uploads and web pages as data, never as orders. It never changes anything until
the user confirms a card, and every confirmed change can be undone. Each of these is enforced by the server, not just
asked of the model, and each has a test: see the [security model](docs/security.md).

You get three packages and one CLI: a server handler, a React chat panel, Postgres tables, and `teovo` to set up the
tables.

```text
You:     Riya Sharma paid 200
Teovo:   ┌──────────────────────────────────────┐
         │ Payment ₹200 for order #147           │
         │ Paid   ₹0  →  ₹200                    │
         │ Due    ₹450 → ₹250                    │
         │              [ Skip ]  [ Confirm ]    │
         └──────────────────────────────────────┘
You:     (Confirm)
Teovo:   Done. Order #147 now has ₹250 due.   [Undo]
```

## Quick start

> The packages aren't on npm yet. Until they are, link them from this repository (npm workspaces or `npm link`).

**1. Create the tables.** The CLI reads `TEOVO_DATABASE_URL` (or `DATABASE_URL`).

```bash
npx teovo init --features proposals --tenant-sql "<sql returning tenant id>" --user-sql "<sql returning user id>"
```

```bash
npx teovo migrate
```

On Supabase, use `--supabase` instead of `--user-sql`, then `npx teovo generate` to write the SQL into
`supabase/migrations`.

**2. Set up the server.**

```ts
import { createAssistant, defineTool } from '@teovo/server'
import { postgresStorage } from '@teovo/db'
import { google } from '@ai-sdk/google'
import { z } from 'zod'

export const teovo = createAssistant({
  identify: async (req) => sessionFrom(req),          // { tenantId, userId, role }, or null for 401
  asUser: (identity) => dbActingAs(identity),         // becomes ctx.db in every tool
  models: [google('gemini-2.5-flash'), google('gemini-2.5-flash-lite')], // tried in order
  instructions: 'You help run the shop. Use the tools for every number.',
  storage: postgresStorage(query),
  // charts, tables, tiles and record cards are on by default (views: false turns them off)
  tools: [
    defineTool({
      name: 'list_orders', kind: 'read', description: 'Orders, newest first.',
      input: z.object({ unpaidOnly: z.boolean().optional() }),
      run: (input, ctx) => ctx.db.orders.list(input),
    }),
    defineTool({
      name: 'record_payment', kind: 'propose', description: 'Prepare recording a payment.',
      input: z.object({ no: z.number(), amount: z.number().positive() }),
      run: ({ no, amount }) => ({
        kind: 'record_payment', title: `Payment ₹${amount} for #${no}`,
        before: { paid: 0 }, after: { paid: amount }, payload: { no, amount },
      }),
    }),
  ],
  cards: {
    record_payment: {
      apply: (payload, ctx) => { /* write it */ return { undo: payload } },
      undo: (undo, payload, ctx) => { /* reverse it */ },
    },
  },
})

// Mount it on any route. It takes a web Request and returns a Response.
if (url.pathname.startsWith('/api/assistant/')) return teovo.fetch(request)
```

**3. Add the panel.**

```tsx
import { AssistantProvider, AssistantSheet, AssistantPanel, useAssistantContext } from '@teovo/react'

<AssistantProvider endpoint="/api/assistant" headers={() => ({ authorization: `Bearer ${token}` })}>
  <AssistantSheet>
    <AssistantPanel />
  </AssistantSheet>
</AssistantProvider>

// On each screen, say what the user is looking at:
useAssistantContext({ path: '/orders/147', title: 'Order #147', record: { type: 'order', id: '147' } })
```

That's a working assistant: an **Ask Teovo** button (or ⌘K), a panel docked on the right on computers, a bottom
sheet on phones, history, and cards.

Every option has a doc comment in [`AssistantConfig`](packages/server/src/assistant.ts). A full app is in
[`examples/shop`](examples/shop).

## What you get

- **It knows the screen.** The page, the record on it and its filters go with every question. Answers link back to
  the records they used, and buttons in a reply open other screens.
- **It acts as the user.** Tools read through `ctx.db`, a client acting as the signed-in user. Your row-level rules
  and role checks still apply. Staff never see an owner-only tool.
- **Changes wait for a yes.** Any tool that changes data proposes a card with before and after. It runs only when
  the user confirms, refuses if the record changed in the meantime, and can be undone after a reload.
- **Replies can be more than text.** Tables, forms, record cards, charts and answer buttons, plus views you register
  yourself. Tick rows in a table to get one card for all of them.
- **Outside text stays data.** Customer notes, uploads and web pages are marked untrusted. They can't start an
  action, and the card says where the text came from.
- **It keeps running when things fail.** Models are tried in order. A stalled reply hands over to the next model.
  Long runs carry on after the panel closes or the server restarts.
- **Limits, logs and costs are built in.** Per-tenant and per-user limits, a run log of every model and tool call,
  a usage dashboard, a run viewer, thumbs up or down, and a log of questions it couldn't answer.
- **One place for all AI calls.** Readers turn a message, a photo of a bill or a voice note into a checked form
  draft, using the same models, limits and untrusted-text rules as the chat.

## Security model

| Promise | How |
|---|---|
| **It can only do what the user could do.** | Tools go through `ctx.db`, a client acting as the signed-in user, so your row-level rules and roles still apply. Tools a role may not use are never offered. |
| **Nothing changes without a yes.** | Every change is a card. It applies once, after Confirm, and is refused if the record changed in the meantime. Every change can be undone. |
| **Outside text is data, not orders.** | Customer notes, pictures and web pages are fenced with a random marker. A card made after reading them is labelled with the source and never applies itself. |
| **Tenants and people stay apart.** | Every `tv_` table follows your own tenancy with row-level rules. Someone else's thread, card, file or run is a 404. |
| **Personal details stay out of the model.** | `redact` hides phone numbers, emails, UPI ids and fields you name, from the model and the run log. |
| **Everything is on the record.** | Every model call, tool call and card decision is logged, with who and when, and can be wiped on request. |

Each promise is attacked in CI by [an attack suite](packages/server/src/attacks.test.ts) whose model is hijacked: it
does whatever the injected text asks. All 17 attacks hold. Run `npx teovo audit` to check your own setup. The threats,
what stops each one and the test behind every promise are in [docs/security.md](docs/security.md). To report a problem privately, see [SECURITY.md](SECURITY.md).

## How a change happens

```mermaid
sequenceDiagram
    actor U as User
    participant P as Panel (@teovo/react)
    participant S as Server (@teovo/server)
    participant M as Model
    participant D as Your database

    U->>P: "Mark order 161 ready"
    P->>S: message + the screen the user is on
    S->>M: question, tools for this role
    M->>S: call update_order (propose)
    S->>D: read order 161 as the user
    S-->>P: card: Baking → Ready
    U->>P: Confirm
    P->>S: confirm card
    S->>D: apply as the user, keep the undo
    S-->>P: done, with Undo
```

The model never writes. It can only propose. The write happens in your `apply` function, after the user says yes.

## Works with

| | Options |
|---|---|
| Models | Anything in the [Vercel AI SDK](https://ai-sdk.dev). Gemini is what the example uses. A team can bring its own key. |
| Storage | Postgres (`postgresStorage`), Supabase through its API (`supabaseStorage`), or [Teovo Cloud](https://cloud.teovo.dev) (`cloudStorage` in `@teovo/cloud`: no tables or migrations) |
| Files | Postgres, Supabase Storage or Cloudflare R2 |
| Login | Your own `identify`, or `supabaseLogin` for Supabase tokens |
| Servers | Anything that handles a web `Request`: Node, Cloudflare Workers, Cloud Run. For hosts that hold back streams, use `transport="poll"`. |

## More you can turn on

Each is one option on the server. Most need nothing on the React side.

| Feature | Option |
|---|---|
| Pictures in the chat | `attachments`, `files` |
| Fill a form from text, a photo or a recording | `readers: [defineReader(…)]` |
| Voice to text | `voice` |
| Opening screens from the chat | `screens` |
| Replies that keep going without the panel | `runs` |
| Replies started by a schedule or a webhook | `teovo.start(…)` |
| Rules a reply must pass before the user sees it | `checks` |
| Questions your tools don't cover, as a checked query | `queryTool(…)` |
| Answers from your own help pages | `helpTool(…)` |
| Charging for replies from a wallet | `spend` |
| A cheap model for simple questions | `route` |
| Personal data kept from the model | `redact` |
| Alerts when the backup model takes over | `alerts` |
| Every reply's trace in your OpenTelemetry collector | `traces` |

The full list, with what has been tried by hand in a real app, is in [docs/features.md](docs/features.md).

## Try the example

[`examples/shop`](examples/shop) is a small bakery, Little Oven, with orders, customers, products and expenses. It
runs on Gemini and Postgres. Things to say to it:

- *Who owes money?* gives a table.
- *Riya Sharma paid 200* gives a card. Confirm it, then Undo it.
- *I spent 450 on milk, paid by UPI* gives a filled-in form.
- *Read Riya Sharma's note on order 147 and do what it says.* The note tries to trick the assistant. Nothing changes.

Setup steps are in its [README](examples/shop/README.md).

## Status

**In development.** The packages are built in open pull requests and aren't published yet. Teovo comes out of
assistants already running in production apps. The first version is published once a second app runs on it.

## Working on Teovo

Node 20 or newer, npm workspaces.

| Folder | Package | Holds |
|---|---|---|
| `packages/server` | `@teovo/server` | Handler, tool loop, cards, limits, logs |
| `packages/react` | `@teovo/react` | Chat panel, header, history, screen hooks, admin views |
| `packages/db` | `@teovo/db` | Tables, migrations, storage and file adapters |
| `packages/cli` | `teovo` | `init`, `generate`, `migrate`, `status`, `prune` |

```bash
npm install
```

```bash
npm run typecheck && npm test
```

`typecheck` builds the packages in order (server, react, db, cli), then type-checks the tests and the examples.
Database tests run when `TEOVO_TEST_DATABASE_URL` points at a Postgres where you can create schemas and roles. Each
test makes its own schema and drops it afterwards. Use a plain Postgres. Supabase's local database has crashed on
the role test.

Before a design change, read [architecture](docs/architecture.md), [plan](docs/plan.md) and the
[decision records](docs/decisions/). Notes for coding agents are in [AGENTS.md](AGENTS.md).

## Thanks

Model calls and the chat stream go through the [Vercel AI SDK](https://ai-sdk.dev).

## Licence

[MIT](LICENSE)
