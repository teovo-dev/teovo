import type { CardStatus, Storage, StoredCard } from './storage.js'
import { appLink } from './paths.js'
import type { Identity, Proposal, ToolContext } from './tools.js'

/** How the app applies (and maybe takes back) one kind of card. Keyed by the card's `kind`. */
export interface CardApplier<P = any, DB = any> {
  /** Roles that may confirm this kind of card. Omitted: anyone who could see it. */
  roles?: readonly string[]
  /**
   * The record this card changes, as it is now (any JSON; null when it is gone). Teovo reads it when the card is made
   * and again right after applying it, and keeps a fingerprint with the card. Confirm is refused if the record changed
   * after the card was made, and Undo if it changed after Confirm, so neither writes over changes made meanwhile (an
   * edit on another screen, a second payment). Without it nothing is checked. (A card that shows `before` and has no
   * fingerprint, e.g. one made before an upgrade, is checked field by field against `before`, as before.)
   */
  current?: (payload: P, ctx: ToolContext<DB>) => unknown
  /**
   * What the card shows, written from its payload (and the database), never from other text the model passed. With
   * it, Teovo builds every card of this kind from the payload `apply` will get: the propose tool's (or form's, or tick
   * list's) own title, before, after, lines and items are dropped, so what the person confirms is exactly what is
   * applied. Return at least `title`. Throw an Error with a sentence to refuse the card (the model is told). Without
   * it, the card shows what the tool returned, and `teovo audit` lists a check.
   */
  describe?: (payload: P, ctx: ToolContext<DB>) => CardDisplay | Promise<CardDisplay>
  /** Make the change, as this user. Throw an Error with a sentence for the user to refuse it. */
  apply: (payload: P, ctx: ToolContext<DB>) => Promise<ApplyResult | void> | ApplyResult | void
  /**
   * For the admin run viewer (RunViewer): what applying a card of this kind changed, in the app's words, e.g.
   * `{ text: 'Sale #12 saved: 3 items, ₹840', link: { label: 'Open sale', to: '/sales/12' } }`. It gets the payload
   * and what `apply` returned as `undo` (the id of the row it made, say), and runs as the admin who is looking, for
   * cards that were confirmed or undone. Return null to say nothing. The link must be a path inside the app. Without
   * it the viewer shows the card's own before and after.
   */
  changed?: (payload: P, applied: { undo: unknown; status: 'confirmed' | 'undone' }, ctx: ToolContext<DB>) => ChangeSummary | null | Promise<ChangeSummary | null>
  /** Take the change back, given what apply returned as `undo`. Without it (or `restore`) the card can't be undone. */
  undo?: (undo: unknown, payload: P, ctx: ToolContext<DB>) => Promise<void> | void
  /**
   * Instead of writing `undo`: save a version of what the card changes, just before it is applied. Return a version id
   * when the app keeps versions (a document's history), or the record itself when it is small. Stored with the card,
   * never sent to the browser. Throw an Error with a sentence to refuse the change. Needs `restore`.
   */
  snapshot?: (payload: P, ctx: ToolContext<DB>) => unknown
  /** Undo by putting back what `snapshot` saved. Used when apply returned no `undo` of its own. */
  restore?: (saved: unknown, payload: P, ctx: ToolContext<DB>) => Promise<void> | void
  /**
   * How far this kind of change may go without Confirm. Default: every card waits for Confirm.
   * - 'low': a small change that is easy to take back (a status, a note, a tag) is applied as soon as the card is
   *   made; the card shows it done, with Undo for `undoMs`. It waits for Confirm when the card was prepared after
   *   reading outside text (a customer message, a picture, a document, a web page).
   * - 'gated': applied as soon as the card is made **even after outside text**, because the app has its own guard
   *   after the change (the work it queues is reviewed before anything goes live). The card names the outside text,
   *   and `apply` gets it in `ctx.change.outside`: hold the work for review when it is there. At most
   *   `cardRules.gatedPerReply` such changes per reply; the rest wait for Confirm. Needs `undo` (or snapshot and
   *   restore): createAssistant refuses a gated kind without one.
   * - 'none': harmless work with nothing to take back, such as re-running a check or refreshing numbers. It adds fresh
   *   results and changes nothing anyone relies on, sends nothing out and costs little, so running it twice does no
   *   harm. It is done as soon as the card is made, even after outside text, and the card shows it done, with no Undo.
   *   At most `cardRules.harmlessPerReply` per reply; the rest wait for Confirm. createAssistant refuses it with
   *   `reach: 'outside'`. The test: if outside text tricked the model into running it a few times, would anything be
   *   lost besides some work? If so, it is not 'none'.
   * Either way it waits for Confirm when the applier can't undo it (except 'none'), needs `approval`, its `allow` refuses it, the
   * person's role may not confirm it, or no one is at the screen (a reply the app started). A tenant can lower it in
   * its settings (`changeLevels`), never raise it.
   */
  risk?: 'low' | 'gated' | 'none'
  /**
   * 'outside': the change reaches the world beyond the app (publishes, posts, sends, spends money). Only a label: it
   * is shown to tenant admins with the levels, and `teovo audit` reports a risk when such a kind is 'gated' and a check
   * when it is 'low'.
   */
  reach?: 'outside'
  /**
   * A rule on the change itself, checked at Confirm with the confirming person's context: return true to allow it,
   * or a sentence saying why not, e.g. `(p, ctx) => p.amount <= 500 || ctx.identity.role === 'owner' || 'Refunds over
   * ₹500 need an owner.'`. With `approval`, a change the rule refuses goes to an approver instead of being refused.
   */
  allow?: (payload: P, ctx: ToolContext<DB>) => true | string | Promise<true | string>
  /**
   * A second person approves before the change is made. `roles`: who may approve (never the person who asked).
   * `always`: every change of this kind needs it (four eyes); otherwise only those `allow` refuses. `ttlMs`: how long
   * a request waits. Default 3 days. The change is applied as the approver, so their permissions hold.
   */
  approval?: { roles: readonly string[]; always?: boolean; ttlMs?: number }
  /** The payload version this applier expects (the tool's version). Default 1. */
  version?: number
  /** Bring an older card's payload up to `version`. Without it, a card from another version is refused, not guessed at. */
  migrate?: (payload: unknown, fromVersion: number) => P
}

