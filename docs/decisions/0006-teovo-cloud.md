# 0006. Teovo Cloud: a hosted service in two modes, priced by active user

Status: accepted, 30 Nov 2026. Nothing is built yet; the prices are a first proposal and not yet checked against costs.

## Question

Teovo is three packages an app installs and runs itself: its own Postgres tables, its own model keys, its own
dashboard screens. Should there be a hosted service, what may it hold, and how is it priced?

## Decision

1. **The packages stay MIT and complete.** Nothing is held back for the hosted service. Teovo Cloud sells running
   it, not a licence.
2. **Two modes, data first.**
   - **Cloud data** (first). The app still runs `@teovo/server` in its own server: `identify`, `asUser`, the tools and
     `apply` stay there. Teovo Cloud takes the place of the `tv_` tables (`cloudStorage`), the file store
     (`cloudFiles`), the model keys and fallback (a gateway), the dashboard screens (run viewer, usage, approvals,
     audit, settings) and the housekeeping (`prune`, `sweep`). No tables, no migrations.
   - **Hosted assistant** (second). Teovo Cloud runs the tool loop too. Each of the app's tools is an HTTPS endpoint
     in the app, called with the signed-in user's token, so it still acts as the user.
3. **Teovo Cloud never holds a way into the app's data.** No database credential and no admin key, in either mode.
   In hosted mode it holds a user's token only while that user's reply runs.
4. **The app decides that a card was confirmed, in both modes.** In hosted mode Confirm and Undo go from the browser
   to the app, which checks the user, the role and the card itself before `apply`. A fault in Teovo Cloud must not be
   able to change a customer's records by saying "the user confirmed".
5. **The safety rules don't loosen when hosted.** Outside text, roles at Confirm, change levels and limits are
   enforced the same way. In hosted mode `redact` runs in the app's tool endpoint (the client library does it), so
   hidden fields never reach Teovo Cloud.
6. **Priced by active user.** An active user is a person (tenant and user id) who sends at least one message in a
   calendar month. Replies the app started (`teovo.start`) don't make someone active. A fair-use cap of 200 replies
   per active user per month, counted across the project, stops one plan carrying a much heavier load.
7. **Model fees are separate.** The app brings its own key at no markup, or buys credits for managed models at the
   provider's price plus about 15%.

### Plans (first proposal)

| Plan | Price | Active users included | Extra users | Run log kept | Also |
| --- | --- | --- | --- | --- | --- |
| Open source | Free, MIT | Unlimited | | The app's own | Self-hosted, every feature |
| Cloud Free | $0 | 100 | Stops at the cap | 7 days | 1 project, own model key only |
| Pro | $49 a month | 500 | $0.10 each | 30 days | Managed models, alerts, 3 projects |
| Scale | $299 a month | 5,000 | $0.06 each | 90 days | Sign-in with SSO for the dashboard, audit export, a choice of region, an uptime promise |
| Enterprise | Custom | Custom | Custom | Custom | A database of its own, a data agreement, the pen-test report |

Hosted assistant mode is priced when it is built: it adds Teovo's own compute per reply, which the plans above
don't cover.

## Why

- **Setup is the hardest part of adopting Teovo.** Tables, row-level rules, model keys, fallback and admin screens
  come before the first reply. Cloud data removes all of it and leaves the part only the app can write: its tools.
- **Data first, because the code is ready for it.** `Storage` is already an interface, and `supabaseStorage` already
  works over an HTTP API. A third adapter is a small step. The hosted loop needs a new tool protocol and a new threat
  model.
- **Both, because they suit different buyers.** A team with a server and a security review wants the loop on its own
  side. A small team wants a panel and a few endpoints.
- **Active users, because a buyer can predict them.** Replies and tokens swing from month to month; the number of
  people using the assistant doesn't. assistant-ui's cloud, the nearest neighbour, charges the same way ($50 a month
  for 500, then $0.10 each, read 30 Nov 2026).
- **The tools can't move.** They read and write the app's own database as the user. Either the loop sits next to them
  (cloud data) or it calls them over the network with the user's token (hosted assistant). Giving Teovo Cloud database
  access instead would break "the assistant acts as the user".

## What it costs

- **Customer conversations sit with Teovo.** That brings isolation per project with its own tests, encryption,
  deletion on request, a data agreement, and later an outside audit. Decision 0002 covers the service too: every
  promise it makes needs a test, and its threats go in [security.md](../security.md) before any code.
- **Storage over the network is chatty.** A running reply writes a heartbeat every 2 s and stream batches every
  300 ms. `cloudStorage` needs a batched or streaming write path, or long runs will be slow.
- **A service to run.** Uptime, on-call, billing and support, beside the packages.
- **Anyone may host the MIT code.** Accepted: the dashboard, the gateway and the operations are what is paid for.
- **Hosted mode moves trust.** User tokens pass through Teovo Cloud and each tool call is a network trip. Points 3
  to 5 bound it, and it is built only after cloud data has run in a real app.

## Not decided

- The prices, until the cost of one active user is measured in the private beta.
- Where the service runs, and which regions come first.
- Payments: Stripe, and whether to add Razorpay for rupees.
- Whether hosted mode's tool endpoints follow an existing protocol (MCP) or Teovo's own.
