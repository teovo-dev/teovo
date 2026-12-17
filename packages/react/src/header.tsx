import type { ReactNode } from 'react'
import { headerIcons, SPARKLE } from './icons.js'
import { useAssistant } from './provider.js'

export interface AssistantHeaderProps {
  /** The chat's name. Default: the name from the server's config, else "Assistant". "Earlier chats" while the history shows. */
  title?: ReactNode
  /** A History button that switches the panel to the earlier conversations and back. Default true. */
  history?: boolean
  /** A What I remember button, when the server has memory on, with a dot while lessons wait to be kept. Default true. */
  memory?: boolean
  /** The current layout and how to change it: shows the dock / float switch. Omitted: no switch. */
  layout?: 'panel' | 'floating'
  onLayout?: (layout: 'panel' | 'floating') => void
  /**
   * Whether the chat fills the screen, and how to change it: shows a full-screen button (leave full screen while it
   * fills it). Omitted: no button. While full, the dock / float switch is hidden.
   */
  full?: boolean
  onFull?: (full: boolean) => void
  /**
   * The History button only on narrow screens, where a column of earlier chats beside the chat doesn't fit
   * (AssistantPage and the full-screen sheet show that column on wide ones). Default false.
   */
  historyNarrowOnly?: boolean
  /** Shows a close button. */
  onClose?: () => void
  className?: string
}

/**
 * The chat's top bar: its name, History (earlier conversations), the dock / float switch, full screen and close. AssistantSheet
 * draws it; put it above AssistantPanel yourself when the chat has a place of its own (a full page, a side column).
 */
export function AssistantHeader(props: AssistantHeaderProps) {
  const { view, setView, policy, memoryWaiting } = useAssistant()
  const history = view === 'history' && props.history !== false
  const memory = view === 'memory' && props.memory !== false
  const report = view === 'report'
  return (
    <div className={`tv-header ${props.className ?? ''}`}>
      <span className="tv-header-mark" aria-hidden="true">{SPARKLE}</span>
      <div className="tv-header-title">{history ? 'Earlier chats' : memory ? 'What I remember' : report ? 'Report' : props.title ?? policy.name ?? 'Assistant'}</div>
      {report ? (
        <button type="button" className="tv-header-btn" onClick={() => setView('chat')} aria-label="Back to chat" title="Back to chat">{headerIcons.back}</button>
      ) : null}
      {props.memory !== false && policy.memory && !history && !report ? (
        <button type="button" className="tv-header-btn tv-header-memory" aria-pressed={memory} onClick={() => setView(memory ? 'chat' : 'memory')}
          aria-label={memory ? 'Back to chat' : memoryWaiting ? `What I remember (${memoryWaiting} to review)` : 'What I remember'}
          title={memory ? 'Back to chat' : 'What I remember'}>
          {memory ? headerIcons.back : headerIcons.memory}
          {!memory && memoryWaiting ? <span className="tv-dot" aria-hidden="true" /> : null}
        </button>
      ) : null}
      {props.history !== false && !memory && !report ? (
        <button type="button" className={props.historyNarrowOnly && !history ? 'tv-header-btn tv-header-history-narrow' : 'tv-header-btn'} aria-pressed={history} onClick={() => setView(history ? 'chat' : 'history')}
          aria-label={history ? 'Back to chat' : 'Earlier chats'} title={history ? 'Back to chat' : 'Earlier chats'}>
          {history ? headerIcons.back : headerIcons.history}
        </button>
      ) : null}
      {props.layout && props.onLayout && !props.full ? (
        <button type="button" className="tv-header-btn tv-header-layout" onClick={() => props.onLayout!(props.layout === 'panel' ? 'floating' : 'panel')}
          aria-label={props.layout === 'panel' ? 'Float the chat as a window' : 'Dock the chat on the right'}
          title={props.layout === 'panel' ? 'Float as a window' : 'Dock on the right'}>
          {props.layout === 'panel' ? headerIcons.float : headerIcons.dock}
        </button>
      ) : null}
      {props.onFull ? (
        <button type="button" className="tv-header-btn tv-header-full" aria-pressed={!!props.full} onClick={() => props.onFull!(!props.full)}
          aria-label={props.full ? 'Leave full screen' : 'Make the chat full screen'} title={props.full ? 'Leave full screen' : 'Full screen'}>
          {props.full ? headerIcons.shrink : headerIcons.expand}
        </button>
      ) : null}
      {props.onClose ? (
        <button type="button" className="tv-header-btn tv-sheet-close" aria-label={`Close ${policy.name ?? 'assistant'}`} onClick={props.onClose}>
          {headerIcons.close}
        </button>
      ) : null}
    </div>
  )
}
