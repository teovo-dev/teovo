import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'

/** A tool's schema without its "$schema" line: the model gains nothing from it. */
function lean(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || !('$schema' in schema)) return schema
  const { $schema: _, ...rest } = schema as Record<string, unknown>
  return rest
}

/**
 * A model sent tool schemas without their "$schema" line (and that keeps to tools being off: see toolsOff). The AI SDK puts one on every tool, which on an app with 80
 * tools is about 4,000 characters of every request, paid for on every model call. Nothing else changes: the tools are
 * checked against their own schemas as before.
 */
export function withLeanTools(model: LanguageModelV4): LanguageModelV4 {
  const prepare = (o: LanguageModelV4CallOptions): LanguageModelV4CallOptions =>
    o.tools?.length ? { ...o, tools: o.tools.map((t) => (t.type === 'function' ? { ...t, inputSchema: lean(t.inputSchema) as typeof t.inputSchema } : t)) } : o
  return {
    ...model,
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    async doGenerate(o) {
      const r = await model.doGenerate(prepare(o))
      if (o.toolChoice?.type !== 'none' || !r.content.some((c) => c.type === 'tool-call')) return r
      return { ...r, content: r.content.filter((c) => c.type !== 'tool-call'), finishReason: { ...r.finishReason, unified: 'stop' } }
    },
    async doStream(o) {
      const r = await model.doStream(prepare(o))
      if (o.toolChoice?.type !== 'none') return r
      return { ...r, stream: r.stream.pipeThrough(toolsOff()) }
    },
  }
}

/**
 * With tools off (the last step of a reply, or the turn that asks for the answer in words), Gemini still sometimes calls
 * one (suggest_follow_ups most often), and the AI SDK then fails the whole reply. The call is dropped instead: the
 * words the model wrote are the answer.
 */
function toolsOff(): TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart> {
  const dropped = new Set<string>()
  let any = false
  return new TransformStream({
    transform(part, out) {
      if (part.type === 'tool-input-start') { dropped.add(part.id); return }
      if ((part.type === 'tool-input-delta' || part.type === 'tool-input-end') && dropped.has(part.id)) return
      if (part.type === 'tool-call') { any = true; return }
      if (part.type === 'finish' && (any || dropped.size)) { out.enqueue({ ...part, finishReason: { ...part.finishReason, unified: 'stop' } }); return }
      out.enqueue(part)
    },
  })
}
