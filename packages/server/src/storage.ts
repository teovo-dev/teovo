import type { UIMessage } from 'ai'
import { memoryTrail, type AuditEntry, type TrailStore } from './trail.js'
import type { DashboardRows } from './dashboard.js'
import type { TenantSettings } from './settings.js'
import type { Identity, Proposal } from './tools.js'
import type { Page } from './screens.js'

export interface Thread {
  id: string; tenantId: string; userId: string; title: string | null; createdAt: string; updatedAt?: string
  /** Pinned to the top of History by its person. */
  pinned?: boolean
  /** What the messages that no longer fit in the model's history said (createAssistant summary), up to message `upTo`. */
  summary?: ThreadSummary
}
export interface ThreadSummary { text: string; upTo: string }

/**
 * A report the assistant wrote (createAssistant `reports`): one version of it. `firstId` is the report itself (the
 * first version's id); a revision is a new row with the next `version`, and the earlier ones stay.
 */
export interface Report {
  id: string
  firstId: string
  version: number
  tenantId: string
  userId: string
  threadId: string
  runId?: string
  title: string
  /** Its sections, checked by the server: text (Markdown), tiles, chart, table. */
  sections: unknown[]
  createdAt?: string
}

/**
 * Something the assistant remembers (createAssistant `memory`). Personal: only its person's replies use it. Business:
 * every reply in the tenant uses it. A suggestion is a lesson the assistant noticed itself, waiting for its person to
 * keep it.
 */
export interface Memory {
  id: string
  tenantId: string
  /** The person it belongs to (personal), or who wrote or was offered it (business). */
  userId: string
  business: boolean
  text: string
  status: 'active' | 'suggested'
  /** Who wrote it, and their role then. */
  createdBy: string
  createdRole?: string
  /** Outside text read in the conversation it came from (a customer note, a web page): shown with it. */
  outside?: string[]
  threadId?: string
  createdAt?: string
  updatedAt?: string
  /** How many replies it was given to, and when last. */
  uses?: number
  lastUsedAt?: string
  /** Always given to replies, before the ones picked for the question (its person pins their own, admins the business ones). */
  pinned?: boolean
  /**
   * A signature the app keeps with it, for a store the app doesn't run itself (@teovo/cloud's sealedStorage writes
   * and checks it). Teovo's own code never reads it, and it is never sent to the browser.
   */
  seal?: string
}

export interface StoredCard extends Proposal {
  id: string
  threadId: string
  runId: string
  status: CardStatus
  createdAt?: string
  decidedBy?: string
  decidedAt?: string
  /** Set when the card was applied and the app can take it back. */
  reversible?: boolean
  /** What the app's undo needs, returned by its apply. Never sent to the browser. */
  undo?: unknown
  undoneAt?: string
  /**
   * A fingerprint of the record the card changes (the applier's `current`), taken when the card was made and again
   * right after it was applied. Confirm and Undo are refused when the record no longer matches. Never sent to the browser.
   */
  recordVersion?: string
  /**
   * Outside text the assistant had read in this run before preparing the card (e.g. 'customer note', 'picture').
   * The panel labels the card so the user checks it before confirming.
   */
  untrustedSources?: string[]
  /**
   * What made the card: 'tool:<name>', 'form:<kind>' or 'pick:<kind>'. Confirm and Undo check, at that moment, that
   * the person's role may still use it and that it is not switched off.
   */
  source?: string
  /**
   * A signature over the card's state (its status and who decided), for a store the app doesn't run itself
   * (@teovo/cloud's sealedStorage writes and checks it). Never sent to the browser.
   */
  seal?: string
  /** Only in the answer to a confirm, never stored: what applying it said, e.g. "Sale #12 saved". */
  note?: string
  /** Only in the answer to a confirm, never stored: where to see the result, e.g. { label: 'Open', to: '/sales/12' }. */
  link?: { label: string; to: string }
}

export type CardStatus = 'shown' | 'confirmed' | 'skipped' | 'undone' | 'expired' | 'waiting_for_approval'

/** The fields a decision changes. */
export type CardPatch = Partial<Pick<StoredCard, 'status' | 'decidedBy' | 'decidedAt' | 'reversible' | 'undo' | 'undoneAt' | 'recordVersion' | 'seal'>>

/**
 * Where the kit keeps conversations and cards. @teovo/db provides the Postgres version; `memoryStorage` is for
 * tests and local trials. Every call is scoped to one tenant and one user: a thread is only ever found by the
 * person who started it.
 */
