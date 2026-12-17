import type { ReactNode } from 'react'
import { AssistantHeader, type AssistantHeaderProps } from './header.js'
import { headerIcons } from './icons.js'
import { useAssistant } from './provider.js'
import { ThreadList } from './threads.js'

/** The column of earlier chats: New chat, then the searchable list. */
function ThreadColumn() {
  const { newChat, setView, policy } = useAssistant()
  return (
    <nav className="tv-columns-threads" aria-label="Conversations">
      <button type="button" className="tv-columns-new" onClick={() => { newChat(); setView('chat') }}>
        {headerIcons.newChat}<span>New chat</span>
      </button>
      <ThreadList locale={policy.locale} onOpen={() => setView('chat')} />
    </nav>
  )
}

/**
 * Earlier chats on the left, the conversation in a centred column beside them. Used by AssistantPage and by
 * AssistantSheet's full-screen layout. Below 900px the column of chats is hidden and the header's History shows.
 */
export function ChatColumns(props: { header: Omit<AssistantHeaderProps, 'historyNarrowOnly'>; threads?: boolean; children: ReactNode }) {
  const threads = props.threads !== false && props.header.history !== false
  return (
    <div className="tv-columns" data-threads={threads ? '' : undefined}>
      {threads ? <ThreadColumn /> : null}
      <div className="tv-columns-main">
        <AssistantHeader {...props.header} historyNarrowOnly={threads} />
        <div className="tv-columns-body">{props.children}</div>
      </div>
    </div>
  )
}
