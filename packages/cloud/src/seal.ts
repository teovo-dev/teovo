import type { UIMessage } from 'ai'
import { canonical, type CardPatch, type ClaimedRun, type Memory, type RunJob, type RunQueue, type Storage, type StoredCard, type TenantSettings } from '@teovo/server'

// A store the app doesn't run itself must not be able to change what the app then acts on. The app signs, with a
// secret only it holds, what its server acts on straight from the store:
//
//   - a card: what `apply` gets (kind, payload), what the user was shown, and after Confirm what `undo` gets
//   - a queued reply's job: who a worker runs it as
//   - a tenant's settings: its notes for the model, the tools it switched off, how far its changes may go
//   - each message of a conversation: what the model reads as its own history
//   - a card's state: its status and who decided it (who asked for an approval), so nobody approves their own
//   - each memory: what every later reply is told to keep in mind
//
// A signature is kept inside a JSON field the store already has, or in the `seal` column of cards and memories
// (migrations 0038 and 0039). A value whose signature
// doesn't check is refused (SealError), never used. What this can't stop: the store handing back an older value that
// was truly signed, or none at all, or leaving messages or memories out. Summaries (already given to the model as
// outside text) and usage are not signed.

const SEAL = '~seal'
const enc = new TextEncoder()

/** The store gave back something the app's secret didn't sign: it was changed outside the app, or written without the secret. */
export class SealError extends Error {
  constructor(what: string) { super(`teovo cloud: ${what} in the store was not signed by this app's secret; it is refused`); this.name = 'SealError' }
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((x) => parseInt(x, 16)))
/** As the store will hand it back: through JSON, so a Date is its text and a left-out field is gone. */
const text = (body: unknown) => enc.encode(canonical(JSON.parse(JSON.stringify(body))))
/** Stores drop empty values (null, '', 0, false) from optional fields; count them all as "none". */
const n = (v: unknown) => v || null
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