export interface Storage {
  getThread(tenantId: string, userId: string, threadId: string): Promise<Thread | null>
  createThread(tenantId: string, userId: string): Promise<Thread>
  /** This person's conversations, most recently active first, archived ones left out. */
  listThreads(tenantId: string, userId: string, limit: number): Promise<Thread[]>
  /**
   * This person's conversations whose title or words (theirs or the assistant's) contain `query`, any case, newest
   * first. Optional: without it the History search matches titles only.
   */
  searchThreads?(tenantId: string, userId: string, query: string, limit: number): Promise<Thread[]>
  setThreadTitle(threadId: string, title: string): Promise<void>
  /** The person renames or pins one of their conversations. False when it isn't theirs. Optional: without it History can't rename or pin. */
  updateThread?(tenantId: string, userId: string, threadId: string, patch: { title?: string; pinned?: boolean }): Promise<boolean>
  /** Keep a summary of the conversation's older messages (createAssistant summary). Optional: without it, none is kept. */
  setThreadSummary?(threadId: string, summary: ThreadSummary): Promise<void>
  /** Hide a conversation from the list; it can no longer be continued. Returns false if it isn't theirs. */
  archiveThread(tenantId: string, userId: string, threadId: string): Promise<boolean>
  listMessages(threadId: string): Promise<UIMessage[]>
  saveMessages(threadId: string, messages: UIMessage[]): Promise<void>
  /** Remove this message and every one after it (the user edited it, or asked for the reply again). */
  removeMessagesFrom(threadId: string, messageId: string): Promise<void>
  /** Save a new card. Saving one whose id already exists changes nothing: the first save (and its decision) stands. */
  saveCard(card: StoredCard): Promise<void>
  /** A card, only if it is in one of this person's threads. */
  getCard(tenantId: string, userId: string, id: string): Promise<StoredCard | null>
  listCards(threadId: string): Promise<StoredCard[]>
  /**
   * Approvals: a card anywhere in the tenant (an approver isn't the person whose conversation it is), and the cards
   * waiting for approval, newest first. Optional; without them changes can't need approval.
   */
  getTenantCard?(tenantId: string, id: string): Promise<StoredCard | null>
  listWaitingCards?(tenantId: string, limit: number): Promise<(StoredCard & { requestedBy: string })[]>
  /**
   * Change a card only if its status is still one of `from`; returns the updated card, or null if someone
   * (a second tab, a double tap) got there first. This is what makes Confirm safe to press twice.
   */
  updateCard(id: string, from: CardStatus[], patch: CardPatch): Promise<StoredCard | null>

  /** A tenant's own settings, or null when it never saved any. */
  tenantSettings(tenantId: string): Promise<TenantSettings | null>
  saveTenantSettings(tenantId: string, settings: TenantSettings): Promise<void>
  /** A tenant's own model key, encrypted (createAssistant tenantKeys); null when it has none. Optional. */
  tenantKey?(tenantId: string): Promise<string | null>
  /** Store (or with null, remove) a tenant's encrypted model key. Leaves its other settings as they are. */
  setTenantKey?(tenantId: string, sealed: string | null): Promise<void>

  // Run log and usage ledger.
  startRun(run: RunRecord): Promise<void>
  finishRun(id: string, end: { status: 'done' | 'failed' | 'stopped'; model?: string; error?: string }): Promise<void>
  /** Thumbs up (1) or down (-1) on a reply, or null to take it back; only by the person it answered. Returns false if not theirs. */
  rateRun(tenantId: string, userId: string, runId: string, rating: 1 | -1 | null, note?: string): Promise<boolean>
  saveStep(step: StepRecord): Promise<void>
  /**
   * A tenant's runs, newest first, for the run viewer (admins only). Optional: storages without it answer 501 there.
   * `before` (an ISO time) pages back.
   */
  listRuns?(tenantId: string, filter: RunFilter): Promise<RunSummary[]>
  /** One run of this tenant with its steps in order, or null. */
  getRun?(tenantId: string, runId: string): Promise<RunDetail | null>
  /** Number of this person's runs still running that started after `since` (older ones count as abandoned). */
  runningRuns(tenantId: string, userId: string, since: Date): Promise<number>
  /** The reply being written (queued or running) in this conversation, started after `since`: its run id, or null. Optional: without it, a message sent mid-reply starts its own reply. */
  threadRun?(threadId: string, since: Date): Promise<string | null>
  addUsage(rows: UsageRow[]): Promise<void>
  /** Totals for the current day or month (UTC), for this person and for the whole tenant. */
  usage(tenantId: string, userId: string, period: Period): Promise<{ user: Totals; tenant: Totals }>
  /** Limits a tenant set for itself (user '' = the whole tenant) or for one person; they override the code's. */
  budgets(tenantId: string, userId: string): Promise<Budget[]>

