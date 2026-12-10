import { useCallback, useEffect, useState } from 'react'
import { useAssistant } from './provider.js'

/** One label of the screen map, as GET …/screens/seen answers it. */
export interface SeenButton {
  screen: string; title: string; label: string; people: number; records: number
  firstAt: string; lastAt: string; hidden: boolean; told: boolean; withRecord: boolean
}

export interface ScreenMapProps {
  /** Language for dates, e.g. 'en-IN'. Default: the browser's. */
  locale?: string
  className?: string
}

/**
 * For an app's admin screen: buttons people saw on the app's screens that the screens' `actions` don't name
 * (decision 0008), with how many people saw each and whether the assistant is told about it. Hide keeps one from the
 * assistant. Each row is also a to-do for the developer: add it to that screen's actions, with a tool or onScreen.
 * Needs an admin (dashboard power to see, settings power to hide) and a storage that keeps the map.
 */
export function ScreenMap(props: ScreenMapProps) {
  const { request } = useAssistant()
  const [data, setData] = useState<{ controls: SeenButton[]; people: number; records: number; model: boolean }>()
  const [error, setError] = useState<string>()
  const load = useCallback(async () => {
    setError(undefined)
    try {
      const res = await request('/screens/seen')
      const body = (await res.json().catch(() => ({}))) as { controls?: SeenButton[]; people?: number; records?: number; model?: boolean; error?: string }
      if (!res.ok || !body.controls) throw new Error(body.error ?? 'The screen map could not be loaded.')
      setData({ controls: body.controls, people: body.people ?? 3, records: body.records ?? 3, model: body.model !== false })
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [request])
  useEffect(() => { void load() }, [load])

  const hide = async (b: SeenButton, hidden: boolean) => {
    setError(undefined)
    const res = await request('/screens/seen/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ screen: b.screen, label: b.label, hidden }) })
    if (!res.ok) { setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'That could not be changed.'); return }
    void load()
  }
  const when = (iso: string) => new Date(iso).toLocaleDateString(props.locale, { day: 'numeric', month: 'short' })
  const state = (b: SeenButton) => {
    if (b.hidden) return 'Hidden from the assistant'
    if (b.told) return 'The assistant knows it is here'
    if (!data?.model) return 'Listed for you only'
    const more = [
      b.people < data.people ? `${data.people - b.people} more ${data.people - b.people === 1 ? 'person' : 'people'}` : '',
      b.withRecord && b.records < data.records ? `${data.records - b.records} more record${data.records - b.records === 1 ? '' : 's'}` : '',
    ].filter(Boolean).join(' and ')
    return more ? `Waiting for ${more} to see it` : 'Waiting'
  }

  return (
    <div className={`tv-runs tv-screen-map ${props.className ?? ''}`}>
      {error ? <div className="tv-error" role="alert">{error}</div> : null}
      {!data && !error ? <div className="tv-runs-empty">Loading…</div> : null}
      {data && !data.controls.length ? <p className="tv-runs-empty">Every button people have seen is known to the assistant.</p> : null}
      {data?.controls.length ? (
        <div className="tv-runs-wrap">
          <table className="tv-runs-table">
            <thead><tr><th>Screen</th><th>Button</th><th>Seen by</th><th>Assistant</th><th aria-label="Hide" /></tr></thead>
            <tbody>
              {data.controls.map((b) => (
                <tr key={`${b.screen}\u0000${b.label}`}>
                  <td>{b.title}</td>
                  <td>{b.label}</td>
                  <td>{b.people} {b.people === 1 ? 'person' : 'people'}{b.withRecord ? `, ${b.records} record${b.records === 1 ? '' : 's'}` : ''}<br /><small className="tv-runs-muted">since {when(b.firstAt)}</small></td>
                  <td>{state(b)}</td>
                  <td><button type="button" className="tv-runs-btn" onClick={() => void hide(b, !b.hidden)}>{b.hidden ? 'Show' : 'Hide'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}