function signer(secret: string | readonly string[]) {
  const list = typeof secret === 'string' ? [secret] : [...secret]
  if (!list.length || list.some((s) => typeof s !== 'string' || s.length < 32)) throw new Error('teovo cloud: secret must be at least 32 characters (each one, when rotating)')
  const keys = list.map((s) => crypto.subtle.importKey('raw', enc.encode(s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']))
  return {
    /** Signed with the first secret. */
    sign: async (body: unknown) => hex(await crypto.subtle.sign('HMAC', await keys[0]!, text(body))),
    /** True when any of the secrets signed it. */
    check: async (body: unknown, mac: unknown) => {
      if (typeof mac !== 'string' || !/^[0-9a-f]{64}$/.test(mac)) return false
      for (const k of keys) if (await crypto.subtle.verify('HMAC', await k, unhex(mac), text(body))) return true
      return false
    },
  }
}

const cardBody = (c: StoredCard, payload: unknown, first: { v0?: unknown; s0?: unknown; b0?: unknown }) =>
  ['card', c.id, c.threadId, c.runId, c.kind, c.title, n(c.before), n(c.after), payload ?? null, n(c.untrustedSources), n(c.fields), n(c.items), c.version ?? null, n(c.lines), n(c.source), n(first.v0), first.s0 ?? null, n(first.b0)]
/** A card's state after a change of status. `who` is who decided, when that change set it; otherwise it stays as it was. */
const stateBody = (id: string, status: unknown, setsWho: boolean, who: unknown) => ['state', id, status, setsWho ? n(who) : '~kept']
const memoryBody = (m: Memory) => ['memory', m.id, m.tenantId, m.userId, m.business, m.text, m.status, m.createdBy, n(m.createdRole), m.outside?.length ? m.outside : null, n(m.threadId), m.pinned === true]
/** What a decision added: the undo data, and (when the decision set them) the record's fingerprint and whether it can be undone. */
const decisionBody = (id: string, d: { u?: unknown; v?: unknown; r?: unknown }) => ['decision', id, d.u ?? null, 'v' in d, n(d.v), 'r' in d, d.r ?? null]
const messageBody = (threadId: string, m: UIMessage, metadata: Record<string, unknown>) => ['message', threadId, m.id, m.role, m.parts, Object.keys(metadata).length ? metadata : null]
const settingsBody = (tenantId: string, s: Record<string, unknown>) => ['settings', tenantId, Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(isObject(v) && !Object.keys(v).length)))]

/**
 * Wrap a storage so the app's secret signs cards, queued jobs and tenant settings on the way in and checks them on
 * the way out. `cloudStorage` does this itself; use it directly to get the same guard on any other storage.
 * `secret`: at least 32 characters, kept in the app and never sent. A list rotates: the first signs, any may check.
 * Data written without it (before it was turned on, or with a secret no longer listed) is refused.
 */
export function sealedStorage<S extends Storage>(storage: S, secret: string | readonly string[]): S {
  const { sign, check } = signer(secret)

  async function open<C extends StoredCard>(card: C): Promise<C> {
    const w = card.payload
    if (!isObject(w) || !(SEAL in w) || !(await check(cardBody(card, w.p, w), w[SEAL]))) throw new SealError(`card ${card.id}`)
    const out: C = { ...card, payload: w.p }
    // Its status and who decided: as the last change of status signed them, or as the card was made.
    const state = typeof card.seal === 'string' ? card.seal.split(':') : null
    if (state ? !(await check(stateBody(card.id, card.status, state[0] === 'w', card.decidedBy), state[1])) : card.status !== w.s0 || n(card.decidedBy) !== n(w.b0)) throw new SealError(`card ${card.id}'s status`)
    delete out.seal
    const d = card.undo
    if (isObject(d) && SEAL in d) {
      // Decided: the undo data, and what the decision set, must be what the app wrote then.
      if (!(await check(decisionBody(card.id, d), d[SEAL]))) throw new SealError(`card ${card.id}'s undo`)
      if (n(card.recordVersion) !== ('v' in d ? n(d.v) : n(w.v0)) || ('r' in d && (card.reversible ?? null) !== (d.r ?? null))) throw new SealError(`card ${card.id}'s state`)
      if (d.u === null || d.u === undefined) delete out.undo
      else out.undo = d.u
    } else if ((d !== undefined && d !== null) || card.reversible === true || n(card.recordVersion) !== n(w.v0)) {
      // Not decided by this app: there can be no undo data, and the record's fingerprint is the one the card was made with.
      throw new SealError(`card ${card.id}'s state`)
    }
    return out
  }

  const known = new Map<string, { m: Memory; until: number }>()
  async function openMemory(m: Memory): Promise<Memory> {
    if (!(await check(memoryBody(m), m.seal))) throw new SealError(`memory ${m.id}`)
    const { seal: _, ...rest } = m
    if (known.size > 5000) known.clear()
    known.set(m.id, { m: rest, until: Date.now() + 300_000 })
    return rest
  }

  async function openJob(id: string, job: RunJob): Promise<RunJob> {
    const { [SEAL]: mac, ...rest } = job as RunJob & { [SEAL]?: unknown }
    if (!(await check(['job', id, rest], mac))) throw new SealError(`run ${id}'s job`)
    return rest
  }
  /** A claimed run whose job doesn't check is ended and not handed to a worker. */
  async function claimed(c: ClaimedRun | null): Promise<ClaimedRun | null> {
    if (!c) return null
    try {
      const job = await openJob(c.id, c.job)
      if (job.identity?.tenantId !== c.tenantId || job.identity?.userId !== c.userId) throw new SealError(`run ${c.id}'s owner`)
      return { ...c, job }
    } catch {
      await storage.finishRun(c.id, { status: 'failed', error: 'The queued reply was changed in the store.' }).catch(() => {})
      return null
    }
  }

  const q = storage.queue
  const queue: RunQueue | undefined = q && {
    ...q,
    enqueue: async (id, job) => q.enqueue(id, { ...job, [SEAL]: await sign(['job', id, job]) } as RunJob),
    claim: async (id, worker, leaseMs) => claimed(await q.claim(id, worker, leaseMs)),
    ...(q.claimNext ? { claimNext: async (worker: string, leaseMs: number) => claimed(await q.claimNext!(worker, leaseMs)) } : {}),
    state: async (id) => {
      const st = await q.state(id)
      return st?.job ? { ...st, job: await openJob(id, st.job) } : st
    },
  }

  const sealed: Partial<Storage> = {
    async saveCard(card) {
      const first = { v0: n(card.recordVersion), s0: card.status, b0: n(card.decidedBy) }
      const { seal: _, ...rest } = card
      await storage.saveCard({ ...rest, payload: { [SEAL]: await sign(cardBody(card, card.payload, first)), ...first, p: card.payload } })
    },
    async getCard(tenantId, userId, id) { const c = await storage.getCard(tenantId, userId, id); return c && open(c) },
    async listCards(threadId) { return Promise.all((await storage.listCards(threadId)).map(open)) },
    ...(storage.getTenantCard ? { async getTenantCard(tenantId: string, id: string) { const c = await storage.getTenantCard!(tenantId, id); return c && open(c) } } : {}),
    ...(storage.listWaitingCards ? { async listWaitingCards(tenantId: string, limit: number) { return Promise.all((await storage.listWaitingCards!(tenantId, limit)).map(open)) } } : {}),
    async updateCard(id, from, patch) {
      let p: CardPatch = patch
      if ('status' in patch) p = { ...p, seal: `${'decidedBy' in patch ? 'w' : '-'}:${await sign(stateBody(id, patch.status, 'decidedBy' in patch, patch.decidedBy))}` }
      if ('undo' in patch || 'recordVersion' in patch || 'reversible' in patch) {
        const d = { u: patch.undo ?? null, ...('recordVersion' in patch ? { v: n(patch.recordVersion) } : {}), ...('reversible' in patch ? { r: patch.reversible ?? null } : {}) }
        p = { ...p, undo: { ...d, [SEAL]: await sign(decisionBody(id, d)) } }
      }
      const c = await storage.updateCard(id, from, p)
      return c && open(c)
    },
    // Memories go into every later reply. Each is signed whole; changing one needs the one being changed, which
    // the app has just listed (it always lists before it changes), so it is kept here for a few minutes.
    ...(storage.listMemories ? { async listMemories(tenantId: string, userId: string) { return Promise.all((await storage.listMemories!(tenantId, userId)).map(openMemory)) } } : {}),
    ...(storage.listBusinessMemories ? { async listBusinessMemories(tenantId: string) { return Promise.all((await storage.listBusinessMemories!(tenantId)).map(openMemory)) } } : {}),
    ...(storage.saveMemory ? { async saveMemory(m: Memory) { const { seal: _, ...rest } = m; await storage.saveMemory!({ ...rest, seal: await sign(memoryBody(m)) }) } } : {}),
    ...(storage.updateMemory ? {
      async updateMemory(tenantId: string, id: string, patch: { text?: string; status?: 'active'; pinned?: boolean }) {
        const seen = known.get(id)
        const now = seen && seen.until > Date.now() && seen.m.tenantId === tenantId ? seen.m
          : (await Promise.all((await storage.listBusinessMemories?.(tenantId) ?? []).map(openMemory))).find((m) => m.id === id)
        if (!now) throw new SealError(`memory ${id} (it must be listed before it is changed)`)
        const next: Memory = { ...now, ...(patch.text !== undefined ? { text: patch.text } : {}), ...(patch.status ? { status: patch.status } : {}), ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}) }
        const saved = await storage.updateMemory!(tenantId, id, { ...patch, seal: await sign(memoryBody(next)) })
        return saved && openMemory(saved)
      },
    } : {}),
    ...(storage.deleteMemory ? { async deleteMemory(tenantId: string, id: string) { known.delete(id); const m = await storage.deleteMemory!(tenantId, id); if (!m) return null; const { seal: _, ...rest } = m; return rest } } : {}),
    // A conversation is what the model reads as its own history, so each message is signed with its conversation:
    // the store can't add one, change one, or move one in from elsewhere. It can still leave some out.
    async saveMessages(threadId, messages) {
      await storage.saveMessages(threadId, await Promise.all(messages.map(async (m) => {
        const { [SEAL]: _, ...metadata } = (isObject(m.metadata) ? m.metadata : {}) as Record<string, unknown>
        return { ...m, metadata: { ...metadata, [SEAL]: await sign(messageBody(threadId, m, metadata)) } }
      })))
    },
    async listMessages(threadId) {
      return Promise.all((await storage.listMessages(threadId)).map(async (m) => {
        const { [SEAL]: mac, ...metadata } = (isObject(m.metadata) ? m.metadata : {}) as Record<string, unknown>
        if (!(await check(messageBody(threadId, m, metadata), mac))) throw new SealError(`message ${m.id}`)
        const { metadata: _, ...rest } = m
        return (Object.keys(metadata).length ? { ...rest, metadata } : rest) as UIMessage
      }))
    },
    async saveTenantSettings(tenantId, s) {
      await storage.saveTenantSettings(tenantId, { ...s, privacy: { ...s.privacy, [SEAL]: await sign(settingsBody(tenantId, { ...s })) } as TenantSettings['privacy'] })
    },
    async tenantSettings(tenantId) {
      const s = await storage.tenantSettings(tenantId)
      if (!s) return null
      const { [SEAL]: mac, ...privacy } = (s.privacy ?? {}) as Record<string, unknown>
      const { privacy: _, ...rest } = s
      const out = { ...rest, ...(Object.keys(privacy).length ? { privacy } : {}) } as TenantSettings
      // A row nobody saved settings in (it holds only a model key) reads as the defaults.
      if (mac === undefined && out.enabled === true && Object.keys(out).length === 1) return out
      if (!(await check(settingsBody(tenantId, { ...out }), mac))) throw new SealError(`tenant ${tenantId}'s settings`)
      return out
    },
  }
  return { ...storage, ...sealed, ...(queue ? { queue } : {}) }
}