  // Audit trail and miss log.
  /**
   * The audit trail (trail.ts): every change and admin action, chained by hash. Optional for older stores; without
   * these, only card events are kept. memoryStorage, postgresStorage and supabaseStorage have them.
   */
  lastAudit?: TrailStore['lastAudit']
  appendAudit?: TrailStore['appendAudit']
  listAudit?: TrailStore['listAudit']
  auditRange?: TrailStore['auditRange']
  eraseAudit?: TrailStore['eraseAudit']
  /** The older, simpler record of card decisions; still written for the dashboard and older admin screens. */
  addCardEvent(e: CardEvent): Promise<void>
  /** A tenant's card events, newest first; `before` (an ISO time) pages back, `userId` narrows to one person. */
  listCardEvents(tenantId: string, opts: { limit: number; before?: string; userId?: string }): Promise<CardEvent[]>
  /**
   * A tenant's rows since `since` (an ISO time) for the admin dashboard, newest first, at most `limit` runs and
   * `limit` × 10 usage rows. Optional: without it the dashboard answers 501.
   */
  dashboardRows?(tenantId: string, since: string, limit: number): Promise<DashboardRows>
  addMiss(m: Miss): Promise<void>
  listMisses(tenantId: string, opts: { limit: number; before?: string }): Promise<Miss[]>
  /**
   * Buttons the panel saw on a screen (the screen map, decision 0008): one row per tenant, screen, label, person and
   * record, seen again updates its time. Optional: without it the screen map is off.
   */
  addSeenControls?(seen: SeenReport): Promise<void>
  /** A tenant's seen buttons, counted by people and records, newest first, at most 500. */
  listSeenControls?(tenantId: string): Promise<SeenControl[]>
  /** Keep a label from the model (an admin's Hide), or let it be heard again. */
  hideSeenControl?(tenantId: string, c: { screen: string; label: string; hidden: boolean }): Promise<void>

  /**
   * Delete a person's (or with no userId, a whole tenant's) conversations, cards, run log, usage detail, card events
   * and misses. Daily usage totals stay, so limits keep counting. Returns how many conversations went, and how many
   * pictures kept in its own tables (tv_files) went with them.
   */
  wipe(tenantId: string, userId?: string): Promise<{ threads: number; files?: number }>

  /**
   * Memory (createAssistant `memory`). Optional: without these, memory is off. `listMemories`: this person's memories
   * and suggestions, and the tenant's active business ones (and business suggestions offered to this person).
   */
  listMemories?(tenantId: string, userId: string): Promise<Memory[]>
  /** Every active business memory in a tenant, for its admins. */
  listBusinessMemories?(tenantId: string): Promise<Memory[]>
  saveMemory?(m: Memory): Promise<void>
  updateMemory?(tenantId: string, id: string, patch: { text?: string; status?: 'active'; pinned?: boolean; seal?: string }): Promise<Memory | null>
  deleteMemory?(tenantId: string, id: string): Promise<Memory | null>
  /** These memories were given to a reply: count it. */
  usedMemories?(tenantId: string, ids: string[]): Promise<void>

  /** Reports (createAssistant `reports`). Optional: without these, reports are off. Only the person's own. */
  saveReport?(r: Report): Promise<void>
  getReport?(tenantId: string, userId: string, id: string): Promise<Report | null>
  /** Every version of a report (by its first version's id), oldest first. */
  reportVersions?(tenantId: string, userId: string, firstId: string): Promise<Report[]>

  /** Long runs (createAssistant's `runs`): a queue on the run log, so a reply outlives its request. Optional. */
  queue?: RunQueue
}

/** What a queued run carries, so any server can run it: who asked, which message, from which screen, on which models. */
export interface RunJob {
  identity: Identity; messageId: string; page?: Page; models: string[]
  /** What was set aside for it before it was queued (spend), so it is settled with that, never held again. */
  held?: number
  /** The mode it was asked in (createAssistant `modes`); checked again against the person's role when it runs. */
  mode?: string
  /** It runs on the tenant's own key: nothing was held. */
  ownKey?: boolean
  /** When it was queued (ISO). A run that waits longer than runs.maxWaitMs is not started. */
  queuedAt?: string
  /** Higher goes first: 10 for a person waiting, 0 for a reply the app started (teovo.start). Default 0. */
  priority?: number
  /** A reply that needs no model (the app's own answer, or a kept one): its parts, so any server can send it. */
  ready?: unknown
  /** Where the reply is kept once written, when it may be kept (cache). */
  cacheKey?: string
  /** The same key without the question (cache.similar). */
  cacheScope?: string
}
export interface ClaimedRun { id: string; threadId: string; tenantId: string; userId: string; attempts: number; job: RunJob; stopRequested: boolean }
export interface RunState { id: string; threadId: string; tenantId: string; userId: string; status: RunStatus; attempts: number; job?: RunJob; /** While running: until when its server holds it (ISO). */ leaseUntil?: string }
/** A batch of a reply's stream, as the panel reads it; seq counts batches from 0 within one try. */
export interface RunEvents { seq: number; chunks: unknown[] }

/**
 * The queue behind long runs, kept in tv_runs (status, lease, attempts, stop flag) and tv_run_events (the reply's
 * stream, so any server can send it). No locks are needed: every claim raises `attempts`, and a claim only succeeds
 * on the attempts it saw, so exactly one server wins.
 */
