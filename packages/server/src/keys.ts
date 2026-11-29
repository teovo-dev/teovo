// A tenant's own model key: a business pastes its own provider key, and its replies run on it and are billed to it.
// The key is encrypted with the app's secret before it is stored (AES-GCM), is never sent back to the browser (only its
// last 4 characters), and is checked with a tiny call before it is saved.
import { generateText } from 'ai'
import type { LanguageModelV4 } from '@ai-sdk/provider'

export interface TenantKeys {
  /**
   * Encrypts the keys at rest: at least 32 characters, kept out of the database (an environment variable).
   * To rotate it, give a list, new secret first: `[env.KEY_SECRET, env.OLD_KEY_SECRET]`. New keys are sealed with the
   * first; a key sealed with an older one still opens, and is sealed again with the first the next time it is read.
   * Drop the old secret once every tenant has been read (or after `rotateTenantKeys`). Changing the secret without
   * listing the old one makes every stored key unreadable: those tenants go back to the app's models.
   */
  secret: string | readonly string[]
  /**
   * The providers a tenant may bring a key for, each turning the key into the models its replies use, tried in order.
   * E.g. `{ google: { label: 'Google Gemini', models: (key) => [createGoogleGenerativeAI({ apiKey: key })('gemini-2.5-flash')] } }`.
   */
  providers: Record<string, { label?: string; models: (apiKey: string) => LanguageModelV4[] }>
  /** Try a new key with a tiny call before saving it, so a typo is caught at once. Default true. */
  check?: boolean
}

/** What the browser is told about a tenant's key: never the key itself. */
export interface KeyInfo { provider: string; label: string; last4: string; setAt: string }

interface Sealed { provider: string; apiKey: string; setAt: string }

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function aesKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error('tenantKeys.secret must be at least 32 characters')
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** Encrypt a key for storage: "v1:<iv>:<ciphertext>", bound to the tenant (a row copied to another tenant won't open). */
export async function sealKey(secret: string, tenantId: string, k: Sealed): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(tenantId) }, await aesKey(secret), new TextEncoder().encode(JSON.stringify(k)))
  return `v1:${b64(iv)}:${b64(new Uint8Array(data))}`
}

/** The stored key, or null when it can't be read (another secret, another tenant, damaged). */
export async function openKey(secret: string, tenantId: string, sealed: string): Promise<Sealed | null> {
  try {
    const [v, iv, data] = sealed.split(':')
    if (v !== 'v1' || !iv || !data) return null
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: new TextEncoder().encode(tenantId) }, await aesKey(secret), unb64(data))
    const k = JSON.parse(new TextDecoder().decode(plain)) as Sealed
    return typeof k.apiKey === 'string' && typeof k.provider === 'string' ? k : null
  } catch { return null }
}

/** The secrets, newest first; checked once when the assistant is made. */
export function secretsOf(keys: Pick<TenantKeys, 'secret'>): string[] {
  const list = typeof keys.secret === 'string' ? [keys.secret] : [...keys.secret]
  if (!list.length || list.some((s) => typeof s !== 'string' || s.length < 32)) throw new Error('createAssistant: tenantKeys.secret must be at least 32 characters (each one, when rotating)')
  return list
}

/**
 * Open a stored key with any of the secrets. When it opened with an older one, `resealed` is the same key sealed
 * with the newest, for the caller to store.
 */
export async function openAny(secrets: readonly string[], tenantId: string, sealed: string): Promise<{ key: Sealed; resealed?: string } | null> {
  for (const [i, secret] of secrets.entries()) {
    const key = await openKey(secret, tenantId, sealed)
    if (key) return i === 0 ? { key } : { key, resealed: await sealKey(secrets[0]!, tenantId, key) }
  }
  return null
}

export const keyInfo = (keys: TenantKeys, k: Sealed): KeyInfo =>
  ({ provider: k.provider, label: keys.providers[k.provider]?.label ?? k.provider, last4: k.apiKey.slice(-4), setAt: k.setAt })

/** A tiny call with the new key; throws a sentence for the admin when the provider refuses it. */
export async function checkKey(models: LanguageModelV4[]): Promise<void> {
  try {
    await generateText({ model: models[0]!, prompt: 'Reply with the word OK.', maxRetries: 0 })
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    throw new Error(status === 400 || status === 401 || status === 403
      ? 'The provider refused this key. Check that it was copied whole and that it is allowed to use the model.'
      : `The key could not be checked: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`)
  }
}
