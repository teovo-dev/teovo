import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAssistant } from './provider.js'

/** What GET …/settings/model-key answers: never the key, only its provider and last 4 characters. */
export interface ModelKeyInfo { provider: string; label: string; last4: string; setAt: string }

export interface ModelKeySettingsProps {
  /** Language for the date, e.g. 'en-IN'. Default: the browser's. */
  locale?: string
  className?: string
}

/**
 * For an app's settings screen (admins): paste the team's own model key so its assistant runs on it and is billed to
 * it. The server checks the key with a tiny call before saving, stores it encrypted, and never sends it back.
 * Needs createAssistant's `tenantKeys`.
 */
export function ModelKeySettings(props: ModelKeySettingsProps) {
  const { request } = useAssistant()
  const [key, setKey] = useState<ModelKeyInfo | null>()
  const [providers, setProviders] = useState<{ id: string; label: string }[]>([])
  const [provider, setProvider] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState<'save' | 'remove'>()
  const [error, setError] = useState<string>()
  const [problem, setProblem] = useState<string>()

  const take = useCallback(async (res: Response) => {
    const body = (await res.json().catch(() => ({}))) as { key?: ModelKeyInfo | null; providers?: { id: string; label: string }[]; problem?: string; error?: string }
    if (!res.ok) throw new Error(body.error ?? 'The model key could not be loaded.')
    setKey(body.key ?? null)
    setProblem(body.problem)
    if (body.providers) { setProviders(body.providers); setProvider((p) => p || body.providers![0]?.id || '') }
  }, [])
  useEffect(() => { request('/settings/model-key').then(take).catch((e: Error) => setError(e.message)) }, [request, take])

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy('save')
    setError(undefined)
    try {
      await take(await request('/settings/model-key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider, apiKey }) }))
      setApiKey('')
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(undefined) }
  }
  async function remove() {
    setBusy('remove')
    setError(undefined)
    try { await take(await request('/settings/model-key', { method: 'DELETE' })) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(undefined) }
  }

  const date = (iso: string) => { try { return new Intl.DateTimeFormat(props.locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) } catch { return iso.slice(0, 10) } }
  return (
    <div className={`tv-runs tv-key ${props.className ?? ''}`}>
      {key === undefined && !error ? <div className="tv-runs-empty">Loading…</div> : null}
      {key ? (
        <div className="tv-key-current">
          <div><b>{key.label}</b> key <code>••••{key.last4}</code><div className="tv-runs-muted">Added {date(key.setAt)}. Your team’s assistant runs on this key and is billed to it.</div></div>
          <button type="button" className="tv-runs-btn" disabled={busy !== undefined} onClick={() => void remove()}>{busy === 'remove' ? 'Removing…' : 'Remove'}</button>
        </div>
      ) : key === null ? <p className="tv-runs-muted">No key of your own: the assistant runs on the app’s.</p> : null}
      {problem ? <div className="tv-error" role="alert">{problem}</div> : null}
      {key !== undefined ? (
        <form className="tv-key-form" onSubmit={save} aria-label="Model key">
          {providers.length > 1 ? (
            <select value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Provider">
              {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          ) : null}
          <input type="password" autoComplete="off" spellCheck={false} placeholder={key ? 'Paste a new key to replace it' : `Paste your ${providers.find((p) => p.id === provider)?.label ?? ''} key`}
            aria-label="Key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          <button type="submit" className="tv-runs-btn" disabled={!apiKey.trim() || busy !== undefined}>{busy === 'save' ? 'Checking…' : 'Save'}</button>
        </form>
      ) : null}
      {error ? <div className="tv-error" role="alert">{error}</div> : null}
    </div>
  )
}
