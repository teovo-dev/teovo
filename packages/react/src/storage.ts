/**
 * What the panel keeps in this browser: unsent drafts, the open conversation, the phrases a person writes (for ↑ and
 * completions), which chips they tap, an accepted privacy notice, the layout. On a shared device these belong to
 * whoever is signed in, so the provider's `userKey` namespaces every key, and forgetAssistant() clears them all.
 */

/** Every key Teovo writes starts with one of these. */
const PREFIXES = ['teovo:', 'teovo-']
/** Keys the app chose (rememberThread), so forgetAssistant clears them too. */
const extra = new Set<string>()

/** A short, stable stand-in for the user key, so a user id or email isn't written into key names. */
function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}

/** The storage key for `name` ('teovo-draft:new') under this user: 'teovo-draft:new@u1x2y3', or `name` with no user. */
export function scopedKey(name: string, userKey?: string): string {
  return userKey ? `${name}@${hash(userKey)}` : name
}

/** Remember a key the app chose, so forgetAssistant clears it too. */
export function noteKey(key: string): void { extra.add(key) }

export type Where = 'local' | 'session'
/** Read and write browser storage; private mode or blocked storage just means nothing is remembered. */
export const store = {
  get: (s: Where, key: string): string | null => { try { return (s === 'local' ? localStorage : sessionStorage).getItem(key) } catch { return null } },
  set: (s: Where, key: string, value: string | null) => {
    try { const st = s === 'local' ? localStorage : sessionStorage; if (value === null) st.removeItem(key); else st.setItem(key, value) } catch { /* not remembered */ }
  },
}

/**
 * Clear everything Teovo kept in this browser, for every user: drafts, the remembered conversation, phrases, chip
 * taps, accepted notices and the layout. Call it when someone signs out, so the next person on the device starts
 * clean. `keys`: other keys to clear, e.g. a rememberThread key the app chose ('shop.chat.42'), for every user.
 */
export function forgetAssistant(opts: { keys?: readonly string[] } = {}): void {
  for (const where of ['local', 'session'] as const) {
    try {
      const st = where === 'local' ? localStorage : sessionStorage
      const gone: string[] = []
      for (let i = 0; i < st.length; i++) {
        const k = st.key(i)
        if (k && (PREFIXES.some((p) => k.startsWith(p)) || extra.has(k) || opts.keys?.some((o) => k === o || k.startsWith(`${o}@`)))) gone.push(k)
      }
      for (const k of gone) st.removeItem(k)
    } catch { /* storage off: nothing was kept */ }
  }
}