/**
 * A kind of card the app applies itself, in the browser with the user's own login (AssistantProvider's onCard).
 * The server still holds the card and who may decide it; Confirm, Skip and Undo only record what happened, so the
 * card keeps its state after a reload and the model knows the outcome.
 */
export interface AppCard {
  inApp: true
  /** Roles that may confirm it. Omitted: anyone who could see it. */
  roles?: readonly string[]
  /** The payload version the app applies now (the tool's version). A card from another version is refused. Default 1. */
  version?: number
}

/** The same JSON whatever order its keys come in (Postgres jsonb reorders them); absent and undefined alike. */
export function fingerprint(value: unknown): string {
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, canon((v as Record<string, unknown>)[k])]))
    : v === undefined ? null : v)
  return JSON.stringify(canon(value))
}

const CHANGED_BEFORE_CONFIRM = 'This changed after the card was made, so nothing was saved. Ask again for a fresh card.'
const CHANGED_AFTER_CONFIRM = 'This changed after you confirmed it, so it can’t be undone here. Change it on its own screen instead.'

/** The applier's current, with its error as the user's sentence (the record is gone, say), like apply's. */
async function readCurrent<DB>(applier: CardApplier<any, DB>, payload: unknown, ctx: ToolContext<DB>): Promise<unknown> {
  try { return await applier.current!(payload, ctx) } catch (e) { throw new CardError(422, e instanceof Error ? e.message : String(e)) }
}

const OLD_CARD = 'This card was prepared by an earlier version of the app. Ask again and the assistant will prepare a fresh one.'

/** What a card shows: see CardApplier.describe. */
export type CardDisplay = Pick<Proposal, 'title'> & Partial<Pick<Proposal, 'before' | 'after' | 'lines' | 'items' | 'fields'>>

/**
 * The card as it will be shown: with the applier's describe, its display is rebuilt from the payload alone (the
 * tool's own title, before, after, lines and items are dropped; its fields are kept unless describe gives some).
 */
