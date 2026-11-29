// Many failed sign-ins from one address are someone guessing tokens. After `limit` failures in `windowMs`, that
// address is refused with 429 before identify runs, until the window has passed, and the app's alerts hear about it
// once. Counted per server, in memory: a cheap brake, not a replacement for the app's own sign-in protection.

export interface SignInRules {
  /** Failed sign-ins (identify returned null) from one address before it is refused for a while. Default 20. */
  limit?: number
  /** The window they are counted in, and how long the address is refused. Default 10 minutes. */
  windowMs?: number
  /**
   * Who is signing in, as a string: the person's address as your own proxy reports it. Only your app knows which
   * header its proxy sets and that clients can't set it themselves, so nothing is counted until you say: give a key,
   * or set createAssistant's `trustProxy` ('cloudflare' reads cf-connecting-ip; true reads the last address in
   * x-forwarded-for, the one your proxy added). A header a client can set would let anyone dodge the brake, or
   * lock someone else out by sending their address.
   */
  key?: (req: Request) => string | null | undefined
}

const MAX_KEYS = 10_000

/** The person's address, read the way `trustProxy` says to trust; null when it says not to trust any header. */
export function proxyAddress(req: Request, trustProxy: boolean | 'cloudflare' | undefined): string | null {
  if (trustProxy === 'cloudflare') return req.headers.get('cf-connecting-ip')
  if (trustProxy === true) return req.headers.get('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean).at(-1) ?? null
  return null
}

export function signInGuard(rules: SignInRules, onLimit: (failures: number, windowMs: number) => void, now: () => number = Date.now) {
  const limit = rules.limit ?? 20
  const windowMs = rules.windowMs ?? 10 * 60_000
  const keyOf = rules.key ?? (() => null)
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
