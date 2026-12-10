// The screen map (decision 0008): buttons people see on the app's screens, reported by the panel, counted on the
// server, and told to the model once they are the app's own (the same for several people and records).
import type { ScreenInfo } from './screens.js'
import type { SeenControl } from './storage.js'

/** `screenMap` in the config. */
export interface ScreenMapConfig {
  /** How many different people must have seen a label before the model hears it. Default 3. */
  people?: number
  /** On a screen with a record in its path ('/orders/:no'), on how many different records. Default 3. */
  records?: number
  /** Tell the model the counted labels, as buttons it can point to but not press. Default true. */
  model?: boolean
}

export const screenMapOptions = (c: ScreenMapConfig | boolean | undefined): Required<ScreenMapConfig> | null =>
  c === false ? null : { people: 3, records: 3, model: true, ...(typeof c === 'object' ? c : {}) }

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** Labels a screen's actions already name (their label and other controls). */
export const declaredLabels = (s: ScreenInfo) => new Set((s.actions ?? []).flatMap((a) => [a.label, ...(a.controls ?? [])]).map(norm))

// A button's words, not data: letters (any script), spaces and simple punctuation; no digits, no @, no money.
const PLAIN = /^\p{L}[\p{L}\p{M}\s&'’.,:/+()-]*$/u
const PLAIN_WORDS = new Set(['cancel', 'close', 'back', 'ok', 'okay', 'done', 'no', 'yes', 'next', 'previous', 'more', 'less', 'menu', 'show all', 'show more', 'show less'])

/** The labels from a report worth keeping: plain words, six at most, not already declared, not plain navigation. At most 40. */
export function cleanLabels(raw: unknown, declared: ReadonlySet<string>): string[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, string>()
  for (const x of raw.slice(0, 200)) {
    if (typeof x !== 'string') continue
    const label = x.replace(/\s+/g, ' ').trim()
    const key = norm(label)
    if (!label || label.length > 60 || !PLAIN.test(label) || label.split(' ').length > 6) continue
    if (declared.has(key) || PLAIN_WORDS.has(key) || out.has(key)) continue
    out.set(key, label)
    if (out.size >= 40) break
  }
  return [...out.values()]
}

/** Whether a counted label is the app's own: enough people, enough records on a screen with a record, not hidden. */
export function counts(c: SeenControl, screen: ScreenInfo | undefined, o: Required<ScreenMapConfig>): boolean {
  if (!screen || c.hidden || c.people < o.people) return false
  if (screen.path.includes(':') && c.records < o.records) return false
  return !declaredLabels(screen).has(norm(c.label)) && PLAIN.test(c.label)
}

/** For the model: each screen's counted labels, by the screen's path, for the screens given. */
export function seenByScreen(rows: readonly SeenControl[], screens: readonly ScreenInfo[], o: Required<ScreenMapConfig>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const r of rows) {
    const s = screens.find((x) => x.path === r.screen)
    if (!counts(r, s, o)) continue
    const list = out.get(r.screen) ?? []
    if (list.length < 12) list.push(r.label)
    out.set(r.screen, list)
  }
  return out
}

/** A short, stable hash of a record's id, so the map counts records without keeping their ids. */
export async function recordKey(tenantId: string, values: Record<string, string>): Promise<string> {
  const parts = Object.keys(values).sort().map((k) => `${k}=${values[k]}`)
  if (!parts.length) return ''
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${tenantId}\u0000${parts.join('&')}`)))
  return [...h.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
