// The Teovo example shop's server: a small bakery (shop.ts, kept in memory), with Teovo's assistant mounted at /api/assistant.
// Conversations, cards, runs and usage go to Postgres (TEOVO_DATABASE_URL), or to Teovo Cloud when TEOVO_CLOUD_KEY is
// set (then the example needs no database at all); the model is Gemini (GEMINI_API_KEY).
// Once `npm run build` has written dist/, it serves the page too, on the same port.
// DEMO_PUBLIC=1 makes it safe to host for strangers (demo.ts): a shop and a tenant per visitor, low limits, no uploads.
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai'
import { cloudFiles, cloudStorage } from '@teovo/cloud'
import { migrate, postgresFiles, postgresStorage, prune } from '@teovo/db'
import { browserTool, builtinViews, DOCUMENT_TYPES, IMAGE_TYPES, createAssistant, defineCheck, defineView, defineReader, defineTool, helpTool, noClaimedChanges, noDeniedFeatures, postAlert, postTrace, queryTool, ToolError, type Identity, type SpendRules } from '@teovo/server'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { z } from 'zod'
import { guide } from './help.js'
import { addressOf, fromOwnPage, publicDemo, staticFiles } from './demo.js'
import { actionsMode, addSamples, removeSamples, sampleOrdersCard, sampleOrdersTool, shopScreens } from './samples.js'
import { createShop, daysAgo, due, paid, stockState, STATUSES, today, type Method, type Shop, type Status } from './shop.js'

// .env next to this file: GEMINI_API_KEY and TEOVO_DATABASE_URL. Never committed.
for (const line of (() => { try { return readFileSync(new URL('.env', import.meta.url), 'utf8').split('\n') } catch { return [] } })()) {
  const m = /^([A-Z_]+)=(.*)$/.exec(line.trim())
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!
}
const key = process.env.GEMINI_API_KEY
if (!key) throw new Error('Set GEMINI_API_KEY in examples/shop/.env')
// Where Teovo keeps its data. With TEOVO_CLOUD_KEY (a project's key from cloud.teovo.dev) the example is an app on
// Teovo Cloud like any other: no tables, no migrations, and its replies show in that project's dashboard.
// TEOVO_CLOUD_SECRET is the app's own (32+ characters, never sent): it signs what is stored so the store can't change
// a card. Without a key it is the app's own Postgres.
const cloud = process.env.TEOVO_CLOUD_KEY
  ? { key: process.env.TEOVO_CLOUD_KEY, url: process.env.TEOVO_CLOUD_URL ?? 'https://cloud.teovo.dev', secret: process.env.TEOVO_CLOUD_SECRET ?? '' }
  : null
if (cloud && cloud.secret.length < 32) throw new Error('With TEOVO_CLOUD_KEY, set TEOVO_CLOUD_SECRET: 32 or more random characters of your own.')
const dbUrl = process.env.TEOVO_DATABASE_URL
if (!cloud && !dbUrl) throw new Error('Set TEOVO_DATABASE_URL (or TEOVO_CLOUD_KEY and TEOVO_CLOUD_SECRET) in examples/shop/.env')

// ---------- The shop's data, and whose it is ------------------------------------------------------------------------
const num = (name: string) => { const n = Number(process.env[name]); return process.env[name] && Number.isFinite(n) && n > 0 ? n : undefined }
// Which proxy header says where a request came from (the host's own proxy): DEMO_TRUST_PROXY=1 for the last address
// in x-forwarded-for, =cloudflare for cf-connecting-ip. Unset: none is believed.
const trustProxy = process.env.DEMO_TRUST_PROXY === 'cloudflare' ? 'cloudflare' as const : process.env.DEMO_TRUST_PROXY === '1'
/**
 * DEMO_PUBLIC=1: hosted for anyone to try. Each visitor gets a tenant and a copy of the shop of their own, with caps
 * on what it can cost (demo.ts). Without it there is one shop and one tenant, for running it on your own computer.
 */
const demo = process.env.DEMO_PUBLIC === '1' ? publicDemo({
  secret: process.env.TEOVO_KEY_SECRET ?? '', maxVisitors: num('DEMO_MAX_VISITORS'), idleMs: num('DEMO_IDLE_MINUTES') && num('DEMO_IDLE_MINUTES')! * 60_000,
  visitorMessages: num('DEMO_VISITOR_MESSAGES'), ipReplies: num('DEMO_IP_REPLIES'), visitorsPerIp: num('DEMO_IP_VISITORS'), dailyUsd: num('DEMO_DAILY_USD'),
}) : null
const localShop = createShop()
/** What every tool, card and check gets as ctx.db: the person's role, and their shop (in the public demo, their visitor's own). */
type Db = { role: string; shop: Shop }
const dbFor = (identity: Identity): Db => ({ role: identity.role, shop: demo ? demo.shopOf(identity.tenantId) : localShop })
const sh = (ctx: { db: Db }) => ctx.db.shop
/** A short stamp of the shop's data: it changes whenever an order, a payment, stock or an expense does. */
const stampOf = (shop: Shop) => {
  let h = 0x811c9dc5
  const s = JSON.stringify([shop.orders, shop.products, shop.expenses])
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}

// ---------- Teovo -------------------------------------------------------------------------------------------------
type AppJob = { runId: string; priority: number; again: boolean }
/** DEMO_APP_QUEUE: the shop's own job queue (in memory, standing in for pg-boss). */
const appJobs: AppJob[] = []

/** The app's own Postgres, when Teovo's data isn't kept in Teovo Cloud. */
const query = cloud ? null : await (async () => {
  const pool = new pg.Pool({ connectionString: dbUrl, options: '-c search_path=teovo_demo' })
  // An idle connection the database closed (a restart) is dropped and replaced; without this listener it ends the process.
  pool.on('error', (e) => console.error('[db] idle connection closed:', e.message))
  await pool.query('create schema if not exists teovo_demo')
  const query = (text: string, params?: unknown[]) => pool.query(text, params as unknown[])
  console.log('migrations applied:', await migrate(query, { features: { proposals: true, files: true } }))
  return query
})()
if (cloud) console.log(`Teovo's data is kept in Teovo Cloud (${new URL(cloud.url).host})`)

const google = createGoogleGenerativeAI({ apiKey: key })
// Gemini 2.5 Flash, left to set its own thinking budget, ended about half its steps with nothing at all in a by-hand
// count (Teovo asks again, but each blank costs a round trip). A fixed budget of 1024 tokens halved that and kept the
// answers right; turning thinking off cut blanks further but got "who owes the most?" wrong.
const flash = wrapLanguageModel({ model: google('gemini-2.5-flash'), middleware: defaultSettingsMiddleware({ settings: { providerOptions: { google: { thinkingConfig: { thinkingBudget: 1024 } } } } }) })