export async function described<DB>(p: Proposal, handler: CardHandler<DB> | undefined, ctx: ToolContext<DB>): Promise<Proposal> {
  if (!handler || isApp(handler) || !handler.describe) return p
  let d: CardDisplay
  try { d = await handler.describe(p.payload, ctx) } catch (e) { throw new CardError(422, e instanceof Error ? e.message : String(e)) }
  if (!d || typeof d.title !== 'string' || !d.title.trim()) throw new CardError(500, `cards.${p.kind}.describe returned no title.`)
  const fields = d.fields ?? p.fields
  return {
    kind: p.kind, payload: p.payload, title: d.title,
    ...(d.before ? { before: d.before } : {}), ...(d.after ? { after: d.after } : {}),
    ...(d.lines ? { lines: d.lines } : {}), ...(d.items ? { items: d.items } : {}),
    ...(fields ? { fields } : {}), ...(p.version !== undefined ? { version: p.version } : {}),
  }
}

export type CardHandler<DB = any> = CardApplier<any, DB> | AppCard
const isApp = (h: CardHandler | undefined): h is AppCard => !!h && 'inApp' in h && h.inApp === true

/** What a confirmed card changed, for the run viewer: see CardApplier.changed. */
export interface ChangeSummary {
  /** One or a few lines for an admin, e.g. 'Sale #12 saved: 3 items, ₹840'. */
  text: string
  /** Where to see the record now: a path inside the app ('/sales/12'); anything else is dropped. */
  link?: { label: string; to: string }
}

export interface ApplyResult {
  /** Whatever undo needs (e.g. the id of the row apply created). Stored with the card; never sent to the browser. */
  undo?: unknown
  /** A short line the card shows once confirmed, e.g. "Sale #12 saved". Default: "Done". */
  note?: string
  /**
   * Where to see the result; the card shows it as a button that opens the screen (onAction 'navigate'). `to` must be a
   * path inside the app ('/sales/12'): anything else (another site, '//host', a backslash) is dropped.
   */
  link?: { label: string; to: string }
}

export type Decision = 'confirm' | 'skip' | 'undo'

export interface CardRules {
  /** Cards older than this can't be confirmed any more. Default 24 hours. */
  ttlMs: number
  /** How long after confirming a change can be undone. Default 10 minutes. */
  undoMs: number
  /** The most 'gated' changes applied without Confirm in one reply; the rest wait for Confirm. Default 3. */
  gatedPerReply?: number
  /** The most 'none' (harmless) changes done without Confirm in one reply; the rest wait for Confirm. Default 3. */
  harmlessPerReply?: number
}

/** How far a kind of change goes without Confirm: the app's `risk`, lowered (never raised) by the tenant's setting. */
export type ChangeLevel = 'confirm' | 'low' | 'gated' | 'none'
const RANK: Record<ChangeLevel, number> = { confirm: 0, low: 1, gated: 2, none: 3 }
export function changeLevel(applier: { risk?: ChangeLevel } | undefined, tenant?: ChangeLevel): ChangeLevel {
  const app: ChangeLevel = applier?.risk ?? 'confirm'
  return tenant && RANK[tenant] < RANK[app] ? tenant : app
}
export const levelRank = (l: ChangeLevel) => RANK[l]

/** Marks a card's undo data as a version saved by `snapshot`, to be put back with `restore`. */
const SAVED = '__teovoSaved'
const isSaved = (u: unknown): boolean => !!u && typeof u === 'object' && SAVED in u

export class CardError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** What the browser may see of a card. */
export function publicCard(c: StoredCard): Omit<StoredCard, 'undo' | 'recordVersion'> {
  const { undo: _, recordVersion: _v, ...rest } = c
  return rest
}

