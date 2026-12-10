// The audit trail: who did what, when, from where, to which record, with what change. Every change the assistant
// makes and every admin action is one entry. Entries are chained by hash per tenant (each entry's hash covers the one
// before it), so an entry edited, removed or slipped in later breaks the chain and `verifyTrail` says where. The
// tables refuse updates and deletes (see @teovo/db); a person's wipe removes what entries say about them (summary and
// details) but keeps that something happened, and the chain still checks out because it covers a hash of the content.

/** What happened. Card entries follow a change; the rest are admin and security actions. */
export type AuditAction =
  | 'card.proposed' | 'card.confirmed' | 'card.applied_at_once' | 'card.skipped' | 'card.undone' | 'card.expired' | 'card.refused'
  | 'card.approval_requested' | 'card.approved' | 'card.rejected'
  | 'settings.changed' | 'switches.changed' | 'model_key.set' | 'model_key.removed'
  | 'data.wiped' | 'runs.viewed' | 'run.exported' | 'audit.viewed' | 'dashboard.viewed'
  | 'access.denied'
  | 'memory.kept' | 'memory.dropped' | 'memory.changed' | 'memory.deleted' | 'memory.pinned' | 'memory.unpinned' | 'memory.added'
  | 'screen-map.hidden' | 'screen-map.shown'

export interface AuditActor {
  /** The person's id; 'app' for replies the app started and server calls; 'system' for Teovo itself. */
  userId: string
  role?: string
  kind: 'user' | 'app' | 'system'
}

/** One entry as the app writes it; seq, at and the hashes are filled in when it is added. */
export interface AuditInput {
  tenantId: string
  actor: AuditActor
  action: AuditAction
  /** The record it is about, e.g. { type: 'card', id } or { type: 'settings', id: tenantId }. */
  target?: { type: string; id: string }
  threadId?: string
  runId?: string
  /** One line for people, e.g. 'Payment ₹200 for order #147'. Erased on a wipe of the actor's data. */
  summary: string
  /** The change itself (before, after, the fields that changed), redacted like the run log. Erased on a wipe. */
  details?: Record<string, unknown>
  /** Where it came from: the address (when known) and the browser. */
  request?: { ip?: string; userAgent?: string }
}

export interface AuditEntry extends AuditInput {
  /** 1, 2, 3… per tenant, with no gaps. */
  seq: number
  at: string
  /** sha256 of the summary and details as written; kept when they are erased, so the chain still checks. */
  contentHash: string
  prevHash: string | null
  hash: string
  /** Set when the summary and details were erased on request. */
  erasedAt?: string
}

/** Where entries are kept. Optional on Storage; without it nothing is recorded beyond the older card events. */
export interface TrailStore {
  /** The tenant's last entry's seq and hash, or null for none. */
  lastAudit(tenantId: string): Promise<{ seq: number; hash: string } | null>
  /** Add an entry. Return false when an entry with that seq already exists (someone else added one first). */
  appendAudit(e: AuditEntry): Promise<boolean>
  /** Newest first. */
  listAudit(tenantId: string, opts: { limit: number; beforeSeq?: number; actorId?: string; action?: string }): Promise<AuditEntry[]>
  /** Oldest first, from `fromSeq`, for checking the chain. */
  auditRange(tenantId: string, fromSeq: number, limit: number): Promise<AuditEntry[]>
  /** Erase summary and details of entries this person made (or, with no actorId, the whole tenant's). Returns how many. */
  eraseAudit(tenantId: string, actorId?: string): Promise<number>
}

const enc = new TextEncoder()
async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** JSON with keys sorted, so the same entry always hashes the same. */
export function canonical(value: unknown): string {
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, canon((v as Record<string, unknown>)[k])]))
    : v === undefined ? null : v)
  return JSON.stringify(canon(value))
}

export const contentHashOf = (e: Pick<AuditInput, 'summary' | 'details'>) => sha256(canonical({ summary: e.summary, details: e.details ?? null }))

/** The hash of an entry: everything except summary and details, which it covers through contentHash. */
export function entryHash(e: Omit<AuditEntry, 'hash' | 'erasedAt'>): Promise<string> {
  return sha256(canonical({
    tenantId: e.tenantId, seq: e.seq, at: e.at, actor: e.actor, action: e.action, target: e.target ?? null,
    threadId: e.threadId ?? null, runId: e.runId ?? null, request: e.request ?? null, contentHash: e.contentHash, prevHash: e.prevHash,
  }))
}