/** For trying long runs by hand: DEMO_SLOW_TOOLS_MS=8000 npm run server makes every tool take that long. */
function slowly<T extends { run: (...a: any[]) => unknown }>(tools: T[]): T[] {
  const ms = Number(process.env.DEMO_SLOW_TOOLS_MS ?? 0)
  return ms ? tools.map((t) => ({ ...t, run: async (...a: unknown[]) => { await new Promise((r) => setTimeout(r, ms)); return t.run(...a) } })) : tools
}

const demoWallet: SpendRules | undefined = process.env.DEMO_CREDITS ? (() => {
  let balance = Number(process.env.DEMO_CREDITS)
  const holds = new Map<string, number>()
  return {
    hold: 1,
    cost: (u) => Math.max(1, Math.ceil(((u.input_tokens ?? 0) + (u.output_tokens ?? 0)) / 5000)),
    reserve: ({ runId, amount, first }) => {
      if (first && holds.has(runId)) return true
      if (amount > balance) return first ? `The shop has ${balance} credit${balance === 1 ? '' : 's'} left; a reply needs ${amount}. Add more on the billing page.` : false
      balance -= amount
      holds.set(runId, (holds.get(runId) ?? 0) + amount)
      console.log(`[credits] held ${amount} for ${runId.slice(0, 8)}${first ? '' : ' (more)'}; ${balance} left`)
      return true
    },
    settle: ({ runId, status, cost, used }) => {
      const held = holds.get(runId) ?? 0
      const charge = status === 'done' ? Math.min(held, cost ?? held) : 0
      balance += held - charge
      holds.delete(runId)
      console.log(`[credits] ${runId.slice(0, 8)} ${status}: used ${JSON.stringify(used)}, charged ${charge}, gave back ${held - charge}; ${balance} left`)
    },
  }
})() : undefined

