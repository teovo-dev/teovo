import type { ReactNode } from 'react'
import { ChatColumns } from './columns.js'
import { themeStyle, type Theme } from './sheet.js'

export interface AssistantPageProps {
  /** The chat itself: <AssistantPanel />. */
  children: ReactNode
  theme?: Theme
  /** The header's title. Default: the assistant's name from the server's config, else "Assistant". */
  header?: ReactNode
  /** Earlier chats in a column on the left, with New chat and search (on screens 900px and wider). Default true. */
  threads?: boolean
  /** A What I remember button in the header, when the server has memory on. Default true. */
  memory?: boolean
  /** Shows a close button in the header (e.g. to go back to the app's last screen). */
  onClose?: () => void
  className?: string
}

/**
 * The chat as a screen of its own, the way a chat app looks: earlier chats in a column on the left, the conversation
 * in a centred column, the header above it. It fills its container, so give that a height (e.g. the app's main area
 * or 100dvh). Needs AssistantProvider; put <AssistantPanel /> inside.
 */
export function AssistantPage(props: AssistantPageProps) {
  return (
    <div className={`tv-sheet-root tv-chat-page ${props.className ?? ''}`} data-theme={props.theme?.mode} data-tv-blur={props.theme?.blur ? '' : undefined} style={themeStyle(props.theme)}>
      <ChatColumns threads={props.threads} header={{ title: props.header, memory: props.memory, onClose: props.onClose }}>{props.children}</ChatColumns>
    </div>
  )
}