export interface RunQueue {
  /** Make a queued run ready to take, with what any server needs to run it. */
  enqueue(id: string, job: RunJob): Promise<void>
  /** Runs waiting for a server: queued, or running on one whose lease ran out (it stopped or crashed). Oldest first. */
  waiting(limit: number): Promise<string[]>
  /** Take a run if it is still waiting; attempts go up by one. Null when another server got it first, or it ended. */
  claim(id: string, worker: string, leaseMs: number): Promise<ClaimedRun | null>
  /**
   * Take the next waiting run, the highest priority first, then the oldest; one statement, so many servers each get a
   * different one (Postgres: FOR UPDATE SKIP LOCKED). Optional: without it, servers try `waiting` one by one.
   */
  claimNext?(worker: string, leaseMs: number): Promise<ClaimedRun | null>
  /** Keep holding a run. Null when this worker no longer holds it (its lease ran out and another server took it). */
  renew(id: string, worker: string, leaseMs: number): Promise<{ stop: boolean } | null>
  /** Give a run back unfinished (a server shutting down): another server can take it at once, and the try doesn't count. */
  release(id: string, worker: string): Promise<void>
  /**
   * Ask a run to stop, from any server; one still queued is stopped at once. False when it isn't this tenant's (and
   * person's, when given) or already ended.
   */
  requestStop(tenantId: string, runId: string, userId?: string): Promise<boolean>
  state(id: string): Promise<RunState | null>
  /** This thread's queued or running run, if any. */
  active(threadId: string): Promise<string | null>
  addEvents(runId: string, attempt: number, seq: number, chunks: unknown[]): Promise<void>
  /** A try's batches after `afterSeq` (-1 for all), in order. */
  events(runId: string, attempt: number, afterSeq: number): Promise<RunEvents[]>
}

export type CardEventKind = 'proposed' | 'confirmed' | 'skipped' | 'undone' | 'expired'
export interface CardEvent { cardId: string; threadId: string; tenantId: string; userId: string; kind: string; title: string; event: CardEventKind; at?: string }
/** What one person saw on one screen: its pattern ('/orders/:no'), a hash of the record ('' for none), the labels. */
export interface SeenReport { tenantId: string; userId: string; screen: string; record: string; labels: string[] }
/** A label on a screen, with how many people saw it and on how many records. `hidden`: an admin keeps it from the model. */
export interface SeenControl { screen: string; label: string; people: number; records: number; firstAt: string; lastAt: string; hidden: boolean }
export interface Miss { tenantId: string; userId: string; threadId?: string; runId?: string; question: string; reason: string; at?: string }

/**
 * 'neurons' is Cloudflare Workers AI's own cost unit, reported by @teovo/server/workers-ai. 'cached_input_tokens' are
 * the input tokens the provider read from its cache (part of input_tokens, not on top of them; billed at a lower price).
 */
export type Unit = 'messages' | 'input_tokens' | 'cached_input_tokens' | 'output_tokens' | 'neurons'
export type Period = 'day' | 'month'
export type Totals = Partial<Record<Unit, number>>
export interface Budget { userId: string; unit: Unit; period: Period; limit: number }
export interface RunRecord {
  id: string; threadId: string; tenantId: string; userId: string; model?: string; promptVersion?: string
  /** The mode it answers in (createAssistant `modes`), if the app has any. */
  mode?: string
  /** The message it answers, cut to 300 characters. */
  question?: string
  /** A long run starts queued; queue.enqueue gives it its job, and only then can a server take it. */
  status?: 'queued'
}
/**
 * One step of a run in the log: a tool call, or a reply a done-check refused (type 'check': name is the check,
 * input holds the refused words, error the problem).
 */
export interface StepRecord {
  runId: string; seq: number; type: 'tool' | 'check' | 'limit'; toolCallId?: string; name: string
  input?: unknown; output?: unknown; truncated: boolean; error?: string; durationMs: number
  /** When the step ended (set by the storage). */
  at?: string
}
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'
export interface RunFilter { limit: number; before?: string; userId?: string; status?: RunStatus; rating?: 1 | -1 }
/** A run as the run viewer lists it. */
export interface RunSummary {
  id: string; threadId: string; tenantId: string; userId: string; model?: string; promptVersion?: string
  /** The mode it answered in (createAssistant `modes`), if the app has any. */
  mode?: string
  status: RunStatus; startedAt: string; finishedAt?: string; error?: string
  rating?: 1 | -1 | null; ratingNote?: string
  /** The message it answers (cut to 300 characters); older runs have none. */
  question?: string
  /** The conversation's title. */
  title?: string | null
  /** What the run used, summed by unit. */
  usage: Totals
}
export interface RunDetail extends RunSummary { steps: StepRecord[] }
export interface UsageRow { tenantId: string; userId: string; runId?: string; provider: string; model: string; unit: Unit; amount: number }

/** The UTC day or month a moment falls in, as the key usage is summed under ('2026-11-27' / '2026-11'). */
export const periodKey = (period: Period, at = new Date()) => at.toISOString().slice(0, period === 'day' ? 10 : 7)

export interface MemoryRun extends Omit<RunRecord, 'status'> {
  status: RunStatus; startedAt: Date; finishedAt?: Date; error?: string; rating?: 1 | -1 | null; ratingNote?: string
  job?: RunJob; worker?: string; leaseUntil?: number; attempts?: number; stopRequested?: boolean
}

const strip = ({ archived: _, pinnedAt: _p, pinned, ...t }: Thread & { archived?: boolean; pinnedAt?: string }): Thread => ({ ...t, ...(pinned ? { pinned: true } : {}) })

