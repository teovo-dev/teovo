import type { Action } from './tools.js'

const BASE = 'https://app.invalid'

/**
 * Whether `path` is a path inside the app (e.g. '/orders/142?unpaid=yes'), safe to hand to the app's router.
 *
 * Browsers read some paths as another site: '//evil.test', '/\evil.test' (a backslash counts as a slash) and
 * '/\t/evil.test' (tabs and newlines are dropped) all open https://evil.test/. So a path must start with one '/', and
 * may not hold a backslash, a control character or any whitespace; and read against a made-up origin it must stay
 * on that origin.
 */
export function isAppPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 2000 || path[0] !== '/' || path[1] === '/') return false
  if (/[\\\u0000- \u007f-\u009f\s]/.test(path)) return false
  try { return new URL(path, BASE).origin === BASE } catch { return false }
}

/** A `{ label, to }` link with a real label and an app path, or undefined. */
export function appLink(link: unknown): { label: string; to: string } | undefined {
  const l = link as { label?: unknown; to?: unknown } | null | undefined
  if (!l || typeof l.label !== 'string' || !l.label.trim() || !isAppPath(l.to)) return undefined
  return { label: l.label.slice(0, 60), to: l.to.slice(0, 300) }
}

/** An action tool's button, or null when it would open something that isn't an app path ('navigate' with a bad `to`). */
export function appAction(action: Action): Action | null {
  if (action?.action === 'navigate' && !isAppPath(action.args?.to)) return null
  return action
}

/**
 * A request's parameters: the query string, and for a POST its JSON body too (the panel POSTs what it would have put
 * in a query string, so a screen's title or a search doesn't end up in logs and history). The body wins.
 */
export async function paramsOf(req: Request): Promise<URLSearchParams> {
  const q = new URL(req.url).searchParams
  if (req.method !== 'POST') return q
  let body: Record<string, unknown> | null = null
  try { body = await req.clone().json() as Record<string, unknown> | null } catch { /* no body, or not JSON: the query alone */ }
  if (body && typeof body === 'object') {
    for (const [k, v] of Object.entries(body)) if (typeof v === 'string' || typeof v === 'number') q.set(k, String(v))
  }
  return q
}