/**
 * Add an entry at the end of the tenant's chain. Two servers adding at once both read the same last entry; the second
 * insert is refused (seq taken) and tries again on the new end.
 */
export async function appendTrail(store: TrailStore, input: AuditInput, now: () => Date = () => new Date()): Promise<AuditEntry> {
  const contentHash = await contentHashOf(input)
  for (let attempt = 0; attempt < 8; attempt++) {
    const last = await store.lastAudit(input.tenantId)
    const base = { ...input, seq: (last?.seq ?? 0) + 1, at: now().toISOString(), contentHash, prevHash: last?.hash ?? null }
    const entry: AuditEntry = { ...base, hash: await entryHash(base) }
    if (await store.appendAudit(entry)) return entry
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 20 * (attempt + 1)))
  }
  throw new Error('Could not add to the audit trail: too many at once. Try again.')
}

export interface TrailCheck {
  ok: boolean
  /** How many entries were checked. */
  checked: number
  /**
   * The first entry kept. Above 1 when older entries were removed on purpose (prune --audit-days): the chain is
   * checked from there, and the entries before it can't be checked any more.
   */
  startsAt?: number
  /** The first entry that doesn't fit, and why. */
  broken?: { seq: number; reason: string }
}

/**
 * Check a tenant's chain: every hash, every link, no gaps, and content not erased matches its hash. When the oldest
 * entries were pruned, it is checked from the first one kept (`startsAt` says which).
 */
export async function verifyTrail(store: TrailStore, tenantId: string, page = 500): Promise<TrailCheck> {
  let prev: AuditEntry | null = null
  let checked = 0
  let startsAt: number | undefined
  for (let from = 1; ; ) {
    const rows = await store.auditRange(tenantId, from, page)
    for (const e of rows) {
      checked++
      startsAt ??= e.seq
      const expectSeq = prev ? prev.seq + 1 : e.seq
      if (e.seq !== expectSeq) return { ok: false, checked, broken: { seq: e.seq, reason: `entry ${expectSeq} is missing` } }
      // The first entry kept links to one pruned before it: only its own hash can be checked.
      if (prev ? e.prevHash !== prev.hash : (e.seq === 1 && e.prevHash !== null)) return { ok: false, checked, broken: { seq: e.seq, reason: 'it does not follow the entry before it' } }
      const { hash, erasedAt: _e, ...rest } = e
      if ((await entryHash(rest)) !== hash) return { ok: false, checked, broken: { seq: e.seq, reason: 'it was changed after it was written' } }
      if (!e.erasedAt && (await contentHashOf(e)) !== e.contentHash) return { ok: false, checked, broken: { seq: e.seq, reason: 'its summary or details were changed' } }
      prev = e
    }
    if (rows.length < page) return { ok: true, checked, ...(startsAt && startsAt > 1 ? { startsAt } : {}) }
    from = rows[rows.length - 1]!.seq + 1
  }
}

/** A trail kept in memory, for tests and examples. */
export function memoryTrail(): TrailStore & { entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async lastAudit(tenantId) {
      const mine = entries.filter((e) => e.tenantId === tenantId)
      const last = mine[mine.length - 1]
      return last ? { seq: last.seq, hash: last.hash } : null
    },
    async appendAudit(e) {
      if (entries.some((x) => x.tenantId === e.tenantId && x.seq === e.seq)) return false
      entries.push(structuredClone(e))
      return true
    },
    async listAudit(tenantId, o) {
      return entries.filter((e) => e.tenantId === tenantId && (o.beforeSeq === undefined || e.seq < o.beforeSeq) &&
        (!o.actorId || e.actor.userId === o.actorId) && (!o.action || e.action === o.action)).reverse().slice(0, o.limit).map((e) => structuredClone(e))
    },
    async auditRange(tenantId, fromSeq, limit) {
      return entries.filter((e) => e.tenantId === tenantId && e.seq >= fromSeq).slice(0, limit).map((e) => structuredClone(e))
    },
    async eraseAudit(tenantId, actorId) {
      let n = 0
      for (const e of entries) {
        if (e.tenantId === tenantId && (actorId === undefined || e.actor.userId === actorId) && !e.erasedAt) { e.summary = ''; delete e.details; e.erasedAt = new Date().toISOString(); n++ }
      }
      return n
    },
  }
}