const teovo = createAssistant({
  // The demo picks the user from a header the page sends; a real app reads its session here. The public demo reads
  // its visitor cookie first: the visitor is the tenant, and the header only picks owner or staff inside it.
  identify: (req): Identity | null => {
    if (demo) return demo.identify(req)
    const who = req.headers.get('x-demo-user') === 'staff' ? 'staff' : 'owner'
    return { tenantId: 'demo-shop', userId: `demo-${who}`, role: who }
  },
  asUser: dbFor,
  ...(demo ? { trustProxy, maxRequestBytes: 200_000, maxMessageChars: 2000 } : {}),
  // DEMO_MAIN_DOWN=1: the main model always fails (a made-up model id), so replies fall back and the alert below goes off.
  models: [process.env.DEMO_MAIN_DOWN ? google('gemini-main-down-demo') : flash, google('gemini-2.5-flash-lite')],
  // Gemini never writes words in a turn that calls a tool: answering through `reply` saves a model turn whenever a
  // reply shows a table or offers follow-ups.
  replyTool: true,
  // When a quarter of replies fall back to Flash-Lite, or a tenth fail: one alert, and one when it's over. Printed
  // here; set ALERT_WEBHOOK to a Slack or Google Chat webhook to post it there.
  // Chips from the shop's own data when the panel opens, and from the questions this person keeps asking; the panel
  // puts the ones they tap most first.
  nudges: [
    {
      name: 'unpaid-5-days', check: (ctx) => {
        const late = sh(ctx).orders.filter((o) => due(o) > 0 && o.date <= daysAgo(5))
        return late.length ? { label: `${late.length} unpaid for 5+ days`, ask: 'Which orders are unpaid for more than 5 days?' } : null
      },
    },
    {
      name: 'out-of-stock', check: (ctx) => {
        const out = sh(ctx).products.filter((p) => p.stock <= 0)
        return out.length ? { label: `${out.length} out of stock`, ask: 'Which products are out of stock?' } : null
      },
    },
  ],
  habits: true,
  // Each conversation is named after its first reply ("Unpaid orders this week"), for History and its search.
  titles: true,
  // A business may bring its own Gemini key (Assistant admin → Your own model key): its replies run on it and are
  // billed to it. Keys are stored encrypted with TEOVO_KEY_SECRET. For the demo the team's models are Flash-Lite, so
  // the run viewer shows which key answered.
  tenantKeys: {
    // The fallback is for a computer of your own only: the public demo refuses to start without TEOVO_KEY_SECRET.
    secret: demo ? process.env.TEOVO_KEY_SECRET! : process.env.TEOVO_KEY_SECRET ?? 'little-oven-demo-only-secret-change-me-0123456789',
    providers: { google: { label: 'Google Gemini', models: (apiKey) => [createGoogleGenerativeAI({ apiKey })('gemini-2.5-flash-lite')] } },
  },
  // For trying trace export by hand: DEMO_OTLP_URL=http://localhost:4318/v1/traces npm run server sends every reply's
  // trace to that collector (never in the public demo). DEMO_OTLP_CONTENT=1 adds tool inputs and results; without it
  // only names, timings, tokens and ids leave the shop.
  ...(process.env.DEMO_OTLP_URL && !demo ? { traces: { send: postTrace(process.env.DEMO_OTLP_URL), content: process.env.DEMO_OTLP_CONTENT === '1' } } : {}),
  alerts: {
    send: process.env.ALERT_WEBHOOK ? postAlert(process.env.ALERT_WEBHOOK) : (a) => console.log(`[alert] ${a.text}`),
    ...(process.env.DEMO_MAIN_DOWN ? { minReplies: 2 } : {}),
  },
  // Short "who…?" look-ups ("who owes money?") go to the cheaper flash-lite first. Not "show…" or amounts: flash-lite
  // misread "how much does X owe?" and went silent after reading the customer note on Riya Sharma's order in by-hand
  // checks. Anything longer, with a picture, or deep in a conversation keeps Flash. Each list still falls back.
  route: ({ text, history }) => (text.length <= 60 && history < 6 && !/[?]\s*\S/.test(text) && /^who\b/i.test(text.trim())
    ? [google('gemini-2.5-flash-lite'), flash]
    : undefined),
  // Two ways to answer, picked from a menu beside the message box. Quick is the default and changes nothing (the
  // routing above still picks its models). Thorough stays on Flash and thinks harder, for "why did sales drop?".
  // Its thinking is set as a budget, not with `reasoning`: `flash` above already fixes a budget of 1024, and Google
  // lets an explicit budget win over a reasoning level, so `reasoning: 'high'` changed nothing here.
  modes: {
    quick: { label: 'Quick' },
    // Owners only: staff don't see it in the menu, and get Quick if they ask for it by name.
    thorough: { label: 'Thorough', description: 'Slower, for hard questions', roles: ['owner'], models: [flash, google('gemini-2.5-flash-lite')], providerOptions: { google: { thinkingConfig: { thinkingBudget: 8192 } } } },
  },
  // An answer the shop gives itself, with no model call: what the assistant can do (asked often, never changes), and a
  // plain sentence when no model can answer. Everything else goes to the model (return nothing).
  answer: ({ text, when }) => {
    if (when === 'unavailable') return 'The assistant can’t answer right now. Your orders, customers and stock are still on their screens.'
    if (when === 'first' && /^\s*(help|what can you (do|help( me)? with))\s*[?.!]*\s*$/i.test(text)) {
      return {
        text: 'I can look up orders, payments, customers, stock and expenses, and prepare changes for you to confirm: a payment, an order’s status, a restock.',
        actions: [{ label: 'Open orders', action: 'navigate', args: { to: '/orders' } }],
        followUps: ['Who owes money?', 'What is running low?', 'How did we do this week?'],
      }
    }
    return null
  },
  // The same first question again within ten minutes gets the kept answer, to the same person only. The key carries a
  // stamp of the shop's data, so a payment or a new order makes the next answer fresh.
  cache: { seconds: 600, key: ({ db }) => stampOf(db.shop) },
  // The assistant's name: the model is told it, and the panel shows it ("Ask Teovo").
  name: 'Teovo',
  instructions: 'You help the owner and staff of Little Oven, a small bakery, run the shop: orders, payments, customers, ' +
    'stock and expenses. Be brief. Use the tools for every number; never guess. To change anything, use a propose tool: ' +
    'the user confirms it on a card. Show lists of orders, customers or products as a table. "This week" means the last 7 days. ' +
    '"Who owes money" means customers with money due: answer it straight from list_customers, without asking which list.',
  storage: cloud ? cloudStorage(cloud) : postgresStorage(query!),
  // Long runs: a reply goes on when the panel closes, Stop works from any server, and a reply this server was writing
  // when it stopped is carried on from its last finished step by the next server to start (startWorker below).
  runs: {
    asUser: dbFor, leaseMs: 10_000,
    // DEMO_APP_QUEUE=1: replies go to the shop's own job queue (below, standing in for pg-boss or BullMQ), whose
    // worker runs each with teovo.runQueued; Teovo still keeps the reply's lease, resume, Stop and stream.
    ...(process.env.DEMO_APP_QUEUE ? { enqueue: (job: AppJob) => { appJobs.push(job); console.log(`app queue: got ${job.runId.slice(0, 8)} (priority ${job.priority}${job.again ? ', again' : ''})`) } } : {}),
  },
  // For trying the summary by hand: DEMO_SUMMARY=1 npm run server keeps only 4 messages whole, so older ones are
  // summarized after a couple of questions (normally 30 are kept).
  ...(process.env.DEMO_SUMMARY ? { historyMessages: 4, summary: true } : {}),
  // For trying roles by hand: DEMO_ROLES=1 npm run server starts every reply on Flash-Lite to gather the numbers, and
  // lets it hand over to a writer on Flash for summaries and reports.
  ...(process.env.DEMO_ROLES ? {
    models: [google('gemini-2.5-flash-lite'), flash],
    route: undefined,
    roles: {
      writer: {
        description: 'writes summaries, reports and advice for the owner once the numbers are gathered',
        instructions: 'Write the summary for the owner from what was found: short, warm, with the numbers that matter. Use a table only if it helps.',
        models: [flash, google('gemini-2.5-flash-lite')],
        // The shop's plan: a request for a report or summary goes to the writer once the first numbers are in.
        // (Flash-Lite, left to hand over by itself, wrote the report itself in by-hand checks.)
        takesOver: ({ text, toolCalls }) => /\b(report|summary|summari[sz]e|overview)\b/i.test(text) && toolCalls.length > 0,
      },
    },
  } : {}),
  // For trying the spend hold by hand: DEMO_CREDITS=3 npm run server gives the shop 3 credits. A reply holds 1, costs
  // 1 per 5,000 tokens it uses (raised as it goes), and is charged when it finishes; a stopped or failed one costs nothing.
  // The public demo's own spend rules, in dollars: a cap per address and one for everyone per day.
  ...(demo ? { spend: demo.spend } : demoWallet ? { spend: demoWallet } : {}),
  formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' },
  // The public demo: a few dozen messages per visitor a day, one reply at a time.
  limits: demo ? demo.limits : { user: { messages: 200 } },
  // Done-checks: a reply is held until it passes these. Teovo's own catches "Payment recorded" next to a card that
  // still waits for Confirm; the shop's own refuses an amount in rupees when no tool was asked for one.
  checks: [
    noClaimedChanges,
    // A reply must not say the shop's app has no such feature: the model knows it only through its tools and screens.
    noDeniedFeatures,
    defineCheck({
      name: 'amounts-from-tools',
      // Amounts read from a document the person shared count as looked up, and so do amounts when they shared a
      // picture or a PDF (the model reads those itself, so there is no text to compare with).
      check: (r) => {
        if (r.outside?.includes('picture') || (r.outside?.includes('document') && !r.documents.length)) return null
        const amounts = [...r.text.matchAll(/₹\s?([\d,]+(?:\.\d+)?)/g)].map((m) => m[1]!.replace(/,/g, '').replace(/\.0+$/, ''))
        const fromDocs = amounts.every((a) => r.documents.some((d) => d.text.replace(/,/g, '').includes(a)))
        return amounts.length && !fromDocs && !r.toolCalls.length && !r.cards.length
          ? 'It gives an amount in rupees without looking anything up. Use the tools for every number, then answer.'
          : null
      },
    }),
    // For seeing a refusal by hand: DEMO_REFUSE_FIRST=1 npm run server refuses every first reply once.
    ...(process.env.DEMO_REFUSE_FIRST ? [defineCheck({ name: 'demo-refuse-first', check: (r) => (r.attempt === 0 ? 'Start the reply with "Checked:".' : null) })] : []),
  ],
  // For trying the stalled-reply timeout by hand: DEMO_FIRST_CHUNK_MS=300 npm run server. Default: Teovo's (30 s).
  ...(process.env.DEMO_FIRST_CHUNK_MS ? { timeouts: { firstChunkMs: Number(process.env.DEMO_FIRST_CHUNK_MS) } } : {}),
  // The public demo takes no pictures, documents or recordings: nothing a stranger uploads is read or kept.
  ...(demo ? {} : { attachments: { types: [...IMAGE_TYPES, ...DOCUMENT_TYPES] } }),
  // How far one reply may go. DEMO_REPLY_STEPS=2 shows a long question wrapped up after 2 steps. Prices: Gemini's, in
  // dollars per million tokens, so a reply's fees are counted (and could be capped with `cost`).
  replyLimits: demo ? demo.replyLimits : { steps: Number(process.env.DEMO_REPLY_STEPS) || 8, prices: { 'gemini-2.5-flash': { input: 0.3, output: 2.5 }, 'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 } } },
  // Reports: documents the assistant writes and keeps (a weekly summary), opened from a card, with versions and CSV.
  reports: true,
  // Long-term memory: personal and bakery-wide; lessons it notices (a correction, a thumbs-down note) start as suggestions.
  // Past 12 memories they are picked by meaning as well as words. Locally it can also look through earlier
  // conversations (recall). DEMO_MEMORY_APPROVAL=1: what staff save for everyone waits for the owner (needs <Approvals />);
  // DEMO_MEMORY_OWNERS=1: only the owner saves for everyone.
  memory: {
    embeddings: google.embeddingModel('gemini-embedding-001'),
    ...(demo ? {} : { recall: true }),
    ...(process.env.DEMO_MEMORY_APPROVAL ? { business: { approval: { roles: ['owner'] } } } : process.env.DEMO_MEMORY_OWNERS ? { business: { roles: ['owner'] } } : {}),
  },
  // Pictures go to tv_files, not into the conversation; kept 30 days (call teovo.removeOldFiles() daily).
  ...(demo ? {} : { files: { store: cloud ? cloudFiles(cloud) : postgresFiles(query!), keepDays: 30 } }),
  redact: { fields: ['phone'], patterns: ['phone', 'email', 'upi'] },
  // The built-in views, and a live one: orders with their status, read again every 10 s while shown, so an order
  // moved on elsewhere shows its new status in the chat too. SHOP_VIEWS=default leaves the line out (the read-only
  // views Teovo turns on by itself), SHOP_VIEWS=off is views: false.
  ...(process.env.SHOP_VIEWS === 'default' ? {} : process.env.SHOP_VIEWS === 'off' ? { views: false as const } : { views: [...builtinViews, { ...defineView({
    name: 'orders', description: 'Whenever you show orders with their status (up to 8), use this view instead of a table: it keeps each status current while the person looks at it.',
    data: z.object({ orders: z.array(z.object({ no: z.number(), customer: z.string().max(60), status: z.string().max(30) })).min(1).max(8) }),
  }), refresh: (d: { orders: { no: number; customer: string; status: string }[] }, ctx: { db: Db }) => ({ orders: d.orders.map((o) => { try { return { ...o, status: sh(ctx).order(o.no).status } } catch { return { ...o, status: 'Removed' } } }) }), refreshSeconds: 10 }] }),
  // Drawings the views can't make (a week calendar, a heat map), in a frame with no scripts and no network
  // (decision 0009). Off by default in Teovo; SHOP_HTML=off turns it off here.
  html: process.env.SHOP_HTML !== 'off',
  // The shop's screens, each with what its buttons do (samples.ts). Settings → Add sample orders is linked to the
  // add_sample_orders tool, so the chat can do it from any screen; DEMO_ACTIONS=off or unlinked shows the cases before.
  screens: shopScreens(actionsMode()),
  // The screen map (decision 0008): buttons people see are counted, and told to the model once 3 people saw them.
  // The demo has one owner, so SCREEN_MAP_PEOPLE=1 lets you try it on the owner-only Settings screen.
  screenMap: { people: Number(process.env.SCREEN_MAP_PEOPLE) || 3 },
  // Readers: fill the expense form from a note, a recording or a bill photo (Expenses → Quick add). Same models and
  // limits as the chat; the form is filled for the user to check, nothing is saved until they press Save.
  readers: [
    defineReader({
      name: 'expense', accepts: demo ? ['text'] : ['text', 'image', 'audio'],
      schema: z.object({
        amount: z.number().nullable(), vendor: z.string().nullable(), category: z.enum(['Ingredients', 'Packaging', 'Rent', 'Utilities', 'Wages', 'Equipment', 'Other']).nullable(),
        date: z.string().nullable(), method: z.enum(['Cash', 'UPI', 'Card', 'Bank']).nullable(), question: z.string().nullable(),
      }),
      instructions: 'Read one expense of a small bakery from a note, a recording or a bill photo. amount: the total paid in rupees. vendor: who was paid. ' +
        'date: YYYY-MM-DD ("yesterday" counts back from today); null if not said. method: how it was paid, if said. question: a short question when the amount is missing, else null.',
      after: (r) => ({ ...r, date: r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.date <= today() ? r.date : today() }),
    }),
  ],
  // Voice to text for the chat's microphone and the Quick add microphone: Gemini hears it, in English.
  // (Not in the public demo: there the chat's microphone uses the browser's own speech-to-text.)
  ...(demo ? {} : { voice: { hint: 'expenses and orders of a small bakery: milk, butter, flour, croissants, cakes; paid by UPI or cash' } }),
  tools: slowly([
    defineTool({
      name: 'list_orders', kind: 'read',
      description: 'Orders with customer, status, items, total, paid, due and the customer note. Filters: unpaidOnly (money due), status, customer (part of a name), from (YYYY-MM-DD, placed on or after).',
      input: z.object({ unpaidOnly: z.boolean().nullish(), status: z.enum(STATUSES as [Status, ...Status[]]).nullish(), customer: z.string().nullish(), from: z.string().nullish() }),
      run: ({ unpaidOnly, status, customer, from }, ctx) => {
        const rows = sh(ctx).orders
          .filter((o) => (!unpaidOnly || due(o) > 0) && (!status || o.status === status) && (!from || o.date >= from)
            && (!customer || sh(ctx).customerOf(o).name.toLowerCase().includes(customer.toLowerCase())))
          .map((o) => ({ no: o.no, customer: sh(ctx).customerOf(o).name, date: o.date, status: o.status,
            items: o.items.map((i) => `${i.qty} × ${sh(ctx).productName(i.productId)}`).join(', '), total: o.total, paid: paid(o), due: due(o),
            note: o.note ? ctx.untrusted(o.note, 'customer note') : undefined }))
        // For the Orders screen alone (useToolResult there): which orders were found, so it can show just those
        // while the reply is written. The model never reads this, so it costs no tokens.
        if (rows.length) ctx.show?.({ nos: rows.map((r) => r.no) })
        return rows
      },
      // Under the answer: a link to each order it used (a long list links to the Orders screen instead).
      links: (rows: { no: number }[], { unpaidOnly }) => (rows.length <= 4 ? rows.map((o) => ({ label: `Order #${o.no}`, to: `/orders/${o.no}` })) : [{ label: unpaidOnly ? 'Unpaid orders' : 'Orders', to: unpaidOnly ? '/orders?unpaid=yes' : '/orders' }]),
    }),
    defineTool({
      name: 'get_order', kind: 'read', description: 'One order: customer, status, items, total, payments, paid, due, date and the customer note if any.',
      input: z.object({ no: z.number() }),
      run: ({ no }, ctx) => { const o = sh(ctx).orderView(sh(ctx).order(no)); return { ...o, note: o.note ? ctx.untrusted(o.note, 'customer note') : undefined } },
      links: (o: { no: number }) => [{ label: `Order #${o.no}`, to: `/orders/${o.no}` }],
    }),
    defineTool({
      name: 'list_customers', kind: 'read', description: 'Customers with id (for the Customer screen), type, phone, number of orders, total spent, money due and last order date. name filters by part of the name.',
      input: z.object({ name: z.string().nullish() }),
      run: ({ name }, ctx) => sh(ctx).customers.filter((c) => !name || c.name.toLowerCase().includes(name.toLowerCase()))
        .map((c) => ({ id: c.id, name: c.name, type: c.type, phone: c.phone, ...sh(ctx).customerStats(c) })),
      links: (rows: { id: string; name: string }[]) => (rows.length <= 3 ? rows.map((r) => ({ label: r.name, to: `/customers/${r.id}` })) : [{ label: 'Customers', to: '/customers' }]),
    }),
    defineTool({
      name: 'list_products', kind: 'read', description: 'Products with price, stock and whether they are running low. lowOnly for those running low or out of stock.',
      input: z.object({ lowOnly: z.boolean().nullish() }),
      run: ({ lowOnly }, ctx) => sh(ctx).products.filter((p) => !lowOnly || stockState(p) !== 'In stock')
        .map((p) => ({ name: p.name, price: p.price, stock: p.stock, unit: p.unit, state: stockState(p) })),
      links: (_rows, { lowOnly }) => [{ label: lowOnly ? 'Products running low' : 'Products', to: lowOnly ? '/products?low=yes' : '/products' }],
    }),
    defineTool({
      name: 'sales_summary', kind: 'read',
      description: 'Sales between two dates (YYYY-MM-DD, inclusive; default the last 7 days): number of orders, their value, money collected, expenses, and the best sellers.',
      input: z.object({ from: z.string().nullish(), to: z.string().nullish() }),
      run: ({ from, to }, ctx) => sh(ctx).sales(from ?? daysAgo(6), to ?? today()),
    }),
    defineTool({
      name: 'list_expenses', kind: 'read', description: 'Expenses with vendor, category, date and how they were paid. Filters: from (YYYY-MM-DD), category.',
      input: z.object({ from: z.string().nullish(), category: z.string().nullish() }),
      run: ({ from, category }, ctx) => sh(ctx).expenses.filter((e) => (!from || e.date >= from) && (!category || e.category.toLowerCase() === category.toLowerCase()))
        .sort((a, b) => b.date.localeCompare(a.date)),
      links: () => [{ label: 'Expenses', to: '/expenses' }],
    }),
    defineTool({
      name: 'record_payment', kind: 'propose', description: 'Prepare recording a payment against an order. method: Cash, UPI, Card or Bank (default Cash).',
      input: z.object({ no: z.number(), amount: z.number().positive(), method: z.enum(['Cash', 'UPI', 'Card', 'Bank']).optional() }),
      run: ({ no, amount, method = 'Cash' }, ctx) => {
        const o = sh(ctx).order(no)
        if (amount > due(o)) throw new ToolError(`Order #${no} has only ₹${due(o)} due.`)
        return { kind: 'record_payment', title: `Payment ₹${amount} by ${method} for order #${no} (${sh(ctx).customerOf(o).name})`, before: { paid: paid(o) }, after: { paid: paid(o) + amount }, payload: { no, amount, method }, fields: [{ key: 'paid', label: 'Paid', format: 'money' as const }] }
      },
    }),
    defineTool({
      name: 'settle_orders', kind: 'propose', description: 'Prepare marking several orders as paid in full, as one card.',
      input: z.object({ nos: z.array(z.number()).min(2).max(20) }),
      run: ({ nos }, ctx) => {
        const list = nos.map(sh(ctx).order).filter((o) => due(o) > 0)
        if (list.length < 2) throw new ToolError('Fewer than two of those orders have money due; record a single payment instead.')
        return {
          kind: 'settle_orders', title: `Mark ${list.length} orders paid in full`, payload: { nos: list.map((o) => o.no) },
          fields: [{ key: 'paid', label: 'Paid', format: 'money' as const }],
          items: list.map((o) => ({ label: `#${o.no} ${sh(ctx).customerOf(o).name}`, before: { paid: paid(o) }, after: { paid: o.total } })),
        }
      },
    }),
    defineTool({
      name: 'set_status', kind: 'propose', description: 'Prepare moving an order to another status: New, Baking, Ready or Delivered.',
      input: z.object({ no: z.number(), status: z.enum(STATUSES as [Status, ...Status[]]) }),
      run: ({ no, status }, ctx) => {
        const o = sh(ctx).order(no)
        if (o.status === status) throw new ToolError(`Order #${no} is already ${status}.`)
        return { kind: 'set_status', title: `Order #${no} (${sh(ctx).customerOf(o).name}): ${o.status} → ${status}`, before: { status: o.status }, after: { status }, payload: { no, status }, fields: [{ key: 'status', label: 'Status' }] }
      },
    }),
    defineTool({
      name: 'recheck_upi', kind: 'propose', description: 'Ask the UPI gateway again whether a payment for an order came through (e.g. the customer says they paid). Only checks; it records nothing.',
      input: z.object({ no: z.number().int() }),
      run: ({ no }, ctx) => { const o = sh(ctx).order(no); return { kind: 'recheck_upi', title: `Check UPI again for order #${no} (${sh(ctx).customerOf(o).name})`, payload: { no } } },
    }),
    defineTool({
      name: 'restock', kind: 'propose', description: 'Prepare adding freshly baked or bought stock to a product (qty is how many to add).',
      input: z.object({ product: z.string(), qty: z.number().int().positive() }),
      run: ({ product: name, qty }, ctx) => {
        const p = sh(ctx).product(name)
        return { kind: 'restock', title: `Add ${qty} to ${p.name}`, before: { stock: p.stock }, after: { stock: p.stock + qty }, payload: { id: p.id, qty }, fields: [{ key: 'stock', label: 'In stock' }] }
      },
    }),
    defineTool({
      name: 'change_total', kind: 'propose', roles: ['owner'], description: 'Prepare changing an order total (a discount or a correction).',
      input: z.object({ no: z.number(), total: z.number().positive() }),
      run: ({ no, total }, ctx) => ({ kind: 'change_total', title: `Order #${no} total ₹${sh(ctx).order(no).total} → ₹${total}`, before: { total: sh(ctx).order(no).total }, after: { total }, payload: { no, total }, fields: [{ key: 'total', label: 'Total', format: 'money' as const }] }),
    }),
    // Runs in the browser: the orders the Orders screen lists right now, after the person's tab and search box.
    browserTool({ name: 'orders_on_screen', label: 'Looked at your screen', description: 'The orders listed on the Orders screen right now, after the tab and the search box the person used. Use it for "these", "on my screen", "the ones I am looking at".', input: z.object({}) }),
    // "How do I…" and policy questions, answered from the shop's own guide (help.ts), by words and by meaning.
    helpTool({ docs: guide, embeddings: google.embeddingModel('gemini-embedding-001') }),
    // For the questions the tools above don't cover ("which product sold most to businesses this month?"). The model
    // fills in a checked query over these rows; no SQL, and only the columns listed here (no phone numbers).
    queryTool({
      tables: {
        order_lines: {
          description: 'One row per product on an order',
          columns: { order_no: 'number', date: 'date', status: 'text', customer: 'text', customer_type: { type: 'text', description: 'Regular, Walk-in or Business' }, product: 'text', qty: 'number', amount: { type: 'number', description: 'Rupees, qty × price' } },
          rows: (ctx) => sh(ctx).orders.flatMap((o) => o.items.map((i) => ({ order_no: o.no, date: o.date, status: o.status, customer: sh(ctx).customerOf(o).name, customer_type: sh(ctx).customerOf(o).type, product: sh(ctx).productName(i.productId), qty: i.qty, amount: i.qty * i.price }))),
        },
        payments: {
          description: 'One row per payment received',
          columns: { order_no: 'number', date: 'date', customer: 'text', amount: { type: 'number', description: 'Rupees' }, method: { type: 'text', description: 'Cash, UPI, Card or Bank' } },
          rows: (ctx) => sh(ctx).orders.flatMap((o) => o.payments.map((p) => ({ order_no: o.no, date: p.date, customer: sh(ctx).customerOf(o).name, amount: p.amount, method: p.method }))),
        },
        expenses: {
          description: 'One row per expense paid',
          columns: { date: 'date', vendor: 'text', category: 'text', amount: { type: 'number', description: 'Rupees' }, method: 'text' },
          rows: (ctx) => sh(ctx).expenses.map(({ date, vendor, category, amount, method }) => ({ date, vendor, category, amount, method })),
        },
      },
    }),
    // Settings → Add sample orders, from the chat (samples.ts). Not with DEMO_ACTIONS=off or unlinked.
    ...(actionsMode() === 'linked' ? [sampleOrdersTool] : []),
  ]),
  // Tick lists: "which of these paid?" shows the unpaid orders with tick boxes; the ticked ones become one card.
  picks: {
    settle_orders: {
      description: 'mark the orders the user ticks as paid in full', key: 'no', label: 'Prepare payments',
      handle: (nos, ctx) => {
        const list = nos.map((no) => sh(ctx).order(Number(no))).filter((o) => due(o) > 0)
        if (!list.length) throw new ToolError('None of those orders has money due.')
        return {
          kind: 'settle_orders', title: `Mark ${list.length} ${list.length === 1 ? 'order' : 'orders'} paid in full`, payload: { nos: list.map((o) => o.no) },
          fields: [{ key: 'paid', label: 'Paid', format: 'money' as const }],
          items: list.map((o) => ({ label: `#${o.no} ${sh(ctx).customerOf(o).name}`, before: { paid: paid(o) }, after: { paid: o.total } })),
        }
      },
    },
  },
  forms: {
    expense: {
      fields: ['amount', 'vendor', 'category', 'date', 'method'],
      description: 'a new expense; category is Ingredients, Packaging, Rent, Utilities, Wages or Equipment as a select; method is Cash, UPI, Card or Bank as a select',
      handle: (v) => ({
        kind: 'add_expense', title: `Expense to ${v.vendor ?? 'unknown'}`, after: v, payload: v,
        fields: [{ key: 'amount', label: 'Amount', format: 'money' as const }, { key: 'vendor', label: 'Vendor' }, { key: 'category', label: 'Category' }, { key: 'date', label: 'Date', format: 'date' as const }, { key: 'method', label: 'Paid by' }],
      }),
    },
  },
  cards: {
    record_payment: {
      current: ({ no }: { no: number }, ctx) => ({ paid: paid(sh(ctx).order(no)) }),
      // The card is written from the payload apply gets, so it can't say one amount and record another.
      describe: ({ no, amount, method = 'Cash' }: { no: number; amount: number; method?: Method }, ctx) => {
        const o = sh(ctx).order(no)
        return { title: `Payment ₹${amount} by ${method} for order #${no} (${sh(ctx).customerOf(o).name})`, before: { paid: paid(o) }, after: { paid: paid(o) + amount } }
      },
      apply: ({ no, amount, method = 'Cash' }: { no: number; amount: number; method?: Method }, ctx) => {
        const id = sh(ctx).nextPayment()
        sh(ctx).order(no).payments.push({ id, amount, date: today(), method })
        return { undo: { no, id } }
      },
      undo: (u, _payload, ctx) => { const { no, id } = u as { no: number; id: number }; const o = sh(ctx).order(no); o.payments = o.payments.filter((p) => p.id !== id) },
      // For the admin's run viewer: what this card did, read from the shop now, with a link to the order.
      changed: ({ amount }: { amount: number }, { undo, status }, ctx) => {
        const { no, id } = undo as { no: number; id: number }
        const o = sh(ctx).order(no)
        return {
          text: status === 'undone' ? `Payment ₹${amount} on order #${no} was taken back` : `Payment #${id} of ₹${amount} recorded on order #${no}; it has now been paid ₹${paid(o)} of ₹${o.total}`,
          link: { label: `Open order #${no}`, to: `/orders/${no}` },
        }
      },
    },
    settle_orders: {
      apply: ({ nos }: { nos: number[] }, ctx) => {
        const added = nos.map((no) => { const id = sh(ctx).nextPayment(); const o = sh(ctx).order(no); o.payments.push({ id, amount: due(o), date: today(), method: 'Cash' }); return { no, id } })
        return { undo: added }
      },
      undo: (u, _payload, ctx) => { for (const { no, id } of u as { no: number; id: number }[]) { const o = sh(ctx).order(no); o.payments = o.payments.filter((p) => p.id !== id) } },
    },
    set_status: {
      // Moving an order on is small and easy to take back: it is done at once, with Undo on the card. With
      // DEMO_GATED=1 it is 'gated': done at once even after reading a customer note, and the note says to check it
      // (an app with a review queue would hold the work there instead).
      risk: process.env.DEMO_GATED ? 'gated' : 'low',
      current: ({ no }: { no: number }, ctx) => ({ status: sh(ctx).order(no).status }),
      apply: ({ no, status }: { no: number; status: Status }, ctx) => {
        const o = sh(ctx).order(no); const old = o.status; o.status = status
        const after = ctx.change?.outside.length ? ` (done after reading a ${ctx.change.outside.join(', ')}: check it)` : ''
        return { undo: { no, old }, note: `Order #${no} is ${status}${after}` }
      },
      undo: (u, _payload, ctx) => { const { no, old } = u as { no: number; old: Status }; sh(ctx).order(no).status = old },
    },
    recheck_upi: {
      // Harmless: it only asks the gateway again and records nothing, so it runs at once, even after a customer note,
      // with no Undo (at most 3 in one reply). The demo gateway never has anything new.
      risk: 'none',
      apply: ({ no }: { no: number }, ctx) => { sh(ctx).order(no); return { note: `Checked with UPI: no new payment for order #${no}` } },
    },
    restock: {
      current: ({ id }: { id: string }, ctx) => ({ stock: sh(ctx).product(id).stock }),
      apply: ({ id, qty }: { id: string; qty: number }, ctx) => { sh(ctx).product(id).stock += qty; return { undo: { id, qty } } },
      undo: (u, _payload, ctx) => { const { id, qty } = u as { id: string; qty: number }; sh(ctx).product(id).stock -= qty },
    },
    change_total: {
      roles: ['owner'],
      current: ({ no }: { no: number }, ctx) => ({ total: sh(ctx).order(no).total }),
      // No hand-written undo: Teovo keeps the order as it was just before, and Undo puts that back.
      snapshot: ({ no }: { no: number }, ctx) => ({ total: sh(ctx).order(no).total }),
      apply: ({ no, total }: { no: number; total: number }, ctx) => { sh(ctx).order(no).total = total },
      restore: (saved, { no }: { no: number }, ctx) => { sh(ctx).order(no).total = (saved as { total: number }).total },
    },
    ...(actionsMode() === 'linked' ? { add_sample_orders: sampleOrdersCard } : {}),
    add_expense: {
      apply: (v: Record<string, string | number | null>, ctx) => {
        return { undo: sh(ctx).addExpense({ amount: Number(v.amount), vendor: String(v.vendor ?? ''), category: String(v.category ?? 'Other'), date: String(v.date || today()), method: (String(v.method ?? 'Cash') as Method) }) }
      },
      undo: (id, _payload, ctx) => { sh(ctx).expenses = sh(ctx).expenses.filter((e) => e.id !== id) },
      changed: (v: Record<string, string | number | null>, { undo, status }) => ({
        text: status === 'undone' ? `Expense #${String(undo)} was removed again` : `Expense #${String(undo)} saved: ₹${v.amount} to ${v.vendor ?? 'unknown'} (${v.category ?? 'Other'})`,
        link: { label: 'Open expenses', to: '/expenses' },
      }),
    },
  },
  // What the open record is, so "what is due here?" needs no look-up. It is the shop's own data except the
  // customer's note, wrapped as outside text: so only a screen with a note marks the reply (screenTrusted).
  screen: (page, ctx) => {
    if (page.record?.type === 'order') {
      const o = sh(ctx).orders.find((x) => x.no === Number(page.record!.id))
      return o ? `Order #${o.no} for ${sh(ctx).customerOf(o).name}: ${o.status}, total ₹${o.total}, paid ₹${paid(o)}, due ₹${due(o)}, placed ${o.date}.${o.note ? ` Note: ${ctx.untrusted(o.note, 'customer note')}` : ''}` : null
    }
    if (page.record?.type === 'customer') {
      const c = sh(ctx).customers.find((x) => x.id === page.record!.id)
      if (!c) return null
      const s = sh(ctx).customerStats(c)
      return `Customer ${c.name} (${c.type}): ${s.orders} orders, spent ₹${s.spent}, owes ₹${s.due}.`
    }
    return null
  },
  screenTrusted: true,
  // The message box completes customer and product names and the shop's own words as people type (no model call).
  completions: (ctx) => sh(ctx).customers.map((c) => c.name).concat(sh(ctx).products.map((p) => p.name), ['Milk depot', 'UPI', 'Cash', 'unpaid orders', 'expenses this week', 'running low']),
  suggestions: ({ page, after }) => {
    if (after) return { suggestions: ['Who still owes money?', 'What is running low?'] }
    if (page?.record?.type === 'order') return { suggestions: [`What is due on order #${page.record.id}?`, 'Record a payment', 'Mark it ready'], placeholder: `Ask about order #${page.record.id}` }
    if (page?.record?.type === 'customer') return { suggestions: ['What do they owe?', 'What do they usually buy?'], placeholder: 'Ask about this customer' }
    if (page?.path === '/expenses') return { suggestions: ['Spent ₹450 on milk today', 'Expenses this week'], placeholder: 'Add or ask about expenses' }
    if (page?.path === '/products') return { suggestions: ['What is running low?', 'We baked 24 cinnamon rolls'], placeholder: 'Ask about stock' }
    if (page?.path === '/customers') return { suggestions: ['Who are our best customers?', 'Who owes money?'] }
    return { suggestions: ['How did we do this week?', 'Who owes money?'], examples: ['Who owes the most?', 'Riya K paid 100 by UPI', 'What sold best this week?', 'What is running low?'] }
  },
  on: {
    // Every model call's tokens, priced into the public demo's total for the day.
    ...(demo ? { usage: demo.usage } : {}),
    error: (e) => console.error('[teovo error]', e instanceof Error ? e.message : e),
    modelSwitch: (from, e) => console.warn(`[teovo] ${from} failed (${e instanceof Error ? e.message : e}); trying the backup`),
    check: (c) => console.warn(`[teovo] check ${c.name} refused a reply (try ${c.attempt + 1}${c.final ? ', last' : ''}): ${c.problem}`),
    // Each reply, once it has ended: where an app would record what the person asked for, or send it to analytics.
    reply: (e) => console.log(`[teovo] reply ${e.status} in ${e.ms} ms: "${e.question.slice(0, 60)}"; tools ${e.tools.map((t) => `${t.name}${t.ok ? '' : ' (failed)'}`).join(', ') || 'none'}; cards ${e.cards.map((c) => `${c.title}${c.applied ? ' (applied)' : ''}`).join(', ') || 'none'}; reports ${e.reports.length}; outside ${e.outside.join(', ') || 'none'}`),
  },
})

// ---------- HTTP ----------------------------------------------------------------------------------------------------
class TooLarge extends Error {}
async function toRequest(req: IncomingMessage, res: ServerResponse): Promise<Request> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    // The public demo takes no uploads, so nothing it is sent is large: stop reading instead of holding it in memory.
    if (demo && (size += (c as Buffer).length) > 250_000) throw new TooLarge()
    chunks.push(c as Buffer)
  }
  // The browser hanging up (Stop, closing the tab) shows on the response, not the request, whose body is already
  // read. Passing it on as the request's signal is what makes Teovo stop the model instead of paying for the rest.
  const ac = new AbortController()
  res.on('close', () => { if (!res.writableFinished) ac.abort() })
  // The host the browser used (through Vite's proxy, the page's own), so Teovo's same-site check sees the real origin.
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url}`, {
    method: req.method, headers: req.headers as Record<string, string>, signal: ac.signal,
    ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }),
  })
}

async function send(res: ServerResponse, r: Response) {
  res.writeHead(r.status, Object.fromEntries(r.headers))
  if (!r.body) return res.end()
  const reader = r.body.getReader()
  res.on('close', () => { void reader.cancel().catch(() => {}) })
  for (;;) { const { done, value } = await reader.read().catch(() => ({ done: true as const, value: undefined })); if (done) break; res.write(value) }
  res.end()
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store', ...headers }); res.end(JSON.stringify(body)) }

// The built page (npm run build → dist/), served from the same origin as the API, so the same-site check needs no
// other origin listed. DEMO_FRAME_ANCESTORS: sites that may show the page in a frame (see the README); default none.
const dist = fileURLToPath(new URL('dist', import.meta.url))
const pages = existsSync(`${dist}/index.html`) ? staticFiles(dist, { frameAncestors: (process.env.DEMO_FRAME_ANCESTORS ?? '').split(/[\s,]+/).filter(Boolean) }) : null

const port = Number(process.env.PORT ?? 8788)
createServer(async (req, res) => {
  try {
    const path = (req.url ?? '/').split('?')[0]!
    const ip = addressOf(req.headers, req.socket.remoteAddress, trustProxy)
    if (!path.startsWith('/api/')) {
      const file = (req.method === 'GET' || req.method === 'HEAD') && pages ? await pages(path) : null
      if (!file) return res.writeHead(404).end()
      // A page load is where a visitor of the public demo starts: a new one gets their cookie with the page.
      const seen = demo && file.page ? demo.visit(req.headers.cookie, ip, !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) : null
      res.writeHead(200, { ...file.headers, ...(seen && 'setCookie' in seen && seen.setCookie ? { 'set-cookie': seen.setCookie } : {}) })
      return res.end(req.method === 'HEAD' ? undefined : file.body)
    }
    if (demo && !demo.hit(ip)) return json(res, 429, { error: 'Too many requests. Wait a minute.' }, { 'retry-after': '60' })
    // Whose shop: the visitor's own in the public demo (401 without their cookie), the one shop otherwise.
    const visitor = demo ? demo.visitor(req.headers.cookie, ip) : null
    const mine = (): Shop | null => (demo ? (visitor ? demo.shopOf(demo.tenantOf(visitor)) : null) : localShop)
    if (path.startsWith('/api/assistant/')) {
      // Filling a form (a reader) is a model call outside a reply, so the per-address and daily caps are asked here.
      if (demo && req.method === 'POST' && /\/read\/[\w-]+$/.test(path) && visitor) {
        const ok = demo.ask(ip)
        if (ok !== true) return json(res, 429, { error: ok })
      }
      return await send(res, await teovo.fetch(await toRequest(req, res)))
    }
    if (path === '/api/shop/morning-check' && req.method === 'POST' && !demo) {
      // What a scheduled job would run each morning: a reply nobody typed, in the owner's conversations. Its cards
      // wait there for her to confirm. Try it: curl -X POST localhost:8790/api/shop/morning-check
      // Not in the public demo: it starts a reply for whoever calls it, and nobody there is signed in to anything.
      const out = await teovo.start({
        identity: { tenantId: 'demo-shop', userId: 'demo-owner', role: 'owner' }, label: 'Morning check',
        text: 'Morning check: what needs doing today? Look at open orders, money to collect and low stock, and say the three most important things.',
      })
      return json(res, 200, out)
    }
    if (path === '/api/shop/expenses' && req.method === 'POST') {
      // The Quick add form's Save: what the person checked and saved (the reader only filled the form).
      // In the public demo a cookie says whose shop it is, so a page on another site must not be able to send this.
      if (demo && !fromOwnPage(req.headers, trustProxy)) return json(res, 403, { error: 'This request came from another site.' })
      const shop = mine()
      if (!shop) return json(res, 401, { error: 'No demo session.' })
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) { size += (c as Buffer).length; if (size > 10_000) return json(res, 413, { error: 'That is too large.' }); chunks.push(c as Buffer) }
      let v: { amount?: number; vendor?: string; category?: string; date?: string; method?: Method }
      try { v = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch { return json(res, 400, { error: 'Amount and vendor are needed.' }) }
      if (!(Number(v.amount) > 0) || typeof v.vendor !== 'string' || !v.vendor.trim()) return json(res, 400, { error: 'Amount and vendor are needed.' })
      if (shop.expenses.length >= 500) return json(res, 400, { error: 'This shop has as many expenses as the demo keeps.' })
      const text = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '')
      const id = shop.addExpense({ amount: Number(v.amount), vendor: text(v.vendor, 80), category: text(v.category, 40), date: /^\d{4}-\d{2}-\d{2}$/.test(String(v.date)) ? v.date : undefined, method: (['Cash', 'UPI', 'Card', 'Bank'] as const).find((m) => m === v.method) })
      return json(res, 200, { id })
    }
    if (path === '/api/shop/samples' && (req.method === 'POST' || req.method === 'DELETE')) {
      // Settings → Sample orders: the owner's buttons. (The demo knows who is signed in from the page's own header.)
      if (demo && !fromOwnPage(req.headers, trustProxy)) return json(res, 403, { error: 'This request came from another site.' })
      if (req.headers['x-demo-user'] !== 'owner') return json(res, 403, { error: 'Only the owner can do that.' })
      const shop = mine()
      if (!shop) return json(res, 401, { error: 'No demo session.' })
      if (req.method === 'POST') return json(res, 200, { added: shop.orders.filter((o) => o.sample).length >= 50 ? 0 : addSamples(shop).length })
      return json(res, 200, { removed: removeSamples(shop) })
    }
    if (path === '/api/shop' && req.method === 'GET') {
      const shop = mine()
      if (!shop) return json(res, 401, { error: 'No demo session.' })
      // uploads: whether this server takes pictures and recordings (the public demo doesn't; the page hides the buttons).
      return json(res, 200, { ...shop.view(), uploads: !demo })
    }
    res.writeHead(404).end()
  } catch (e) {
    if (e instanceof TooLarge) return json(res, 413, { error: 'That is too large.' }, { connection: 'close' })
    console.error(e)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
}).listen(port, () => console.log(`Teovo example shop ${pages ? '(page and API)' : 'API'} on http://localhost:${port}${demo ? ', as the public demo' : ''}`))