/** Confirm, skip or undo one card, for the person who was shown it. Throws CardError with a sentence for the user. */
export async function decide<DB>(opts: {
  storage: Storage; appliers: Record<string, CardHandler<DB>>; rules: CardRules
  identity: Identity; ctx: () => Promise<ToolContext<DB>>; id: string; decision: Decision
  /** For an app-applied card: whether the app can take the change back (what its onCard returned). */
  reversible?: boolean
  /** Applied as the card was made, by its level, not by a person's Confirm. */
  atOnce?: boolean
}): Promise<StoredCard> {
  const { storage, identity, id, decision, rules } = opts
  const card = await storage.getCard(identity.tenantId, identity.userId, id)
  if (!card) throw new CardError(404, 'That card was not found.')
  const handler = opts.appliers[card.kind]
  if (isApp(handler)) return recordAppDecision(storage, card, handler, identity, decision, rules, opts.reversible)
  const applier = handler
  const now = new Date()
  const claim = async (from: CardStatus[], patch: Parameters<Storage['updateCard']>[2]) => {
    const c = await storage.updateCard(id, from, patch)
    if (!c) throw new CardError(409, 'This card was already decided.')
    return c
  }

  if (decision === 'skip') return claim(['shown'], { status: 'skipped', decidedBy: identity.userId, decidedAt: now.toISOString() })

  if (decision === 'confirm') {
    if (card.status !== 'shown') throw new CardError(409, 'This card was already decided.')
    if (!applier) throw new CardError(501, `This app can't apply "${card.kind}" changes yet.`)
    if (applier.roles && !applier.roles.includes(identity.role)) throw new CardError(403, 'Your role can’t make this change. Ask an owner.')
    if (card.createdAt && now.getTime() - new Date(card.createdAt).getTime() > rules.ttlMs) {
      await storage.updateCard(id, ['shown'], { status: 'expired' })
      throw new CardError(410, 'This card is too old to apply. Ask again and the assistant will prepare a fresh one.')
    }
    // A card made by another version of the tool: migrate its payload, or refuse rather than guess.
    if ((card.version ?? 1) !== (applier.version ?? 1)) {
      if (!applier.migrate) {
        await storage.updateCard(id, ['shown'], { status: 'expired' })
        throw new CardError(409, OLD_CARD)
      }
      card.payload = applier.migrate(card.payload, card.version ?? 1)
    }
    // What apply knows about how it came to be applied: any outside text read before the card, and whether a person
    // confirmed it or its level applied it at once.
    const ctx = { ...(await opts.ctx()), change: { outside: [...(card.untrustedSources ?? [])], atOnce: Boolean(opts.atOnce), threadId: card.threadId } }
    // A rule on the change itself, and a second person when it says so (or always, for four-eyes changes).
    const verdict = applier.allow ? await applier.allow(card.payload, ctx) : true
    if (verdict !== true && !applier.approval) throw new CardError(403, typeof verdict === 'string' && verdict ? verdict : 'This change isn’t allowed.')
    if (applier.approval && (applier.approval.always || verdict !== true)) {
      return claim(['shown'], { status: 'waiting_for_approval', decidedBy: identity.userId, decidedAt: now.toISOString() })
    }
    return applyCard(storage, applier, card, ctx, identity, 'shown')
  }

  // undo, and nothing else: an unknown decision is refused, never taken as undo.
  if (decision !== 'undo') throw new CardError(400, 'Send confirm, skip or undo.')
  return undoCard(storage, applier, card, identity, rules, opts.ctx, now)
}

