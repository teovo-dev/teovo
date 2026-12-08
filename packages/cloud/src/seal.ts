import type { UIMessage } from 'ai'
import { canonical, type CardPatch, type ClaimedRun, type RunJob, type RunQueue, type Storage, type StoredCard, type TenantSettings } from '@teovo/server'

// A store the app doesn't run itself must not be able to change what the app then acts on. The app signs, with a
// secret only it holds, what its server acts on straight from the store:
//
//   - a card: what `apply` gets (kind, payload), what the user was shown, and after Confirm what `undo` gets
//   - a queued reply's job: who a worker runs it as
//   - a tenant's settings: its notes for the model, the tools it switched off, how far its changes may go
//   - each message of a conversation: what the model reads as its own history
//
// Each signature is kept inside a JSON field the store already has, so no table changes. A value whose signature
// doesn't check is refused (SealError), never used. What this can't stop: the store handing back an older value that
// was truly signed, or none at all, or leaving messages out. Memory, summaries (already given to the model as
// outside text), who decided a card and usage are not signed.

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

const cardBody = (c: StoredCard, payload: unknown, firstVersion: unknown) =>
  ['card', c.id, c.threadId, c.runId, c.kind, c.title, n(c.before), n(c.after), payload ?? null, n(c.untrustedSources), n(c.fields), n(c.items), c.version ?? null, n(c.lines), n(c.source), n(firstVersion)]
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
    if (!isObject(w) || !(SEAL in w) || !(await check(cardBody(card, w.p, w.v0), w[SEAL]))) throw new SealError(`card ${card.id}`)
    const out: C = { ...card, payload: w.p }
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
      const v0 = n(card.recordVersion)
      await storage.saveCard({ ...card, payload: { [SEAL]: await sign(cardBody(card, card.payload, v0)), v0, p: card.payload } })
    },
    async getCard(tenantId, userId, id) { const c = await storage.getCard(tenantId, userId, id); return c && open(c) },
    async listCards(threadId) { return Promise.all((await storage.listCards(threadId)).map(open)) },
    ...(storage.getTenantCard ? { async getTenantCard(tenantId: string, id: string) { const c = await storage.getTenantCard!(tenantId, id); return c && open(c) } } : {}),
    ...(storage.listWaitingCards ? { async listWaitingCards(tenantId: string, limit: number) { return Promise.all((await storage.listWaitingCards!(tenantId, limit)).map(open)) } } : {}),
    async updateCard(id, from, patch) {
      let p: CardPatch = patch
      if ('undo' in patch || 'recordVersion' in patch || 'reversible' in patch) {
        const d = { u: patch.undo ?? null, ...('recordVersion' in patch ? { v: n(patch.recordVersion) } : {}), ...('reversible' in patch ? { r: patch.reversible ?? null } : {}) }
        p = { ...patch, undo: { ...d, [SEAL]: await sign(decisionBody(id, d)) } }
      }
      const c = await storage.updateCard(id, from, p)
      return c && open(c)
    },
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
