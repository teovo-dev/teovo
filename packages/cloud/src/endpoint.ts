import type { FileStore, Storage } from '@teovo/server'
import { DATA_PATH, METHODS, checkArgs, decode, encode, type MethodName } from './wire.js'

/** What a key opens: one project's own storage, and its file store when it keeps files. */
export interface Project {
  id: string
  /** This project's storage and no other's, e.g. `postgresStorage` on a schema of its own. */
  storage: Storage
  files?: FileStore
}

export interface DataEndpointOptions {
  /**
   * The project a key belongs to, or null (answered 401). Look the key up by its hash; never keep keys as they are.
   * Everything that keeps projects apart is here: a call reaches only the storage this returns.
   */
  project: (key: string) => Project | null | Promise<Project | null>
  /** The largest request body read, in bytes. Default 25 MB (a picture is sent inside the call). */
  maxBytes?: number
  /**
   * Asked before a call is passed on, with its arguments already checked: return a refusal to stop it (e.g. a plan's
   * limit, on 'storage.startRun'), or nothing to let it through. If it throws, the call is refused as a failure.
   */
  guard?: (call: { projectId: string; method: MethodName; args: unknown[] }) => void | { status: number; code: string; message: string } | Promise<void | { status: number; code: string; message: string }>
  /** Called after every call a project made, for counting and timing. */
  onCall?: (call: { projectId: string; method: MethodName; ms: number; ok: boolean }) => void
  /** Called with the real error when a storage call failed. The caller is told only a fixed sentence and `ref`. */
  onError?: (error: unknown, call: { projectId: string; method: MethodName; ref: string }) => void
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const refuse = (status: number, code: string, message: string, more: Record<string, unknown> = {}) => json(status, { error: { code, message, ...more } })

/** The body as text, or null once it passes `max` bytes (the rest is not read). */
async function readText(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) { await reader.cancel().catch(() => {}); return null }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { all.set(c, at); at += c.byteLength }
  return new TextDecoder().decode(all)
}

/**
 * The server half of `cloudStorage` and `cloudFiles`: answers `POST …/v1/data`, finds the project from its key, and
 * passes one listed storage call to that project's storage. It takes a web `Request` and returns a `Response`.
 *
 * Refused before the storage is touched: no key or an unknown one (401), a request a browser sent (403: the key is a
 * server key), a call that isn't listed (404), arguments that don't fit (400), a body over `maxBytes` (413). A storage
 * error is answered with a fixed sentence, never the error's own words.
 */
export function dataEndpoint(options: DataEndpointOptions): (req: Request) => Promise<Response> {
  const maxBytes = options.maxBytes ?? 25 * 1024 * 1024
  return async (req) => {
    if (!new URL(req.url).pathname.endsWith(DATA_PATH)) return refuse(404, 'not_found', 'Not found.')
    if (req.method !== 'POST') return refuse(405, 'method', 'Use POST.')
    if (req.headers.has('origin')) return refuse(403, 'browser', 'This key is a server key. Call the data service from your server, not from a browser.')
    const key = /^Bearer ([\w.~+/=-]{1,200})$/.exec(req.headers.get('authorization') ?? '')?.[1]
    const project = key ? await options.project(key) : null
    if (!project) return refuse(401, 'unauthorized', 'The project key is missing or not known.')
    if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return refuse(415, 'content_type', 'Send JSON.')

    const text = await readText(req, maxBytes)
    if (text === null) return refuse(413, 'too_large', 'The call is too large.')
    let method: MethodName
    let args: unknown[]
    try {
      const body = JSON.parse(text) as { m?: unknown; a?: unknown }
      if (typeof body?.m !== 'string' || !Array.isArray(body.a)) throw new Error('shape')
      if (!Object.hasOwn(METHODS, body.m)) return refuse(404, 'unknown_method', 'There is no such call.')
      method = body.m as MethodName
      args = decode(body.a) as unknown[]
    } catch {
      return refuse(400, 'bad_request', 'The call could not be read.')
    }
    const wrong = checkArgs(method, args)
    if (wrong) return refuse(400, 'bad_arguments', `The call's arguments don't fit: ${wrong}.`)

    const [group, name] = method.split('.') as ['storage' | 'queue' | 'files', string]
    const target: object | undefined = group === 'storage' ? project.storage : group === 'queue' ? project.storage.queue : project.files
    const fn = target ? (target as Record<string, unknown>)[name] : undefined
    if (typeof fn !== 'function') return refuse(501, 'not_supported', 'This project\'s store does not support that call.')

    if (options.guard) {
      try {
        const no = await options.guard({ projectId: project.id, method, args })
        if (no) return refuse(no.status, no.code, no.message)
      } catch (error) {
        const ref = crypto.randomUUID()
        try { options.onError?.(error, { projectId: project.id, method, ref }) } catch { /* as below */ }
        return refuse(500, 'failed', 'The data service could not do that.', { ref })
      }
    }

    const started = Date.now()
    // Counting must never change the answer.
    const count = (ok: boolean) => { try { options.onCall?.({ projectId: project.id, method, ms: Date.now() - started, ok }) } catch { /* ignored */ } }
    try {
      const body = { r: encode(await (fn as (...a: unknown[]) => unknown).apply(target, args)) }
      count(true)
      return json(200, body)
    } catch (error) {
      const ref = crypto.randomUUID()
      count(false)
      try { options.onError?.(error, { projectId: project.id, method, ref }) } catch { /* the log failing changes nothing for the caller */ }
      return refuse(500, 'failed', 'The data service could not do that.', { ref })
    }
  }
}

export { DATA_PATH, METHODS, type MethodName } from './wire.js'
