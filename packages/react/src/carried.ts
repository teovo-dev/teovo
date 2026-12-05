import type { TeovoMessage } from './types.js'

/**
 * A reply with text that carried on a cut-off reply joined to the text before it. When the provider cuts a reply off
 * at the model's output limit, the server carries it on once and marks the words that follow
 * (`providerMetadata.teovo.carriesOn`); drawn as they arrive, they would start a new paragraph mid-sentence. The
 * server saves the reply already joined, so this only matters while it is being written.
 */
export function joinCarriedOn(message: TeovoMessage): TeovoMessage {
  const marked = (p: TeovoMessage['parts'][number]) => p.type === 'text' && (p.providerMetadata?.teovo as { carriesOn?: unknown } | undefined)?.carriesOn === true
  if (!message.parts.some(marked)) return message
  const out: TeovoMessage['parts'] = []
  for (const p of message.parts) {
    if (p.type !== 'text' || !marked(p)) { out.push(p); continue }
    let i = out.length - 1
    while (i >= 0 && out[i]!.type === 'step-start') i--
    const before = out[i]
    if (before?.type === 'text') out[i] = { ...before, text: before.text + p.text }
    else out.push(p)
  }
  return { ...message, parts: out }
}