/** Check the record hasn't changed, save a version if asked, claim the card and run the app's apply, as `identity`. */
async function applyCard<DB>(storage: Storage, applier: CardApplier<any, DB>, card: StoredCard, ctx: ToolContext<DB>, identity: Identity, from: 'shown' | 'waiting_for_approval'): Promise<StoredCard> {
  const id = card.id
  const now = new Date()
  const claim = async (patch: Parameters<Storage['updateCard']>[2]) => {
    const c = await storage.updateCard(id, [from], patch)
    if (!c) throw new CardError(409, 'This card was already decided.')
    return c
  }
  {
    if (applier.current && (card.recordVersion !== undefined || card.before)) {
      const cur = await readCurrent(applier, card.payload, ctx)
      // Fields the card showed that differ now, named in the sentence when there are any.
      const changed = card.before ? Object.keys(card.before).filter((k) => fingerprint(((cur ?? {}) as Record<string, unknown>)[k]) !== fingerprint(card.before![k])) : []
      if (changed.length || (card.recordVersion !== undefined && fingerprint(cur) !== card.recordVersion)) {
        await storage.updateCard(id, [from], { status: 'expired' })
        throw new CardError(409, changed.length ? `This changed since the card was prepared (${changed.join(', ')}). Ask again for a fresh card.` : CHANGED_BEFORE_CONFIRM)
      }
    }
    // A version saved before the change, for an applier that undoes by restoring it.
    let version: { saved: unknown } | undefined
    if (applier.snapshot && applier.restore) {
      try { version = { saved: (await applier.snapshot(card.payload, ctx)) ?? null } } catch (e) { throw new CardError(422, e instanceof Error ? e.message : String(e)) }
    }
    const claimed = await claim({ status: 'confirmed', decidedBy: identity.userId, decidedAt: now.toISOString() })
    try {
      const own = await applier.apply(card.payload, ctx)
      // apply's own undo wins; otherwise Undo restores the saved version.
      const out = own?.undo === undefined && version ? { ...own, undo: { [SAVED]: version.saved } } : own
      // Undoable when there is an undo to run it, or a saved version to put back.
      const reversible = Boolean(applier.undo || version)
      // What applying left, so Undo can tell whether anything changed it since. If it can't be read, Undo isn't checked.
      const recordVersion = applier.current && reversible ? await readCurrent(applier, card.payload, ctx).then(fingerprint, () => undefined) : undefined
      const saved = (await storage.updateCard(id, ['confirmed'], { reversible, undo: out?.undo ?? null, recordVersion })) ?? claimed
      // The link is dropped unless it is a path inside the app: the panel hands it to the app's router.
      const link = appLink(out?.link)
      return { ...saved, ...(out?.note ? { note: out.note } : {}), ...(link ? { link } : {}) }
    } catch (e) {
      // Nothing was applied: put the card back so the user can try again or skip it.
      await storage.updateCard(id, ['confirmed'], from === 'shown' ? { status: 'shown', decidedBy: undefined, decidedAt: undefined } : { status: from, decidedBy: card.decidedBy, decidedAt: card.decidedAt })
      throw new CardError(422, e instanceof Error ? e.message : String(e))
    }
  }
}

async function undoCard<DB>(storage: Storage, applier: CardApplier<any, DB> | undefined, card: StoredCard, identity: Identity, rules: CardRules, ctxOf: () => Promise<ToolContext<DB>>, now: Date): Promise<StoredCard> {
  const id = card.id
  const claim = async (from: CardStatus[], patch: Parameters<Storage['updateCard']>[2]) => {
    const c = await storage.updateCard(id, from, patch)
    if (!c) throw new CardError(409, 'This card was already decided.')
    return c
  }
  const opts = { ctx: ctxOf }
  if (card.status !== 'confirmed') throw new CardError(409, 'Only a confirmed change can be undone.')
  const restoring = isSaved(card.undo) && applier?.restore
  if ((!applier?.undo && !restoring) || !card.reversible) throw new CardError(409, 'This change can’t be undone here.')
  if (card.decidedBy !== identity.userId) throw new CardError(403, 'Only the person who confirmed this can undo it.')
  if (now.getTime() - new Date(card.decidedAt!).getTime() > rules.undoMs) throw new CardError(410, 'It’s too late to undo this here.')
  const ctx = await opts.ctx()
  if (applier?.current && card.recordVersion !== undefined && fingerprint(await readCurrent(applier, card.payload, ctx)) !== card.recordVersion) {
    throw new CardError(409, CHANGED_AFTER_CONFIRM)
  }
  const claimed = await claim(['confirmed'], { status: 'undone', undoneAt: now.toISOString() })
  try {
    if (restoring) await applier!.restore!((card.undo as Record<string, unknown>)[SAVED], card.payload, ctx)
    else await applier!.undo!(card.undo, card.payload, ctx)
    return claimed
  } catch (e) {
    await storage.updateCard(id, ['undone'], { status: 'confirmed', undoneAt: undefined })
    throw new CardError(422, e instanceof Error ? e.message : String(e))
  }
}

const APPROVAL_TTL = 3 * 86_400_000

/**
 * An approver decides a change someone else asked for (status waiting_for_approval). Approve applies it as the
 * approver (their database client), after the stale-record check; `allow` isn't asked again, since approving is what
 * lets a change past it. Reject sets it aside. Never by the person who asked.
 */
