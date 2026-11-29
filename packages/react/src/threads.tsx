import { Fragment, useState } from 'react'
import { useAssistant, useThreads } from './provider.js'
import type { ThreadSummary } from './types.js'

export interface ThreadListProps {
  /** Called after a conversation opens, e.g. to switch back to the chat view. */
  onOpen?: (id: string) => void
  limit?: number
  /** A box above the list that finds conversations by their title or words. Default true. */
  search?: boolean
  /** Language for the day headings and times, e.g. 'en-IN'. Default: the browser's. */
  locale?: string
  className?: string
}

const DAY = 86_400_000
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** "Today", "Yesterday", or the date; and the time for today's, the date otherwise. */
function when(iso: string, locale?: string, now = new Date()): { day: string; time: string } {
  const d = new Date(iso)
  const ago = (startOfDay(now) - startOfDay(d)) / DAY
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d)
  if (ago <= 0) return { day: 'Today', time }
  if (ago === 1) return { day: 'Yesterday', time }
  if (ago < 7) return { day: 'Earlier this week', time: new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(d) }
  const sameYear = d.getFullYear() === now.getFullYear()
  return { day: 'Older', time: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(d) }
}

/** Earlier conversations, one row per chat, grouped by day: tap one to continue it, or remove it from the list. */
export function ThreadList(props: ThreadListProps) {
  const { openThread, threadId } = useAssistant()
  const [query, setQuery] = useState('')
  const { threads, error, archive, rename, pin } = useThreads(props.limit, query)
  const [naming, setNaming] = useState<{ id: string; title: string } | null>(null)
  const saveName = () => {
    if (!naming) return
    const { id, title } = naming
    setNaming(null)
    if (title.trim()) rename(id, title.trim()).catch((e: Error) => setFailed(e.message))
  }
  const [failed, setFailed] = useState<string>()
  const search = props.search === false ? null : (
    <input type="search" className="tv-threads-search" placeholder="Search conversations" aria-label="Search conversations"
      value={query} onChange={(e) => setQuery(e.target.value)} />
  )
  if (error) return <>{search}<div className="tv-error" role="alert">{error}</div></>
  if (!threads.length) {
    return <>{search}<div className={`tv-threads tv-empty ${props.className ?? ''}`}>{query.trim() ? `No conversations with “${query.trim()}”.` : 'No earlier conversations.'}</div></>
  }
  let lastDay = ''
  return (
    <>
    {search}
    <ul className={`tv-threads ${props.className ?? ''}`} aria-label="Earlier conversations">
      {failed ? <li className="tv-error" role="alert">{failed}</li> : null}
      {threads.map((t: ThreadSummary) => {
        const w = when(t.updatedAt || t.createdAt, props.locale)
        const group = t.pinned ? 'Pinned' : w.day
        const heading = group !== lastDay ? group : null
        lastDay = group
        return (
          <Fragment key={t.id}>
            {heading ? <li className="tv-threads-day" role="presentation">{heading}</li> : null}
            <li aria-current={t.id === threadId ? 'true' : undefined} data-pinned={t.pinned ? 'true' : undefined}>
              {naming?.id === t.id ? (
                <input className="tv-thread-name" aria-label="New name" value={naming.title} autoFocus maxLength={80} onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setNaming({ id: t.id, title: e.target.value })} onBlur={saveName}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') setNaming(null) }} />
              ) : (
                <button type="button" className="tv-thread" onClick={() => openThread(t.id).then(() => { setFailed(undefined); props.onOpen?.(t.id) }, (e: Error) => setFailed(e.message))}>
                  <span className="tv-thread-title">{t.title || 'Untitled conversation'}</span>
                  <span className="tv-thread-time" aria-hidden="true">{w.time}</span>
                </button>
              )}
              <button type="button" className="tv-thread-remove tv-thread-act" aria-label={`${t.pinned ? 'Unpin' : 'Pin'} ${t.title || 'conversation'}`} title={t.pinned ? 'Unpin' : 'Pin to the top'}
                aria-pressed={!!t.pinned} onClick={() => pin(t.id, !t.pinned).catch((e: Error) => setFailed(e.message))}>{t.pinned ? '★' : '☆'}</button>
              <button type="button" className="tv-thread-remove tv-thread-act" aria-label={`Rename ${t.title || 'conversation'}`} title="Rename"
                onClick={() => setNaming({ id: t.id, title: t.title ?? '' })}>✎</button>
              <button type="button" className="tv-thread-remove" aria-label={`Remove ${t.title || 'conversation'}`} title="Remove" onClick={() => archive(t.id).catch((e: Error) => setFailed(e.message))}>×</button>
            </li>
          </Fragment>
        )
      })}
    </ul>
    </>
  )
}