/** Pinned conversations first (newest pin first), then by latest activity. */
const pinnedFirst = (a: Thread & { pinnedAt?: string }, b: Thread & { pinnedAt?: string }) =>
  Number(!!b.pinned) - Number(!!a.pinned) || (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '') || (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt)

export function memoryStorage() {
  const trail = memoryTrail()
  const threads = new Map<string, Thread & { archived?: boolean }>()
  const messages = new Map<string, UIMessage[]>()
  const cards = new Map<string, StoredCard>()
  const runs = new Map<string, MemoryRun>()
  const steps: StepRecord[] = []
  const usageRows: (UsageRow & { at: Date })[] = []
  const budgetRows: (Budget & { tenantId: string })[] = []
  const settings = new Map<string, TenantSettings>()
  const tenantKeys = new Map<string, string>()
  const cardEvents: CardEvent[] = []
  const misses: Miss[] = []
  const events = new Map<string, RunEvents[]>()   // `${runId}:${attempt}`
  const memories = new Map<string, Memory>()
  const reports = new Map<string, Report>()
  const seen = new Map<string, SeenReport & { label: string; firstAt: string; lastAt: string }>()   // tenant, screen, label, user, record
  const hiddenControls = new Set<string>()   // tenant, screen, label
  const sum = (rows: typeof usageRows) => {
    const t: Totals = {}
    for (const r of rows) t[r.unit] = (t[r.unit] ?? 0) + r.amount
    return t
  }
  const summary = (r: MemoryRun): RunSummary => ({
    id: r.id, threadId: r.threadId, tenantId: r.tenantId, userId: r.userId, status: r.status, startedAt: r.startedAt.toISOString(),
    ...(r.model ? { model: r.model } : {}), ...(r.promptVersion ? { promptVersion: r.promptVersion } : {}), ...(r.mode ? { mode: r.mode } : {}), ...(r.question ? { question: r.question } : {}),
    ...(r.finishedAt ? { finishedAt: r.finishedAt.toISOString() } : {}), ...(r.error ? { error: r.error } : {}),
    ...(r.rating !== undefined ? { rating: r.rating } : {}), ...(r.ratingNote ? { ratingNote: r.ratingNote } : {}),
    title: threads.get(r.threadId)?.title ?? null,
    usage: sum(usageRows.filter((u) => u.runId === r.id)),
  })
  const storage: Storage & { queue: RunQueue; events: typeof events; threads: typeof threads; messages: typeof messages; cards: typeof cards; runs: typeof runs; steps: typeof steps; usageRows: typeof usageRows; budgetRows: typeof budgetRows; settings: typeof settings; cardEvents: typeof cardEvents; misses: typeof misses; memories: typeof memories; reports: typeof reports; auditEntries: AuditEntry[] } = {
    events, threads, messages, cards, runs, steps, usageRows, budgetRows, settings, cardEvents, misses, memories, reports,
    async addCardEvent(e) { cardEvents.push({ ...e, at: e.at ?? new Date().toISOString() }) },
    async listCardEvents(tenantId, o) {
      // Newest first; events in the same millisecond keep the order they happened in (as Postgres does by id).
      return cardEvents.map((e, i) => ({ e, i })).filter(({ e }) => e.tenantId === tenantId && (!o.userId || e.userId === o.userId) && (!o.before || e.at! < o.before))
        .sort((a, b) => b.e.at!.localeCompare(a.e.at!) || b.i - a.i).slice(0, o.limit).map(({ e }) => ({ ...e }))
    },
    async dashboardRows(tenantId, since, limit) {
      const runList = [...runs.values()].filter((r) => r.tenantId === tenantId && r.startedAt.toISOString() >= since)
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      const use = usageRows.filter((u) => u.tenantId === tenantId && u.at.toISOString() >= since).reverse()
      return {
        runs: runList.slice(0, limit).map((r) => ({ id: r.id, userId: r.userId, status: r.status, startedAt: r.startedAt.toISOString(), ...(r.question ? { question: r.question } : {}), ...(r.rating ? { rating: r.rating } : {}), ...(r.ratingNote ? { ratingNote: r.ratingNote } : {}) })),
        usage: use.slice(0, limit * 10).map((u) => ({ model: u.model, unit: u.unit, amount: u.amount, at: u.at.toISOString() })),
        cardEvents: cardEvents.filter((e) => e.tenantId === tenantId && e.at! >= since).map((e) => ({ event: e.event })),
        misses: misses.filter((m) => m.tenantId === tenantId && m.at! >= since).reverse().slice(0, 50),
        truncated: runList.length > limit || use.length > limit * 10,
      }
    },
    async addMiss(m) { misses.push({ ...m, at: m.at ?? new Date().toISOString() }) },
    async addSeenControls(r) {
      const now = new Date().toISOString()
      for (const label of r.labels) {
        const k = JSON.stringify([r.tenantId, r.screen, label, r.userId, r.record])
        const was = seen.get(k)
        seen.set(k, { ...r, labels: [], label, firstAt: was?.firstAt ?? now, lastAt: now })
      }
    },
    async listSeenControls(tenantId) {
      const out = new Map<string, SeenControl & { who: Set<string>; recs: Set<string> }>()
      for (const x of seen.values()) {
        if (x.tenantId !== tenantId) continue
        const k = JSON.stringify([x.screen, x.label])
        const c = out.get(k) ?? { screen: x.screen, label: x.label, people: 0, records: 0, firstAt: x.firstAt, lastAt: x.lastAt, hidden: hiddenControls.has(JSON.stringify([tenantId, x.screen, x.label])), who: new Set<string>(), recs: new Set<string>() }
        c.who.add(x.userId); if (x.record) c.recs.add(x.record)
        if (x.firstAt < c.firstAt) c.firstAt = x.firstAt
        if (x.lastAt > c.lastAt) c.lastAt = x.lastAt
        out.set(k, c)
      }
      return [...out.values()].map(({ who, recs, ...c }) => ({ ...c, people: who.size, records: recs.size }))
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 500)
    },
    async hideSeenControl(tenantId, { screen, label, hidden }) {
      const k = JSON.stringify([tenantId, screen, label])
      if (hidden) hiddenControls.add(k); else hiddenControls.delete(k)
    },
    async listMisses(tenantId, o) {
      return misses.map((m, i) => ({ m, i })).filter(({ m }) => m.tenantId === tenantId && (!o.before || m.at! < o.before))
        .sort((a, b) => b.m.at!.localeCompare(a.m.at!) || b.i - a.i).slice(0, o.limit).map(({ m }) => ({ ...m }))
    },
    async wipe(tenantId, userId) {
      const mine = (x: { tenantId: string; userId: string }) => x.tenantId === tenantId && (userId === undefined || x.userId === userId)
      let n = 0
      for (const [id, t] of threads) {
        if (!mine(t)) continue
        threads.delete(id); messages.delete(id); n++
        for (const [cid, c] of cards) if (c.threadId === id) cards.delete(cid)
      }
      for (const [id, r] of runs) if (mine(r)) { runs.delete(id); for (const k of events.keys()) if (k.startsWith(`${id}:`)) events.delete(k); for (let i = steps.length - 1; i >= 0; i--) if (steps[i]!.runId === id) steps.splice(i, 1) }
      // Usage rows are this store's daily totals too, so they stay (limits keep counting), as in Postgres.
      for (let i = cardEvents.length - 1; i >= 0; i--) if (mine(cardEvents[i]!)) cardEvents.splice(i, 1)
      for (let i = misses.length - 1; i >= 0; i--) if (mine(misses[i]!)) misses.splice(i, 1)
      for (const [id, m] of memories) if (mine(m)) memories.delete(id)
      for (const [id, r] of reports) if (mine(r)) reports.delete(id)
      for (const [k, x] of seen) if (mine(x)) seen.delete(k)
      return { threads: n }
    },
    async listMemories(tenantId, userId) {
      return [...memories.values()].filter((m) => m.tenantId === tenantId && (m.userId === userId || (m.business && m.status === 'active')))
        .sort((a, b) => b.createdAt!.localeCompare(a.createdAt!)).map((m) => ({ ...m }))
    },
    async listBusinessMemories(tenantId) {
      return [...memories.values()].filter((m) => m.tenantId === tenantId && m.business && m.status === 'active').sort((a, b) => b.createdAt!.localeCompare(a.createdAt!)).map((m) => ({ ...m }))
    },
    async saveMemory(m) { const at = new Date().toISOString(); memories.set(m.id, { uses: 0, ...m, createdAt: m.createdAt ?? at, updatedAt: at }) },
    async updateMemory(tenantId, id, patch) {
      const m = memories.get(id)
      if (!m || m.tenantId !== tenantId) return null
      Object.assign(m, { ...(patch.text !== undefined ? { text: patch.text } : {}), ...(patch.status ? { status: patch.status } : {}), ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}), ...(patch.seal !== undefined ? { seal: patch.seal } : {}), updatedAt: new Date().toISOString() })
      return { ...m }
    },
    async deleteMemory(tenantId, id) {
      const m = memories.get(id)
      if (!m || m.tenantId !== tenantId) return null
      memories.delete(id)
      return m
    },
    async saveReport(r) { reports.set(r.id, structuredClone({ ...r, createdAt: r.createdAt ?? new Date().toISOString() })) },
    async getReport(tenantId, userId, id) { const r = reports.get(id); return r && r.tenantId === tenantId && r.userId === userId ? structuredClone(r) : null },
    async reportVersions(tenantId, userId, firstId) {
      return [...reports.values()].filter((r) => r.tenantId === tenantId && r.userId === userId && r.firstId === firstId).sort((a, b) => a.version - b.version).map((r) => structuredClone(r))
    },
    async usedMemories(tenantId, ids) {
      const at = new Date().toISOString()
      for (const id of ids) { const m = memories.get(id); if (m && m.tenantId === tenantId) { m.uses = (m.uses ?? 0) + 1; m.lastUsedAt = at } }
    },
    async tenantSettings(tenantId) { const s = settings.get(tenantId); return s ? structuredClone(s) : null },
    async saveTenantSettings(tenantId, s) { settings.set(tenantId, structuredClone(s)) },
    async tenantKey(tenantId) { return tenantKeys.get(tenantId) ?? null },
    async setTenantKey(tenantId, sealed) { if (sealed) tenantKeys.set(tenantId, sealed); else tenantKeys.delete(tenantId) },
    async getThread(tenantId, userId, id) {
      const t = threads.get(id)
      return t && t.tenantId === tenantId && t.userId === userId && !t.archived ? strip(t) : null
    },
    async listThreads(tenantId, userId, limit) {
      return [...threads.values()].filter((t) => t.tenantId === tenantId && t.userId === userId && !t.archived)
        .sort(pinnedFirst).slice(0, limit).map(strip)
    },
    async updateThread(tenantId, userId, id, patch) {
      const t = threads.get(id)
      if (!t || t.tenantId !== tenantId || t.userId !== userId || t.archived) return false
      if (patch.title !== undefined) t.title = patch.title
      if (patch.pinned !== undefined) { t.pinned = patch.pinned; (t as { pinnedAt?: string }).pinnedAt = patch.pinned ? new Date().toISOString() : undefined }
      return true
    },
    async searchThreads(tenantId, userId, query, limit) {
      const q = query.toLowerCase()
      const words = (id: string) => (messages.get(id) ?? []).flatMap((m) => m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text.toLowerCase()))
      const mine = [...threads.values()].filter((t) => t.tenantId === tenantId && t.userId === userId && !t.archived)
        .sort(pinnedFirst).map(strip)
      return mine.filter((t) => t.title?.toLowerCase().includes(q) || words(t.id).some((w) => w.includes(q))).slice(0, limit)
    },
    async setThreadTitle(id, title) { const t = threads.get(id); if (t) t.title = title },
    async setThreadSummary(id, summary) { const t = threads.get(id); if (t) t.summary = { ...summary } },
    async archiveThread(tenantId, userId, id) {
      const t = threads.get(id)
      if (!t || t.tenantId !== tenantId || t.userId !== userId || t.archived) return false
      t.archived = true
      return true
    },
    async createThread(tenantId, userId) {
      const t = { id: crypto.randomUUID(), tenantId, userId, title: null, createdAt: new Date().toISOString() }
      threads.set(t.id, t)
      return t
    },
    async listMessages(id) { return structuredClone(messages.get(id) ?? []) },
    async saveMessages(id, list) {
      const byId = new Map((messages.get(id) ?? []).map((m) => [m.id, m]))
      for (const m of list) byId.set(m.id, structuredClone(m))
      messages.set(id, [...byId.values()])
      const t = threads.get(id)
      if (t) t.updatedAt = new Date().toISOString()
    },
    async removeMessagesFrom(id, messageId) {
      const list = messages.get(id) ?? []
      const at = list.findIndex((m) => m.id === messageId)
      if (at >= 0) messages.set(id, list.slice(0, at))
    },
    async saveCard(card) { if (!cards.has(card.id)) cards.set(card.id, structuredClone({ createdAt: new Date().toISOString(), ...card })) },
    async getCard(tenantId, userId, id) {
      const c = cards.get(id)
      const t = c && threads.get(c.threadId)
      return c && t && t.tenantId === tenantId && t.userId === userId ? structuredClone(c) : null
    },
    async getTenantCard(tenantId, id) {
      const c = cards.get(id)
      return c && threads.get(c.threadId)?.tenantId === tenantId ? structuredClone(c) : null
    },
    async listWaitingCards(tenantId, limit) {
      return [...cards.values()].filter((c) => c.status === 'waiting_for_approval' && threads.get(c.threadId)?.tenantId === tenantId)
        .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? '')).slice(0, limit)
        .map((c) => ({ ...structuredClone(c), requestedBy: c.decidedBy ?? threads.get(c.threadId)!.userId }))
    },
    async listCards(threadId) { return [...cards.values()].filter((c) => c.threadId === threadId).map((c) => structuredClone(c)) },
    async updateCard(id, from, patch) {
      const c = cards.get(id)
      if (!c || !from.includes(c.status)) return null
      Object.assign(c, structuredClone(patch))
      return structuredClone(c)
    },
    async startRun(run) { runs.set(run.id, { ...structuredClone(run), status: run.status ?? 'running', startedAt: new Date(), attempts: 0 }) },
    async finishRun(id, end) {
      const r = runs.get(id)
      if (r) Object.assign(r, { status: end.status, error: end.error, finishedAt: new Date(), ...(end.model ? { model: end.model } : {}) })
    },
    async saveStep(step) { steps.push(structuredClone({ ...step, at: new Date().toISOString() })) },
    async listRuns(tenantId, f) {
      return [...runs.values()]
        .filter((r) => r.tenantId === tenantId && (!f.userId || r.userId === f.userId) && (!f.status || r.status === f.status) && (!f.rating || r.rating === f.rating) && (!f.before || r.startedAt.toISOString() < f.before))
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).slice(0, f.limit).map(summary)
    },
    async getRun(tenantId, id) {
      const r = runs.get(id)
      if (!r || r.tenantId !== tenantId) return null
      return { ...summary(r), steps: steps.filter((s) => s.runId === id).sort((a, b) => a.seq - b.seq).map((s) => structuredClone(s)) }
    },
    async rateRun(tenantId, userId, runId, rating, note) {
      const r = runs.get(runId)
      if (!r || r.tenantId !== tenantId || r.userId !== userId) return false
      r.rating = rating
      r.ratingNote = note
      return true
    },
    async runningRuns(tenantId, userId, since) {
      return [...runs.values()].filter((r) => r.tenantId === tenantId && r.userId === userId && (r.status === 'running' || r.status === 'queued') && r.startedAt > since).length
    },
    async threadRun(threadId, since) {
      return [...runs.values()].filter((r) => r.threadId === threadId && (r.status === 'running' || r.status === 'queued') && r.startedAt > since)
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]?.id ?? null
    },
    queue: {
      async enqueue(id, job) { const r = runs.get(id); if (r) r.job = structuredClone(job) },
      async claimNext(worker, leaseMs) {
        const now = Date.now()
        const next = [...runs.values()].filter((r) => r.job && (r.status === 'queued' || (r.status === 'running' && (r.leaseUntil ?? 0) < now)))
          .sort((a, b) => (b.job!.priority ?? 0) - (a.job!.priority ?? 0) || a.startedAt.getTime() - b.startedAt.getTime())[0]
        return next ? this.claim(next.id, worker, leaseMs) : null
      },
      async waiting(limit) {
        const now = Date.now()
        return [...runs.values()].filter((r) => r.job && (r.status === 'queued' || (r.status === 'running' && (r.leaseUntil ?? 0) < now)))
          .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).slice(0, limit).map((r) => r.id)
      },
      async claim(id, worker, leaseMs) {
        const r = runs.get(id)
        const now = Date.now()
        if (!r?.job || !(r.status === 'queued' || (r.status === 'running' && (r.leaseUntil ?? 0) < now))) return null
        Object.assign(r, { status: 'running', worker, leaseUntil: now + leaseMs, attempts: (r.attempts ?? 0) + 1 })
        return { id, threadId: r.threadId, tenantId: r.tenantId, userId: r.userId, attempts: r.attempts!, job: structuredClone(r.job), stopRequested: Boolean(r.stopRequested) }
      },
      async renew(id, worker, leaseMs) {
        const r = runs.get(id)
        if (!r || r.status !== 'running' || r.worker !== worker) return null
        r.leaseUntil = Date.now() + leaseMs
        return { stop: Boolean(r.stopRequested) }
      },
      async release(id, worker) {
        const r = runs.get(id)
        // As the Postgres and Supabase queues: attempts stay, so the next try finds this one's steps and writes its own.
        if (r && r.status === 'running' && r.worker === worker) Object.assign(r, { leaseUntil: 0, worker: undefined })
      },
      async requestStop(tenantId, id, userId) {
        const r = runs.get(id)
        if (!r || r.tenantId !== tenantId || (userId !== undefined && r.userId !== userId) || !(r.status === 'queued' || r.status === 'running')) return false
        r.stopRequested = true
        if (r.status === 'queued') Object.assign(r, { status: 'stopped', finishedAt: new Date() })
        return true
      },
      async state(id) {
        const r = runs.get(id)
        return r ? { id, threadId: r.threadId, tenantId: r.tenantId, userId: r.userId, status: r.status, attempts: r.attempts ?? 0, ...(r.job ? { job: structuredClone(r.job) } : {}), ...(r.status === 'running' && r.leaseUntil ? { leaseUntil: new Date(r.leaseUntil).toISOString() } : {}) } : null
      },
      async active(threadId) {
        return [...runs.values()].filter((r) => r.threadId === threadId && (r.status === 'queued' || r.status === 'running'))
          .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]?.id ?? null
      },
      async addEvents(runId, attempt, seq, chunks) {
        const k = `${runId}:${attempt}`
        const list = events.get(k) ?? []
        if (!list.some((e) => e.seq === seq)) list.push({ seq, chunks: structuredClone(chunks) })
        events.set(k, list.sort((a, b) => a.seq - b.seq))
      },
      async events(runId, attempt, after) {
        return (events.get(`${runId}:${attempt}`) ?? []).filter((e) => e.seq > after).map((e) => structuredClone(e))
      },
    },
    async addUsage(rows) { for (const r of rows) usageRows.push({ ...r, at: new Date() }) },
    async usage(tenantId, userId, period) {
      const key = periodKey(period)
      const now = usageRows.filter((r) => r.tenantId === tenantId && periodKey(period, r.at) === key)
      return { user: sum(now.filter((r) => r.userId === userId)), tenant: sum(now) }
    },
    async budgets(tenantId, userId) {
      return budgetRows.filter((b) => b.tenantId === tenantId && (b.userId === '' || b.userId === userId)).map(({ tenantId: _, ...b }) => b)
    },
    auditEntries: trail.entries,
    lastAudit: trail.lastAudit, appendAudit: trail.appendAudit, listAudit: trail.listAudit, auditRange: trail.auditRange, eraseAudit: trail.eraseAudit,
  }
  return storage
}
