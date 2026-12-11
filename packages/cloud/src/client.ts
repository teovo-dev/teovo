import type { FileStore, RunQueue, Storage } from '@teovo/server'
import { sealedStorage } from './seal.js'
import { DATA_PATH, decode, encode, type MethodName } from './wire.js'

export interface CloudOptions {
  /** The project's secret key. A server key: never put it in front-end code. Required. */
  key: string
  /**
   * Where the data service is, e.g. `https://data.example.com`. Must be `https` (plain `http` only for the local
   * machine). Required: there is no default while the service is in private beta.
   */
  url: string
  /**
   * The app's own secret, at least 32 characters, kept in the app and never sent. It signs cards, queued jobs and
   * tenant settings before they are stored and checks them when they come back, so the store can't change what the
   * app acts on. A list rotates: the first signs, any may check. Required for `cloudStorage`; `cloudFiles` ignores it.
   */
  secret?: string | readonly string[]
  /** How long one call may take before it fails, in milliseconds. Default 30 000. */
  timeoutMs?: number
  /** The fetch to use. Default: the runtime's own. */
  fetch?: (req: Request) => Promise<Response>
}

/** A call the data service refused or couldn't do. `code` is the service's own (e.g. 'unauthorized', 'not_supported'). */
export class CloudError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); this.name = 'CloudError' }
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]'])

function caller(o: CloudOptions) {
  if (typeof (globalThis as { document?: unknown }).document !== 'undefined') throw new Error('teovo cloud: the project key is a server key; cloudStorage and cloudFiles can\'t run in a browser')
  if (!o.key || typeof o.key !== 'string') throw new Error('teovo cloud: key is missing')
  let base: URL
  try { base = new URL(o.url) } catch { throw new Error('teovo cloud: url is missing or not an address') }
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && (LOCAL.has(base.hostname) || base.hostname.endsWith('.localhost')))) throw new Error('teovo cloud: url must be https')
  if (base.username || base.password || base.search || base.hash) throw new Error('teovo cloud: url must be an address only, with no sign-in, query or fragment')
  const endpoint = base.href.replace(/\/$/, '') + DATA_PATH
  const send = o.fetch ?? ((req: Request) => fetch(req))
  const timeoutMs = o.timeoutMs ?? 30_000

  // One try per call, never sent again here: a write sent twice could be counted twice (usage, a queue claim).
  return async (method: MethodName, args: unknown[]): Promise<unknown> => {
    let n = args.length
    while (n > 0 && args[n - 1] === undefined) n--
    const res = await send(new Request(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${o.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ m: method, a: encode(args.slice(0, n)) }),
      // Never followed: a redirect comes back as it is and is refused below, so the key goes nowhere else. 'manual'
      // and not 'error', which Cloudflare Workers doesn't have.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    }))
    type Answer = { r?: unknown; error?: { code?: unknown; message?: unknown } } | null
    const body = await res.json().catch(() => null) as Answer   // not JSON: handled below
    if (!res.ok || !body || typeof body !== 'object') {
      const e = body?.error
      throw new CloudError(typeof e?.message === 'string' ? e.message : `The data service answered ${res.status}.`, typeof e?.code === 'string' ? e.code : 'failed', res.status)
    }
    return decode(body.r)
  }
}

const STORAGE = [
  'getThread', 'createThread', 'listThreads', 'searchThreads', 'setThreadTitle', 'updateThread', 'setThreadSummary', 'archiveThread',
  'listMessages', 'saveMessages', 'removeMessagesFrom', 'saveCard', 'getCard', 'listCards', 'getTenantCard', 'listWaitingCards', 'updateCard',
  'tenantSettings', 'saveTenantSettings', 'tenantKey', 'setTenantKey', 'startRun', 'finishRun', 'rateRun', 'saveStep', 'listRuns', 'getRun',
  'runningRuns', 'threadRun', 'addUsage', 'usage', 'budgets', 'lastAudit', 'appendAudit', 'listAudit', 'auditRange', 'eraseAudit',
  'addCardEvent', 'listCardEvents', 'dashboardRows', 'addMiss', 'listMisses', 'wipe', 'listMemories', 'listBusinessMemories', 'saveMemory',
  'updateMemory', 'deleteMemory', 'usedMemories', 'saveReport', 'getReport', 'reportVersions', 'addSeenControls', 'listSeenControls', 'hideSeenControl',
] as const satisfies readonly (keyof Storage)[]
const QUEUE = ['enqueue', 'waiting', 'claim', 'claimNext', 'renew', 'release', 'requestStop', 'state', 'active', 'addEvents', 'events'] as const satisfies readonly (keyof RunQueue)[]
const FILES = ['put', 'get', 'removeOlderThan', 'removeFor'] as const satisfies readonly (keyof FileStore)[]

// A new Storage, RunQueue or FileStore method fails the build here until it is added above and to METHODS in wire.ts.
type Covered<All, Listed> = Exclude<All, Listed> extends never ? true : { missing: Exclude<All, Listed> }
const _storage: Covered<keyof Storage, typeof STORAGE[number] | 'queue'> = true
const _queue: Covered<keyof RunQueue, typeof QUEUE[number]> = true
const _files: Covered<keyof FileStore, typeof FILES[number]> = true
void _storage; void _queue; void _files

const remote = <T>(call: ReturnType<typeof caller>, group: 'storage' | 'queue' | 'files', names: readonly string[]) =>
  Object.fromEntries(names.map((n) => [n, (...args: unknown[]) => call(`${group}.${n}` as MethodName, args)])) as T

/**
 * Teovo's storage, kept by Teovo Cloud instead of the app's own tables: conversations, cards, the run log, usage,
 * settings, the audit trail, memory, reports and the long-run queue. No migrations. Give it to `createAssistant` as
 * `storage`. Each call is one HTTPS request; a call that fails throws `CloudError` and is not sent again. Cards,
 * queued jobs and tenant settings are signed with `secret` (see `sealedStorage`); one that was changed in the store
 * is refused with `SealError`.
 */
export function cloudStorage(options: CloudOptions & { secret: string | readonly string[] }): Storage & { queue: RunQueue } {
  const call = caller(options)
  if (options.secret === undefined) throw new Error('teovo cloud: secret is missing. cloudStorage signs cards, queued jobs and settings with a secret only your app holds')
  return sealedStorage({ ...remote<Storage>(call, 'storage', STORAGE), queue: remote<RunQueue>(call, 'queue', QUEUE) }, options.secret)
}

/** Pictures and documents kept by Teovo Cloud. Give it to `createAssistant` as `files: { store: cloudFiles(…) }`. */
export function cloudFiles(options: CloudOptions): FileStore {
  return remote<FileStore>(caller(options), 'files', FILES)
}