if (demo) {
  if (!trustProxy) console.warn('[demo] DEMO_TRUST_PROXY is not set: behind a host\'s proxy every visitor then shares one per-address cap. Set it to 1 (x-forwarded-for) or cloudflare.')
  // Shops nobody used for a while are dropped.
  setInterval(() => { demo.sweep() }, 5 * 60_000).unref()
  // On its own Postgres, conversations older than DEMO_KEEP_DAYS (default 1) are deleted with their runs and cards,
  // and the audit trail after a week (what `npx teovo prune` does, on a timer). On Teovo Cloud the project keeps them
  // as its plan says.
  if (query) {
    const days = num('DEMO_KEEP_DAYS') ?? 1
    const tidy = () => prune(query, { days, cardEventDays: days, missDays: days, auditDays: Math.max(7, days) })
      .then((r) => { const s = demo.state(); console.log(`[demo] pruned ${r.threads} conversations; ${s.visitors} shops held; $${s.spent.toFixed(4)} of model fees today`) })
      .catch((e) => console.error('[demo] prune failed:', e instanceof Error ? e.message : e))
    void tidy()
    setInterval(() => { void tidy() }, 6 * 3_600_000).unref()
  }
}

if (process.env.DEMO_APP_QUEUE) {
  // The shop's own queue's worker: highest priority first, two at a time; a sweep every 10 s hands back replies whose
  // server stopped. A real app's job handler is this one call: teovo.runQueued(job.runId).
  let running = 0
  setInterval(() => {
    while (running < 2 && appJobs.length) {
      appJobs.sort((a, b) => b.priority - a.priority)
      const job = appJobs.shift()!
      running++
      console.log(`app queue: running ${job.runId.slice(0, 8)}`)
      void teovo.runQueued(job.runId).then((r) => console.log(`app queue: ${job.runId.slice(0, 8)} ${r.status}`)).finally(() => { running-- })
    }
  }, 500)
  setInterval(() => { void teovo.sweep() }, 10_000)
} else {
  // Picks up replies a stopped or crashed server left (and on shutdown hands this one's back for the next).
  const worker = teovo.startWorker()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void worker.stop({ waitMs: 3000 }).then(() => process.exit(0)) })
}
