const BASE = 'https://app.invalid'

/**
 * Whether `path` is a path inside the app (e.g. '/orders/142?unpaid=yes'), safe to hand to the app's router. The
 * same check as @teovo/server's isAppPath: the panel runs it again before onAction, so a link from an older server
 * or an app's own code can't open another site.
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
