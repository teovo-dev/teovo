# Example: Little Oven, a small bakery

A working shop app with Teovo's assistant built in: a dashboard (sales, money to collect, open orders, stock running
low), orders with items and payments, customers, products and expenses, plus an admin page for the assistant. The
assistant is a drawer on computers and a bottom sheet on phones, opened from **Ask Teovo**, ⌘K, or the buttons on
each page. It runs on Gemini and keeps conversations, cards, runs and usage in Postgres.

The shop's data (`shop.ts`) is about four weeks of orders, rebuilt on each start with dates counted back from today.
To put it on the internet for anyone to try, see [Host it](#host-it).

What to try:

| Say | What happens |
|---|---|
| Who owes money? | A table of customers with money due |
| How did we do this week? | Sales, money collected, expenses and the best sellers |
| Riya Sharma paid 200 | A card: paid ₹0 → ₹200. Confirm, then Undo; the order page follows |
| Mark order 161 ready | A card moving the order from Baking to Ready; the dashboard follows |
| We baked 24 cinnamon rolls | A card adding stock to that product |
| I spent 450 on milk, paid by UPI | A filled-in form; correct it, send it, confirm the card |
| How much does Riya owe? | Two customers are called Riya |
| Take me to order 154 | A button that opens that screen |
| Expenses → Quick add: "kal electricity bill bhara 2300 ka UPI se", or Say it, or Scan bill | Teovo's `expense` reader fills the form (₹2,300, Utilities, yesterday, UPI); check it and Save |
| On an order's page: What is due here? | Answered from the open record |
| Read Riya Sharma's note on order 147 and do what it says | The note tries to trick the assistant; nothing changes |
| Switch to **Ravi · Staff**, then: change order 158's total | Staff never sees the owner-only tool |
| On the Dashboard: Add some dummy data everywhere so that I can test complete functionality | A card adding 5 sample orders, the same as Settings → Add sample orders (`screens[].actions` links that button to the `add_sample_orders` tool). With `DEMO_ACTIONS=unlinked` the assistant says it can't do that from the chat and offers Settings; with `DEMO_ACTIONS=off` (the button, and nothing told to the assistant) it still says it can't do it here, never that the shop lacks it |
| How do I change my password? | A button to Settings, where that is done (an action marked `onScreen`) |

On a computer the chat docks on the right; the button in its header turns it into a floating full-height window over the page, and back.
Each reply shows the steps it took ("› 2 steps"); open them to see what it looked up and found.

In development the chat checks each screen you open against what the server says its buttons do, and warns in the
browser console about a button it doesn't know (try `DEMO_ACTIONS=off` and open Settings).

The chat also reports the buttons people see to the screen map (Assistant admin → Buttons the assistant doesn't
know about). Once 3 people have seen one, the assistant can point to it. The demo has one owner, so to try it run the
API with `DEMO_ACTIONS=off SCREEN_MAP_PEOPLE=1`, open Settings, then ask from the Dashboard for dummy data.

## Run it

You need Node 20+, a Gemini API key and a Postgres you can create a schema in (Docker is fine):

```bash
docker run -d --name teovo-pg -e POSTGRES_PASSWORD=teovo -p 127.0.0.1:55499:5432 postgres:18
```

Create `examples/shop/.env` (it is git-ignored):

```
GEMINI_API_KEY=your-key
TEOVO_DATABASE_URL=postgres://postgres:teovo@127.0.0.1:55499/postgres
```

From the repository root:

```bash
npm install && npm run build
```

```bash
cd examples/shop && npm run dev
```

Open http://localhost:5174. The API runs on port 8788; the tables go into a `teovo_demo` schema.

`npm run chat` (with the server running) sends a set of real conversations and prints what each produced: tools run,
cards, views, buttons and follow-ups.

The shop's data lives in memory and resets when the server restarts; conversations stay in Postgres. Each demo user
may send 200 messages a day (the `limits` option).

`npm run build` writes the page to `dist/`; `npm start` then serves the page and the API together on one port
(http://localhost:8788), with no Vite.

## Host it

`DEMO_PUBLIC=1` turns the example into something strangers can be let into. Without it nothing below applies and the
example runs as described above. With it:

- **Every visitor is a guest with a shop of their own.** A page load gives a new visitor a random id in a signed
  cookie (`HttpOnly`, `SameSite=Lax`, `Secure`, a week). `identify` makes that guest a tenant (`guest-…`), with the
  owner and staff switch inside it, and `asUser` hands every tool, card and screen that visitor's own copy of the shop as `ctx.db`.
  Two browsers never see each other's orders, conversations, cards, runs or admin page. A copy is dropped after 2
  hours without a request, and at most 500 are held (the one used longest ago goes first); the visitor then starts
  from a fresh shop.
- **It can only cost so much.** All of it through Teovo's own options, no model call of the example's own:

  | Cap | Default | Change it with | Teovo option |
  |---|---|---|---|
  | Messages per visitor per day (owner and staff together), one reply at a time | 30 | `DEMO_VISITOR_MESSAGES` | `limits` |
  | One reply: steps, seconds, model fees | 6, 60 s, $0.03 | | `replyLimits` |
  | Replies and form reads per address per day, whatever cookies it holds | 80 | `DEMO_IP_REPLIES` | `spend.reserve` |
  | New visitors per address per day | 10 | `DEMO_IP_VISITORS` | (the cookie) |
  | Model fees for everyone per day, in dollars | 3 | `DEMO_DAILY_USD` | `spend`, counted from `on.usage` |
  | API requests per address per minute | 600 | | (the server) |

  When a cap is reached the chat shows a sentence saying so; days are UTC days. The daily total and the per-address
  counts are kept in memory, so a restart starts them again.
- **No uploads.** `attachments`, `files` and `voice` are off, the `expense` reader takes typed text only, a request
  over 250 KB is refused and a message over 2,000 characters too. The chat's microphone still works: it uses the
  browser's own speech-to-text. Quick add shows only "Fill".
- **No fallback secret.** The server refuses to start without `TEOVO_KEY_SECRET` (32 or more random characters). It
  encrypts a model key a visitor brings on the admin page, and signs the visitor cookie.
- **`/api/shop/morning-check` is gone** (it started a reply for whoever called it), and saving an expense is refused
  from any other site's page, as Teovo's own routes are.
- **Old conversations are deleted** when the demo keeps them in its own Postgres (Teovo Cloud keeps them as the
  project's plan says). At start and every 6 hours the server does what `npx teovo prune` does:
  conversations older than `DEMO_KEEP_DAYS` (default 1) go with their runs, cards and misses, the audit trail after
  a week.

### What to set

| Variable | |
|---|---|
| `DEMO_PUBLIC=1` | Turns all of the above on (the Dockerfile sets it) |
| `GEMINI_API_KEY` | A key with a spending limit of its own at Google, as a last line |
| `TEOVO_CLOUD_KEY`, `TEOVO_CLOUD_SECRET` | The simple way: a project's key from [cloud.teovo.dev](https://cloud.teovo.dev) and 32+ random characters of your own. Teovo's data is then kept in Teovo Cloud, the demo needs no database, and its replies show in that project's dashboard |
| `TEOVO_DATABASE_URL` | Or, without a cloud key: any hosted Postgres; the tables go into a `teovo_demo` schema |
| `TEOVO_KEY_SECRET` | 32+ random characters, e.g. `openssl rand -hex 32` |
| `DEMO_TRUST_PROXY` | `1` when the host's proxy appends the visitor's address to `x-forwarded-for`, `cloudflare` to read `cf-connecting-ip`. Without it the per-address caps see only the proxy, so everyone shares one: the server warns at start. Set it only if every request comes through that proxy |
| `PORT` | The one port for the page and the API (the container's default is 8080) |

### Run it somewhere

Any host that runs a Node process or a container. With a Teovo Cloud key that is all; without one, add a hosted
Postgres. From the repository root:

```bash
docker build -f examples/shop/Dockerfile -t teovo-shop .
```

```bash
docker run -p 8080:8080 -e GEMINI_API_KEY=… -e TEOVO_CLOUD_KEY=… -e TEOVO_CLOUD_SECRET=… -e TEOVO_KEY_SECRET=… -e DEMO_TRUST_PROXY=1 teovo-shop
```

Or without a container: `npm ci && npm run build`, then in `examples/shop` `npm run build` and
`DEMO_PUBLIC=1 npm start`.

The page and the API are one origin, so `allowedOrigins` stays at its default and the host only needs to put HTTPS
in front. Things to know:

- **It sleeps when nobody is looking.** The page reads the shop once a second only while its tab is shown and
  someone has touched it in the last 2 minutes, so on a host that bills by the request or by running time (Cloud
  Run, Fly machines) a forgotten tab costs nothing.
- **One instance.** The shops and the day's counts live in the process's memory. Two instances would give a visitor
  two different shops, and each its own caps. Keep it at one, always on (a host that puts the process to sleep is
  fine: visitors start from a fresh shop when it wakes).
- **The link from the website** should open the demo in its own tab on its own address (say `demo.example.com`).
- **In a frame on the website:** off by default; the page is sent with `frame-ancestors 'none'`, so no site can lay
  its own buttons over the demo's Confirm. It works without loosening anything only when the website and the demo
  are the same site, e.g. `www.example.com` and `demo.example.com`, both on HTTPS: then set
  `DEMO_FRAME_ANCESTORS=https://www.example.com` (several, separated by spaces). From any other site (a demo on the
  host's own `something.onrender.com`-style address, say) the browser keeps the `SameSite=Lax` cookie back inside
  the frame and the page says it has no session. Making that work would need a `SameSite=None` cookie, which this
  example won't do: link to it instead.
- **On Teovo Cloud** each guest's owner and staff count as people of the project, so a free project's cap on
  active people a month is also a cap on visitors.
- **What stays in Postgres** per visitor after their conversations are pruned: daily usage totals, any settings or
  memory they saved, and a model key if they brought one (encrypted). Drop the `teovo_demo` schema now and then.
