// What cloudStorage and the data endpoint say to each other: one POST per storage call.
//
//   POST <url>/v1/data        authorization: Bearer <project key>
//   { "m": "storage.getThread", "a": ["shop-1", "u1", "…"] }
//   → 200 { "r": … }   or   4xx/5xx { "error": { "code": "…", "message": "…" } }

/** The path the endpoint answers on, under wherever it is mounted. */
export const DATA_PATH = '/v1/data'

const TAG = '~tv'
const MAX_DEPTH = 200

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
function fromBase64(text: string): Uint8Array {
  const bin = atob(text)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/**
 * Make a value safe for JSON without losing what JSON drops: a Date, bytes, and `undefined` (an argument left out,
 * which must not arrive as null: `wipe(tenant, undefined)` is the whole tenant; a field set to undefined in a patch). An object that happens to
 * have the tag key itself is wrapped, so app data can never be mistaken for a tag.
 */
export function encode(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new Error('teovo cloud: the value is nested too deeply to send')
  if (value === undefined) return { [TAG]: 'u' }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value instanceof Date) return { [TAG]: 'd', v: value.toISOString() }
  if (value instanceof Uint8Array) return { [TAG]: 'b', v: toBase64(value) }
  if (Array.isArray(value)) return value.map((x) => encode(x, depth + 1))
  if (typeof value === 'object') {
    // A field set to undefined is kept: in a card's patch it means "clear this", which is not the same as leaving it out.
    const plain = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v, depth + 1)] as const))
    return Object.hasOwn(value, TAG) ? { [TAG]: 'o', v: plain } : plain
  }
  throw new Error(`teovo cloud: a ${typeof value} can't be sent`)
}

/** The reverse of `encode`. Throws on a tag it doesn't know. Keys such as `__proto__` stay plain data. */
export function decode(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new Error('nested too deeply')
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((x) => decode(x, depth + 1))
  const plain = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, decode(v, depth + 1)]))
  if (!Object.hasOwn(value, TAG)) return plain(value)
  const { [TAG]: kind, v } = value as { [TAG]: unknown; v?: unknown }
  if (kind === 'u') return undefined
  if (kind === 'd' && typeof v === 'string') {
    const d = new Date(v)
    if (Number.isNaN(d.getTime())) throw new Error('bad date')
    return d
  }
  if (kind === 'b' && typeof v === 'string') return fromBase64(v)
  if (kind === 'o' && v !== null && typeof v === 'object' && !Array.isArray(v)) return plain(v)
  throw new Error('unknown tag')
}

/**
 * Every call the endpoint passes on, with the kind of each argument: s string, n number, d Date, o object, a list.
 * `?` may be left out; `0` may be null. A call not listed here is refused, and so is one whose arguments don't fit.
 */
export const METHODS = {
  'storage.getThread': 's s s',
  'storage.createThread': 's s',
  'storage.listThreads': 's s n',
  'storage.searchThreads': 's s s n',
  'storage.setThreadTitle': 's s',
  'storage.updateThread': 's s s o',
  'storage.setThreadSummary': 's o',
  'storage.archiveThread': 's s s',
  'storage.listMessages': 's',
  'storage.saveMessages': 's a',
  'storage.removeMessagesFrom': 's s',
  'storage.saveCard': 'o',
  'storage.getCard': 's s s',
  'storage.listCards': 's',
  'storage.getTenantCard': 's s',
  'storage.listWaitingCards': 's n',
  'storage.updateCard': 's a o',
  'storage.tenantSettings': 's',
  'storage.saveTenantSettings': 's o',
  'storage.tenantKey': 's',
  'storage.setTenantKey': 's s0',
  'storage.startRun': 'o',
  'storage.finishRun': 's o',
  'storage.rateRun': 's s s n0 s?',
  'storage.saveStep': 'o',
  'storage.listRuns': 's o',
  'storage.getRun': 's s',
  'storage.runningRuns': 's s d',
  'storage.threadRun': 's d',
  'storage.addUsage': 'a',
  'storage.usage': 's s s',
  'storage.budgets': 's s',
  'storage.lastAudit': 's',
  'storage.appendAudit': 'o',
  'storage.listAudit': 's o',
  'storage.auditRange': 's n n',
  'storage.eraseAudit': 's s?',
  'storage.addCardEvent': 'o',
  'storage.listCardEvents': 's o',
  'storage.dashboardRows': 's s n',
  'storage.addMiss': 'o',
  'storage.listMisses': 's o',
  'storage.addSeenControls': 'o',
  'storage.listSeenControls': 's',
  'storage.hideSeenControl': 's o',
  'storage.wipe': 's s?',
  'storage.listMemories': 's s',
  'storage.listBusinessMemories': 's',
  'storage.saveMemory': 'o',
  'storage.updateMemory': 's s o',
  'storage.deleteMemory': 's s',
  'storage.usedMemories': 's a',
  'storage.saveReport': 'o',
  'storage.getReport': 's s s',
  'storage.reportVersions': 's s s',
  'queue.enqueue': 's o',
  'queue.waiting': 'n',
  'queue.claim': 's s n',
  'queue.claimNext': 's n',
  'queue.renew': 's s n',
  'queue.release': 's s',
  'queue.requestStop': 's s s?',
  'queue.state': 's',
  'queue.active': 's',
  'queue.addEvents': 's n n a',
  'queue.events': 's n n',
  'files.put': 'o',
  'files.get': 's s',
  'files.removeOlderThan': 'd',
  'files.removeFor': 's s?',
} as const

export type MethodName = keyof typeof METHODS

const fits = (kind: string, v: unknown): boolean =>
  kind === 's' ? typeof v === 'string'
    : kind === 'n' ? typeof v === 'number' && Number.isFinite(v)
    : kind === 'd' ? v instanceof Date
    : kind === 'a' ? Array.isArray(v)
    : v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Uint8Array)

/** Whether these arguments fit the call. Returns what is wrong, or null. */
export function checkArgs(method: MethodName, args: unknown[]): string | null {
  const spec = METHODS[method].split(' ')
  if (args.length > spec.length) return 'too many arguments'
  for (const [i, s] of spec.entries()) {
    const v = args[i]
    if (v === undefined) { if (s.endsWith('?')) continue; return `argument ${i + 1} is missing` }
    if (v === null) { if (s.endsWith('0')) continue; return `argument ${i + 1} is null` }
    if (!fits(s[0]!, v)) return `argument ${i + 1} is the wrong kind`
  }
  return null
}
