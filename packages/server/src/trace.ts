import type { RunDetail } from './storage.js'

/**
 * A run as an OpenTelemetry trace, in OTLP JSON (what an OTLP/HTTP collector takes at /v1/traces, and what Jaeger,
 * Grafana Tempo, Honeycomb or Langfuse import). One root span for the run and one child span per step, named and
 * tagged after OpenTelemetry's generative-AI conventions (gen_ai.*). The trace id is the run id.
 */
export interface OtlpTrace { resourceSpans: unknown[] }

type Attr = { key: string; value: { stringValue: string } | { intValue: string } | { boolValue: boolean } }
const attrs = (o: Record<string, string | number | boolean | undefined | null>): Attr[] => Object.entries(o)
  .filter(([, v]) => v !== undefined && v !== null && v !== '')
  .map(([key, v]) => ({ key, value: typeof v === 'number' ? { intValue: String(Math.round(v)) } : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) } }))

const nanos = (ms: number) => `${BigInt(Math.round(ms)) * 1_000_000n}`
const hex = (n: number) => n.toString(16).padStart(16, '0')
const text = (v: unknown) => (v === undefined ? undefined : typeof v === 'string' ? v : JSON.stringify(v))

/** Status codes: 1 OK, 2 ERROR. */
const status = (error?: string) => (error ? { code: 2, message: error.slice(0, 500) } : { code: 1 })

/**
 * `content` (default true): tool inputs and results, the refused replies, error text of steps and the rating note.
 * With false the trace keeps names, timings, statuses, models, tokens and ids only.
 */
export function runTrace(run: RunDetail, opts: { service?: string; content?: boolean } = {}): OtlpTrace {
  const content = opts.content !== false
  const traceId = run.id.replace(/-/g, '').toLowerCase()
  const start = Date.parse(run.startedAt)
  const lastStep = run.steps.reduce((t, s) => Math.max(t, s.at ? Date.parse(s.at) : 0), 0)
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Math.max(start, lastStep)
  const rootId = hex(1)
  const failed = run.status === 'failed' ? run.error ?? 'failed' : undefined
  const root = {
    traceId, spanId: rootId, name: `chat${run.model ? ` ${run.model}` : ''}`, kind: 1,
    startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(end),
    attributes: attrs({
      'gen_ai.operation.name': 'chat', 'gen_ai.request.model': run.model, 'gen_ai.response.model': run.model,
      'gen_ai.usage.input_tokens': run.usage.input_tokens, 'gen_ai.usage.output_tokens': run.usage.output_tokens,
      'gen_ai.conversation.id': run.threadId,
      'teovo.run.status': run.status, 'teovo.tenant.id': run.tenantId, 'teovo.user.id': run.userId,
      'teovo.prompt.version': run.promptVersion, 'teovo.mode': run.mode, 'teovo.rating': run.rating ?? undefined, 'teovo.rating.note': content ? run.ratingNote : undefined,
      'teovo.usage.messages': run.usage.messages, 'teovo.usage.neurons': run.usage.neurons,
    }),
    status: status(failed),
  }
  const spans = run.steps.map((s, i) => {
    const stepEnd = s.at ? Date.parse(s.at) : end
    const isCheck = s.type === 'check' || s.type === 'limit'
    return {
      traceId, spanId: hex(i + 2), parentSpanId: rootId, kind: 1,
      name: isCheck ? `check ${s.name}` : `execute_tool ${s.name}`,
      startTimeUnixNano: nanos(Math.max(start, stepEnd - s.durationMs)), endTimeUnixNano: nanos(stepEnd),
      attributes: attrs(isCheck
        ? { 'teovo.check.name': s.name, 'teovo.check.refused': content ? text(s.input) : undefined, 'teovo.check.problem': content ? s.error : undefined }
        : {
            'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': s.name, 'gen_ai.tool.call.id': s.toolCallId,
            'gen_ai.tool.call.arguments': content ? text(s.input) : undefined, 'gen_ai.tool.call.result': content ? text(s.output) : undefined, 'teovo.step.truncated': s.truncated || undefined,
          }),
      // A refused reply is not an error of the run; a tool that threw is.
      status: isCheck ? { code: 0 } : s.error && !content ? { code: 2 } : status(s.error),
    }
  })
  return {
    resourceSpans: [{
      resource: { attributes: attrs({ 'service.name': opts.service ?? 'teovo' }) },
      scopeSpans: [{ scope: { name: '@teovo/server' }, spans: [root, ...spans] }],
    }],
  }
}

/** Sending each reply's trace to a collector as it ends (createAssistant `traces`). */
export interface TraceExport {
  /**
   * Where each trace goes: `postTrace(url)` posts it to an OTLP/HTTP collector. It also gets whose run it was, so the
   * app can skip some (return without sending) or pick a destination per tenant. Errors in it go to on.error; the
   * reply is not affected.
   */
  send: (trace: OtlpTrace, run: { runId: string; threadId: string; tenantId: string; userId: string; status: RunDetail['status'] }) => void | Promise<void>
  /**
   * Also send what was said and read: tool inputs and results (as the run log has them, so after `redact`), refused
   * replies, tool error text and rating notes. Default false: the collector gets names, timings, statuses, models,
   * tokens and the tenant, user, conversation and run ids only, so the app's data stays in the app.
   */
  content?: boolean
  /** The trace's service.name. Default: the assistant's name, or 'teovo'. */
  service?: string
}

/**
 * Send traces to an OTLP/HTTP collector as JSON: `url` is its full traces address, e.g.
 * 'https://otlp.example.com/v1/traces' (an OpenTelemetry Collector, Grafana Tempo, Honeycomb, Langfuse…), `headers`
 * its key. Gives up after `timeoutMs` (default 10 seconds).
 */
export function postTrace(url: string, options: { headers?: Record<string, string>; timeoutMs?: number } = {}): TraceExport['send'] {
  return async (trace) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...options.headers }, body: JSON.stringify(trace), signal: AbortSignal.timeout(options.timeoutMs ?? 10_000) })
    if (!res.ok) throw new Error(`Trace collector answered ${res.status}`)
  }
}
