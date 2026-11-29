// Many failed sign-ins from one address are someone guessing tokens. After `limit` failures in `windowMs`, that
// address is refused with 429 before identify runs, until the window has passed, and the app's alerts hear about it
// once. Counted per server, in memory: a cheap brake, not a replacement for the app's own sign-in protection.

export interface SignInRules {
  /** Failed sign-ins (identify returned null) from one address before it is refused for a while. Default 20. */
  limit?: number
  /** The window they are counted in, and how long the address is refused. Default 10 minutes. */
  windowMs?: number
  /**
   * Who is signing in, as a string, e.g. the address the app's proxy reports. Default: the first of cf-connecting-ip,
   * x-real-ip and x-forwarded-for. With none of those (and no key of yours), nothing is counted.
   */
  key?: (req: Request) => string | null | undefined
}

const MAX_KEYS = 10_000

export function defaultSignInKey(req: Request): string | null {
  return req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null
}

export function signInGuard(rules: SignInRules, onLimit: (failures: number, windowMs: number) => void, now: () => number = Date.now) {
  const limit = rules.limit ?? 20
  const windowMs = rules.windowMs ?? 10 * 60_000
  const keyOf = rules.key ?? defaultSignInKey
  const failures = new Map<string, number[]>()
  const recent = (key: string) => {
    const t = now()
    const list = (failures.get(key) ?? []).filter((at) => at > t - windowMs)
    if (list.length) failures.set(key, list); else failures.delete(key)
    return list
  }
  return {
    /** This address has failed too often lately: refuse it without asking identify. */
    blocked(req: Request): boolean {
      const key = keyOf(req)
      return !!key && recent(key).length >= limit
    },
    /** identify said no. */
    failed(req: Request): void {
      const key = keyOf(req)
      if (!key) return
      const list = recent(key)
      list.push(now())
      failures.delete(key)
      failures.set(key, list)   // newest last, so the oldest key goes first when there are too many
      if (failures.size > MAX_KEYS) failures.delete(failures.keys().next().value!)
      if (list.length === limit) onLimit(list.length, windowMs)
    },
  }
}
