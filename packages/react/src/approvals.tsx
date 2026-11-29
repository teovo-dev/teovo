import { useCallback, useEffect, useState } from 'react'
import { useAssistant } from './provider.js'
import type { Card } from './types.js'

/** A change someone asked for that waits for this person's approval (GET …/approvals). */
export type ApprovalRequest = Card & { requestedBy: string }

export interface ApprovalsProps {
  /** Show the name the app knows a person by, instead of their user id. */
  userName?: (userId: string) => string
  /** Called after each decision, e.g. to reload a screen. */
  onDecided?: (card: Card, decision: 'approve' | 'reject') => void
  className?: string
}

/**
 * The changes waiting for this person to approve: cards whose applier has `approval`, asked for by someone else.
 * Approve applies the change as the approver; Reject sets it aside. For an app's owner or admin screen.
 */
export function Approvals(props: ApprovalsProps) {
  const { request } = useAssistant()
  const [items, setItems] = useState<ApprovalRequest[] | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()

  const load = useCallback(async () => {
    try {
      const res = await request('/approvals')
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not load the requests.')
      setItems(((await res.json()) as { approvals: ApprovalRequest[] }).approvals)
      setError(undefined)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [request])
  useEffect(() => { void load() }, [load])

  async function decide(card: ApprovalRequest, decision: 'approve' | 'reject') {
    setBusy(card.id)
    try {
      const res = await request(`/cards/${encodeURIComponent(card.id)}/${decision}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'That didn’t work.')
      props.onDecided?.(card, decision)
      setItems((list) => (list ?? []).filter((c) => c.id !== card.id))
      setError(undefined)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(undefined) }
  }

  const name = (id: string) => props.userName?.(id) ?? id
  return (
    <section className={`tv-approvals${props.className ? ` ${props.className}` : ''}`} aria-label="Changes waiting for approval">
      {error ? <p className="tv-error" role="alert">{error}</p> : null}
      {items === null ? <p className="tv-muted">Loading…</p> : !items.length ? <p className="tv-muted">Nothing waits for your approval.</p> : (
        <ul>
          {items.map((c) => (
            <li key={c.id} className="tv-approval">
              <div className="tv-approval-title">{c.title}</div>
              <div className="tv-muted">Asked by {name(c.requestedBy)}{c.untrustedSources?.length ? ` · after reading ${c.untrustedSources.join(', ')}` : ''}</div>
              {c.after ? (
                <dl className="tv-approval-change">
                  {Object.keys(c.after).map((k) => (
                    <div key={k}><dt>{k}</dt><dd>{c.before && k in c.before ? `${String(c.before[k] ?? '—')} → ` : ''}{String(c.after![k] ?? '—')}</dd></div>
                  ))}
                </dl>
              ) : null}
              {c.lines?.length ? <ul className="tv-approval-lines">{c.lines.map((l, i) => <li key={i}>{typeof l === 'string' ? l : JSON.stringify(l)}</li>)}</ul> : null}
              <div className="tv-card-buttons">
                <button type="button" disabled={busy === c.id} onClick={() => void decide(c, 'approve')}>Approve</button>
                <button type="button" disabled={busy === c.id} onClick={() => void decide(c, 'reject')}>Reject</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
