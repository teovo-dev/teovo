import { useCallback, useEffect, useState } from 'react'
import { useAssistant } from './provider.js'

/** One memory as GET …/memories sends it. */
export interface MemoryItem {
  id: string
  text: string
  business: boolean
  status: 'active' | 'suggested'
  createdBy: string
  createdRole?: string
  createdAt: string
  /** Outside text read in the conversation it came from. */
  outside?: string[]
  uses: number
  lastUsedAt?: string
  /** Given to every reply, before the ones picked for the question. */
  pinned?: boolean
  /** No reply has used it for a long while (the server's memory.staleDays, 90): worth a look. */
  stale?: boolean
}

export interface MemoryListProps {
  /** Only the business-wide memories, for an admin screen. Default: everything this person can see. */
  businessOnly?: boolean
  /** Language for dates, e.g. 'en-IN'. Default: the server's, else the browser's. */
  locale?: string
  /** A person's name from their id, for who wrote a business memory. Default: the id. */
  userName?: (userId: string) => string
  className?: string
}

/**
 * What the assistant remembers: lessons it noticed (keep or drop), this person's own memories, and the business-wide
 * ones (admins edit and remove those). The panel shows it under What I remember; put `<MemoryList businessOnly />` on
 * an app's admin screen. Needs createAssistant's `memory`.
 */
export function MemoryList(props: MemoryListProps) {
  const { request, policy, refreshMemory } = useAssistant()
  const [items, setItems] = useState<MemoryItem[]>()
  const [canEdit, setCanEdit] = useState(false)
  const [error, setError] = useState<string>()
  const [editing, setEditing] = useState<{ id: string; text: string }>()
  const [busy, setBusy] = useState<string>()

  const load = useCallback(async () => {
    const res = await request('/memories')
    const body = (await res.json().catch(() => ({}))) as { memories?: MemoryItem[]; canEditBusiness?: boolean; error?: string }
    if (!res.ok) throw new Error(body.error ?? 'What the assistant remembers could not be loaded.')
    setItems(body.memories ?? [])
    setCanEdit(Boolean(body.canEditBusiness))
  }, [request])
  useEffect(() => { load().catch((e: Error) => setError(e.message)) }, [load])

  async function change(m: MemoryItem, how: { keep?: true; text?: string; pinned?: boolean } | 'delete') {
    setBusy(m.id)
    setError(undefined)
    try {
      const res = await request(`/memories/${encodeURIComponent(m.id)}`, how === 'delete'
        ? { method: 'DELETE' }
        : { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(how) })
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'That could not be saved.')
      setEditing(undefined)
      await load()
      refreshMemory()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(undefined) }
  }

  const date = (iso: string) => new Intl.DateTimeFormat(props.locale ?? policy.locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso))
  if (!items) return <div className={`tv-memory ${props.className ?? ''}`}>{error ? <div className="tv-error" role="alert">{error}</div> : <p className="tv-memory-empty">Loading…</p>}</div>

  const shown = props.businessOnly ? items.filter((m) => m.business && m.status === 'active') : items
  const suggested = shown.filter((m) => m.status === 'suggested')
  const mine = shown.filter((m) => m.status === 'active' && !m.business)
  const shared = shown.filter((m) => m.status === 'active' && m.business)
  const editable = (m: MemoryItem) => (m.business && m.status === 'active' ? canEdit : true)

  const row = (m: MemoryItem) => (
    <li key={m.id} className="tv-memory-item" data-status={m.status}>
      {editing?.id === m.id ? (
        <form className="tv-memory-edit" onSubmit={(e) => { e.preventDefault(); void change(m, { text: editing.text }) }}>
          <input aria-label="What to remember" value={editing.text} maxLength={300} autoFocus onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setEditing({ id: m.id, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(undefined) }} />
          <button type="submit" className="tv-btn tv-btn-primary" disabled={busy === m.id}>Save</button>
          <button type="button" className="tv-btn" onClick={() => setEditing(undefined)}>Cancel</button>
        </form>
      ) : (
        <div className="tv-memory-text">{m.text}</div>
      )}
      <div className="tv-memory-meta">
        {m.business ? `${props.userName?.(m.createdBy) ?? m.createdBy}${m.createdRole ? ` (${m.createdRole})` : ''} · ` : ''}{date(m.createdAt)}
        {m.status === 'active' ? ` · used ${m.uses === 1 ? 'once' : `${m.uses} times`}` : ''}
        {m.pinned ? <span className="tv-memory-pinned"> · always used</span> : null}
        {m.stale ? <span className="tv-memory-stale"> · not used lately</span> : null}
        {m.outside?.length ? <span className="tv-memory-outside"> · after reading {m.outside.join(', ')}</span> : null}
      </div>
      {editing?.id !== m.id ? (
        <div className="tv-memory-actions">
          {m.status === 'suggested' ? (
            <>
              <button type="button" className="tv-btn tv-btn-primary" disabled={busy === m.id} onClick={() => void change(m, { keep: true })}>Keep</button>
              <button type="button" className="tv-btn" disabled={busy === m.id} onClick={() => void change(m, 'delete')}>Drop</button>
            </>
          ) : editable(m) ? (
            <>
              <button type="button" className="tv-btn" disabled={busy === m.id} aria-pressed={Boolean(m.pinned)} title={m.pinned ? 'Used in every reply. Press to use it only when it fits the question.' : 'Use it in every reply, not only when it fits the question.'}
                aria-label={`${m.pinned ? 'Stop always using' : 'Always use'} “${m.text}”`} onClick={() => void change(m, { pinned: !m.pinned })}>{m.pinned ? 'Unpin' : 'Pin'}</button>
              <button type="button" className="tv-btn" disabled={busy === m.id} aria-label={`Edit “${m.text}”`} onClick={() => setEditing({ id: m.id, text: m.text })}>Edit</button>
              <button type="button" className="tv-btn" disabled={busy === m.id} aria-label={`Forget “${m.text}”`} onClick={() => void change(m, 'delete')}>Forget</button>
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  )

  return (
    <div className={`tv-memory ${props.className ?? ''}`}>
      {error ? <div className="tv-error" role="alert">{error}</div> : null}
      {suggested.length ? (
        <section aria-label="To review">
          <h3 className="tv-memory-heading">Noticed in your chats: keep these?</h3>
          <ul className="tv-memory-list">{suggested.map(row)}</ul>
        </section>
      ) : null}
      {!props.businessOnly ? (
        <section aria-label="Yours">
          <h3 className="tv-memory-heading">Yours</h3>
          {mine.length ? <ul className="tv-memory-list">{mine.map(row)}</ul> : <p className="tv-memory-empty">Nothing yet. Say “remember …” in the chat.</p>}
        </section>
      ) : null}
      <section aria-label="For everyone">
        <h3 className="tv-memory-heading">For everyone{canEdit ? '' : ' (an admin can change these)'}</h3>
        {shared.length ? <ul className="tv-memory-list">{shared.map(row)}</ul> : <p className="tv-memory-empty">Nothing yet.</p>}
      </section>
    </div>
  )
}
