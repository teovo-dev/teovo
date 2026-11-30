import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider'

/** A tool's schema without its "$schema" line: the model gains nothing from it. */
function lean(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || !('$schema' in schema)) return schema
  const { $schema: _, ...rest } = schema as Record<string, unknown>
  return rest
}

/**
 * A model sent tool schemas without their "$schema" line. The AI SDK puts one on every tool, which on an app with 80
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
    doGenerate: (o) => model.doGenerate(prepare(o)),
    doStream: (o) => model.doStream(prepare(o)),
  }
}
