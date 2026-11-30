import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4StreamPart } from '@ai-sdk/provider'

/** The tool the model answers with when `replyTool` is on. */
export const REPLY_TOOL = 'reply'

/** What the model is told when `replyTool` is on (in place of the follow-ups rule). */
export const REPLY_TOOL_RULE = 'Answer the user by calling reply with your words, once you have what you need from the other tools. ' +
  'In that same turn, call any show_ or open_screen tools the answer needs, and give reply up to 3 follow_ups: short questions ' +
  '(under 60 characters, in the user\'s words and language) they are likely to ask next. Never call reply together with a tool that reads or changes data.'

const replyTool = {
  type: 'function' as const,
  name: REPLY_TOOL,
  description: 'Send your answer to the user. Its text is shown as your reply, word for word. Call it last, with any show_ or open_screen tools in the same turn.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      text: { type: 'string' as const, description: 'Your answer, as the user will read it.' },
      follow_ups: { type: 'array' as const, items: { type: 'string' as const }, description: 'Up to 3 short questions the user may ask next, e.g. "Who else owes money?"' },
    },
    required: ['text'],
    additionalProperties: false,
  },
}

/** Tools that only show something: they may come in the same turn as the answer. */
const shows = (name: string) => name.startsWith('show_') || name === 'open_screen' || name === 'suggest_follow_ups'

/**
 * A model that answers through a tool call instead of plain text. Some models (Gemini) never write words in a turn that
 * calls a tool, so a reply that shows a card or offers follow-ups takes one more round just for its sentence. With
 * this, the answer, its views and its follow-ups come in one turn: the `reply` call is turned back into the reply's
 * text (and a suggest_follow_ups call), so the rest of Teovo sees an ordinary answer. A `reply` sent beside a tool that
 * reads or changes data is dropped: the model still has work to do, and answers on a later turn.
 */
export function withReplyTool(model: LanguageModelV4): LanguageModelV4 {
  const prepare = (options: LanguageModelV4CallOptions): LanguageModelV4CallOptions => {
    const tools = options.tools ?? []
    // No tools, or tools turned off for this call: an ordinary text answer.
    if (!tools.length || options.toolChoice?.type === 'none' || tools.some((t) => t.name === REPLY_TOOL)) return options
    return { ...options, tools: [...tools, replyTool] }
  }
  const hasFollowUps = (options: LanguageModelV4CallOptions) => (options.tools ?? []).some((t) => t.name === 'suggest_follow_ups')
  const answerOf = (input: string): { text: string; followUps: string[] } | null => {
    try {
      const v = JSON.parse(input || '{}') as { text?: unknown; follow_ups?: unknown }
      if (typeof v.text !== 'string' || !v.text.trim()) return null
      return { text: v.text, followUps: Array.isArray(v.follow_ups) ? v.follow_ups.filter((q): q is string => typeof q === 'string') : [] }
    } catch { return null }
  }
  return {
    ...model,
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    async doGenerate(options) {
      const opts = prepare(options)
      const r = await model.doGenerate(opts)
      const calls = r.content.filter((c): c is Extract<LanguageModelV4Content, { type: 'tool-call' }> => c.type === 'tool-call')
      const reply = calls.find((c) => c.toolName === REPLY_TOOL)
      if (!reply) return r
      const others = calls.filter((c) => c !== reply)
      const answer = others.every((c) => shows(c.toolName)) ? answerOf(reply.input) : null
      const content: LanguageModelV4Content[] = r.content.filter((c) => c !== reply)
      if (answer) {
        content.push({ type: 'text', text: answer.text })
        if (hasFollowUps(opts) && !others.some((c) => c.toolName === 'suggest_follow_ups')) {
          content.push({ type: 'tool-call', toolCallId: `${reply.toolCallId}-follow-ups`, toolName: 'suggest_follow_ups', input: JSON.stringify({ questions: answer.followUps }) })
        }
      }
      const toolsLeft = content.some((c) => c.type === 'tool-call')
      return { ...r, content, finishReason: toolsLeft ? r.finishReason : { ...r.finishReason, unified: 'stop' } }
    },
    async doStream(options) {
      const opts = prepare(options)
      const r = await model.doStream(opts)
      const replyIds = new Set<string>()
      const held: LanguageModelV4StreamPart[] = []   // tool calls, held to see whether a reply came with them
      let reply: { toolCallId: string; input: string } | null = null
      const stream = r.stream.pipeThrough(new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(part, out) {
          if ((part.type === 'tool-input-start' && part.toolName === REPLY_TOOL)) { replyIds.add(part.id); return }
          if ((part.type === 'tool-input-delta' || part.type === 'tool-input-end') && replyIds.has(part.id)) return
          if (part.type === 'tool-call' && part.toolName === REPLY_TOOL) { reply = { toolCallId: part.toolCallId, input: part.input }; return }
          if (part.type === 'tool-call') { held.push(part); return }
          if (part.type === 'finish') {
            const calls = held as Extract<LanguageModelV4StreamPart, { type: 'tool-call' }>[]
            const r0 = reply as { toolCallId: string; input: string } | null
            const answer = r0 && calls.every((c) => shows(c.toolName)) ? answerOf(r0.input) : null
            for (const c of held) out.enqueue(c)
            if (answer && r0) {
              const id = `${r0.toolCallId}-text`
              out.enqueue({ type: 'text-start', id })
              out.enqueue({ type: 'text-delta', id, delta: answer.text })
              out.enqueue({ type: 'text-end', id })
              if (hasFollowUps(opts) && !calls.some((c) => c.toolName === 'suggest_follow_ups')) {
                out.enqueue({ type: 'tool-call', toolCallId: `${r0.toolCallId}-follow-ups`, toolName: 'suggest_follow_ups', input: JSON.stringify({ questions: answer.followUps }) })
              }
            }
            const toolsLeft = held.length > 0 || Boolean(answer && hasFollowUps(opts))
            out.enqueue(toolsLeft || !r0 ? part : { ...part, finishReason: { ...part.finishReason, unified: 'stop' } })
            return
          }
          out.enqueue(part)
        },
      }))
      return { ...r, stream }
    },
  }
}