export async function approveCard<DB>(opts: {
  storage: Storage; appliers: Record<string, CardHandler<DB>>; identity: Identity; id: string; decision: 'approve' | 'reject'
  ctx: () => Promise<ToolContext<DB>>
}): Promise<StoredCard> {
  const { storage, identity, id, decision } = opts
  if (!storage.getTenantCard) throw new CardError(501, 'This storage can’t look up cards for approval.')
  const card = await storage.getTenantCard(identity.tenantId, id)
  const handler = card ? opts.appliers[card.kind] : undefined
  const applier = handler && !isApp(handler) ? handler : undefined
  if (!card || !applier?.approval) throw new CardError(404, 'That request was not found.')
  if (card.status !== 'waiting_for_approval') throw new CardError(409, 'This request was already decided.')
  if (!applier.approval.roles.includes(identity.role)) throw new CardError(403, 'Your role can’t approve this.')
  if (card.decidedBy === identity.userId) throw new CardError(403, 'You asked for this change, so someone else has to approve it.')
  const now = new Date()
  if (card.decidedAt && now.getTime() - new Date(card.decidedAt).getTime() > (applier.approval.ttlMs ?? APPROVAL_TTL)) {
    await storage.updateCard(id, ['waiting_for_approval'], { status: 'expired' })
    throw new CardError(410, 'This request waited too long. Ask for a fresh card.')
  }
  if (decision === 'reject') {
    const c = await storage.updateCard(id, ['waiting_for_approval'], { status: 'skipped', decidedBy: identity.userId, decidedAt: now.toISOString() })
    if (!c) throw new CardError(409, 'This request was already decided.')
    return c
  }
  if ((card.version ?? 1) !== (applier.version ?? 1)) {
    if (!applier.migrate) { await storage.updateCard(id, ['waiting_for_approval'], { status: 'expired' }); throw new CardError(409, OLD_CARD) }
    card.payload = applier.migrate(card.payload, card.version ?? 1)
  }
  // Approving is what lets past `allow`: who may is approval.roles. The change still runs as the approver (their db).
  return applyCard(storage, applier, card, await opts.ctx(), identity, 'waiting_for_approval')
}

/** The app already applied (or skipped, or undid) it in the browser: check who may, then record it. */
async function recordAppDecision(storage: Storage, card: StoredCard, h: AppCard, identity: Identity, decision: Decision, rules: CardRules, reversible?: boolean): Promise<StoredCard> {
  const now = new Date()
  const claim = async (from: CardStatus[], patch: Parameters<Storage['updateCard']>[2]) => {
    const c = await storage.updateCard(card.id, from, patch)
    if (!c) throw new CardError(409, 'This card was already decided.')
    return c
  }
  if (decision === 'skip') return claim(['shown'], { status: 'skipped', decidedBy: identity.userId, decidedAt: now.toISOString() })
  if (decision === 'confirm') {
    if (h.roles && !h.roles.includes(identity.role)) throw new CardError(403, 'Your role can’t make this change. Ask an owner.')
    if (card.createdAt && now.getTime() - new Date(card.createdAt).getTime() > rules.ttlMs) {
      await storage.updateCard(card.id, ['shown'], { status: 'expired' })
      throw new CardError(410, 'This card is too old to apply. Ask again and the assistant will prepare a fresh one.')
    }
    if ((card.version ?? 1) !== (h.version ?? 1)) {
      await storage.updateCard(card.id, ['shown'], { status: 'expired' })
      throw new CardError(409, OLD_CARD)
    }
    return claim(['shown'], { status: 'confirmed', decidedBy: identity.userId, decidedAt: now.toISOString(), reversible: reversible === true })
  }
  if (decision !== 'undo') throw new CardError(400, 'Send confirm, skip or undo.')
  if (card.decidedBy !== identity.userId) throw new CardError(403, 'Only the person who confirmed this can undo it.')
  if (!card.reversible) throw new CardError(409, 'This change can’t be undone here.')
  if (now.getTime() - new Date(card.decidedAt!).getTime() > rules.undoMs) throw new CardError(410, 'It’s too late to undo this here.')
  return claim(['confirmed'], { status: 'undone', undoneAt: now.toISOString() })
}

/** How a card reads to the model in later turns, with its status now (not when it was shown). */
export function cardForModel(c: Pick<StoredCard, 'title' | 'status'>): string {
  const what = { shown: 'shown, not decided yet', confirmed: 'the user confirmed it and it was applied', skipped: 'the user skipped it; nothing changed',
    undone: 'the user confirmed it, then undid it; nothing changed', expired: 'it expired before being applied; nothing changed',
    waiting_for_approval: 'waiting for someone to approve it' }[c.status]
  return `[Card "${c.title}": ${what}]`
}
