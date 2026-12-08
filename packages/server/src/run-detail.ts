// What GET …/runs/:id adds to a run for the admin run viewer: the files on the question, and each card the reply
// made with what became of it. Kept apart from the route so the matching can be tested on its own.
import type { UIMessage } from 'ai'
import type { ChangeSummary } from './cards.js'
import { FILE_SCHEME } from './files.js'
import type { CardStatus, StepRecord, StoredCard } from './storage.js'

/** A file attached to the question a run answered. */
export interface RunFile {
  /** The stored file's id when the app keeps files (`files`): GET …/runs/:runId/files/:id serves it to admins. */
  id?: string
  mediaType: string
  filename?: string
  /** A picture kept inside the message itself (no file store): its data URL. Only for pictures a browser draws. */
  url?: string
  /** False when the file is gone: removed after `files.keepDays`, or by a wipe. */
  available: boolean
}

/** A card a run made, and what became of it. */
export interface RunCard {
  id: string
  kind: string
  title: string
  /** What made it: 'tool:<name>', 'form:<kind>' or 'pick:<kind>'. */
  source?: string
  /** 'shown': still waiting for the person; 'waiting_for_approval': waiting for an approver. */
  status: CardStatus
  /** The seq of the propose step that made it; absent for cards from forms and tick lists. */
  step?: number
  createdAt?: string
  /** Who confirmed, skipped or asked for approval, and when. Undo is only ever by the person who confirmed. */
  decidedBy?: string
  decidedAt?: string
  undoneAt?: string
  before?: unknown
  after?: unknown
  lines?: unknown
  items?: unknown
  /** Outside text the assistant had read before preparing it. */
  untrustedSources?: string[]
  /** What applying it changed, from the app's `cards[kind].changed`; or why that could not be read. */
  change?: ChangeSummary | { error: string }
}

const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'])

type Part = Omit<RunFile, 'available'> & { stored: boolean }
/** The file parts of a message: a stored file's id, or (for a picture kept in the message) its data URL. */
export function fileParts(message: UIMessage | undefined): Part[] {
  return (message?.parts ?? []).flatMap((p): Part[] => {
    if (p.type !== 'file') return []
    const base = { mediaType: p.mediaType, ...(p.filename ? { filename: p.filename } : {}) }
    if (p.url.startsWith(FILE_SCHEME)) {
      const id = p.url.slice(FILE_SCHEME.length).toLowerCase()
      return /^[0-9a-f-]{36}$/.test(id) ? [{ ...base, id, stored: true }] : []
    }
    // A picture inside the message: shown as it is. Any other address (another site) is never loaded by the viewer.
    return p.url.startsWith(`data:${p.mediaType};base64,`) && RASTER.has(p.mediaType.toLowerCase()) ? [{ ...base, url: p.url, stored: false }] : [{ ...base, stored: false }]
  })
}

/**
 * Pair each card with the propose step that made it: a tool's cards come in the order its successful steps ran.
 * Cards from forms and tick lists have no step.
 */
export function cardSteps(steps: readonly StepRecord[], cards: readonly StoredCard[]): Map<string, number> {
  const out = new Map<string, number>()
  const left = [...cards]
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) {
    if (s.type !== 'tool' || s.error) continue
    const i = left.findIndex((c) => c.source === `tool:${s.name}`)
    if (i < 0) continue
    out.set(left[i]!.id, s.seq)
    left.splice(i, 1)
  }
  return out
}
