import type { AssistantModelMessage, ModelMessage, ToolModelMessage } from 'ai'

/** What the model is told about a tool call that never ran. */
export const NOT_RUN = 'This call was not run: your turn ended before it could run, so nothing was done. Call it again if it is still needed.'

type Part = Exclude<AssistantModelMessage['content'], string>[number]
type Result = Extract<ToolModelMessage['content'][number], { type: 'tool-result' }>

/** A model turn with nothing in it: no words, no tool call (an empty text part, perhaps with a thought signature). */
const empty = (m: AssistantModelMessage) => (typeof m.content === 'string'
  ? !m.content.trim()
  : m.content.every((p: Part) => p.type === 'reasoning' || (p.type === 'text' && !p.text.trim())))

/**
 * Messages made safe to send to the model again, as the next round of a reply or the next message's history:
 * - Every tool call has a result. A turn can end without running its calls (the AI SDK runs them only after a step that
 *   finished with 'stop' or 'tool-calls'; Gemini's stream can end otherwise), and the AI SDK then refuses the whole
 *   request (MissingToolResultsError). Such a call is answered as not run (NOT_RUN), so the model can make it again.
 * - No empty model turn. Gemini can end a step with one empty text part and nothing else; sent back as the last turn,
 *   Gemini refuses it ("Requests ending with a model turn are not supported").
 */
export function readyForModel(messages: ModelMessage[]): ModelMessage[] {
  const answered = new Set<string>()
  for (const m of messages) {
    if (m.role === 'tool') for (const p of m.content) if (p.type === 'tool-result') answered.add(p.toolCallId)
  }
  const out: ModelMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.role !== 'assistant') { out.push(m); continue }
    if (empty(m)) continue
    out.push(m)
    if (typeof m.content === 'string') continue
    const missing: Result[] = m.content
      .filter((p): p is Extract<Part, { type: 'tool-call' }> => p.type === 'tool-call' && !p.providerExecuted && !answered.has(p.toolCallId))
      .map((p) => ({ type: 'tool-result', toolCallId: p.toolCallId, toolName: p.toolName, output: { type: 'error-text', value: NOT_RUN } }))
    if (!missing.length) continue
    for (const r of missing) answered.add(r.toolCallId)
    const next = messages[i + 1]
    // Results go right after the turn that made the calls, with any it already has.
    if (next?.role === 'tool') { out.push({ ...next, content: [...next.content, ...missing] }); i++ } else out.push({ role: 'tool', content: missing })
  }
  return out
}
