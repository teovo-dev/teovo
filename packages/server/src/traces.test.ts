import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage, type RunDetail } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool, type Identity } from './tools'
import { postTrace, runTrace, type OtlpTrace, type TraceExport } from './trace'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }

type Span = { traceId: string; name: string; attributes: { key: string; value: Record<string, unknown> }[]; status: { code: number; message?: string } }
const spansOf = (t: OtlpTrace) => (t.resourceSpans[0] as { scopeSpans: { spans: Span[] }[] }).scopeSpans[0]!.spans
const attr = (s: Span, key: string) => { const v = s.attributes.find((a) => a.key === key)?.value; return v && Object.values(v)[0] }
const serviceOf = (t: OtlpTrace) => (t.resourceSpans[0] as { resource: { attributes: { key: string; value: { stringValue: string } }[] } }).resource.attributes.find((a) => a.key === 'service.name')?.value.stringValue

/** A step with token counts, as a real model reports them. */
const counted = (step: Step): Step => ({ parts: step.parts.map((p) => (p.type === 'finish' ? { ...p, usage: { inputTokens: { total: 40, noCache: 40, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 7, text: 7, reasoning: undefined } } } : p)) })

async function until(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 5))
  }
}

function app(steps: Step[], traces: Partial<TraceExport> = {}, extra: Partial<AssistantConfig> = {}) {
  const sent: { trace: OtlpTrace; run: Parameters<TraceExport['send']>[1] }[] = []
  const errors: unknown[] = []
  const storage = memoryStorage()
  const teovo = createAssistant({
    identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, name: 'Oven Help',
    tools: [
      defineTool({ name: 'find_customer', kind: 'read', description: 'A customer', input: z.object({ name: z.string() }), run: ({ name }) => ({ name, phone: '98200 11223', due: 250 }) }),
      defineTool({ name: 'broken', kind: 'read', description: 'Fails', input: z.object({}), run: () => { throw new Error('Riya Sharma has no ledger') } }),
    ],
    redact: { fields: ['phone'] },
    models: [scriptedModel(steps, { modelId: 'gemini-test' })],
    traces: { send: (trace, run) => { sent.push({ trace, run }) }, ...traces },
    on: { error: (e) => errors.push(e) },
    ...extra,
  })
  return { teovo, storage, sent, errors }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('trace export', () => {
  it('sends one trace per reply when it ends, without what was said or read', async () => {
    const { teovo, sent, errors } = app([counted(callTool('find_customer', { name: 'Riya Sharma' })), counted(say('Riya owes 250.')), say('Hello!')])
    const out = await chat(teovo, 'what does Riya Sharma owe?')
    expect(out.text).toBe('Riya owes 250.')
    await until(() => sent.length === 1)
    const { trace, run } = sent[0]!
    expect(run).toMatchObject({ tenantId: 'shop', userId: 'nisha', threadId: out.threadId, status: 'done' })
    expect(serviceOf(trace)).toBe('Oven Help')
    const spans = spansOf(trace)
    expect(spans.map((s) => s.name)).toEqual(['chat gemini-test', 'execute_tool find_customer'])
    expect(new Set(spans.map((s) => s.traceId))).toEqual(new Set([run.runId.replace(/-/g, '')]))
    // The finished run: its status, and the tokens counted after it was closed.
    expect(attr(spans[0]!, 'teovo.run.status')).toBe('done')
    expect(attr(spans[0]!, 'teovo.usage.messages')).toBe('1')
    expect(attr(spans[0]!, 'gen_ai.usage.input_tokens')).toBe('80')
    expect(attr(spans[0]!, 'gen_ai.usage.output_tokens')).toBe('14')
    expect(attr(spans[0]!, 'teovo.user.id')).toBe('nisha')
    // Names and timings only: no input, no result, no question, no answer.
    expect(attr(spans[1]!, 'gen_ai.tool.name')).toBe('find_customer')
    expect(attr(spans[1]!, 'gen_ai.tool.call.arguments')).toBeUndefined()
    expect(attr(spans[1]!, 'gen_ai.tool.call.result')).toBeUndefined()
    const all = JSON.stringify(trace)
    for (const word of ['Riya', 'Sharma', 'owe', 'phone', 'due']) expect(all).not.toContain(word)
    // One per reply.
    await chat(teovo, 'hi')
    await until(() => sent.length === 2)
    expect(sent[1]!.run.runId).not.toBe(run.runId)
    expect(errors).toEqual([])
  })

  it('with content, sends tool inputs and results as the run log has them (redacted)', async () => {
    const { teovo, sent } = app([callTool('find_customer', { name: 'Riya Sharma' }), say('Riya owes 250.')], { content: true, service: 'oven-assistant' })
    await chat(teovo, 'what does Riya Sharma owe?')
    await until(() => sent.length === 1)
    const tool = spansOf(sent[0]!.trace)[1]!
    expect(attr(tool, 'gen_ai.tool.call.arguments')).toBe('{"name":"Riya Sharma"}')
    expect(String(attr(tool, 'gen_ai.tool.call.result'))).toContain('"due":250')
    expect(JSON.stringify(sent[0]!.trace)).not.toContain('98200 11223')
    expect(serviceOf(sent[0]!.trace)).toBe('oven-assistant')
  })

  it('a failed tool is an error span, with its words only when content is sent', async () => {
    const steps = () => [callTool('broken', {}), say('I could not read that.')]
    const off = app(steps())
    await chat(off.teovo, 'ledger?')
    await until(() => off.sent.length === 1)
    expect(spansOf(off.sent[0]!.trace)[1]!.status).toEqual({ code: 2 })
    expect(JSON.stringify(off.sent[0]!.trace)).not.toContain('Riya')
    const on = app(steps(), { content: true })
    await chat(on.teovo, 'ledger?')
    await until(() => on.sent.length === 1)
    expect(spansOf(on.sent[0]!.trace)[1]!.status).toMatchObject({ code: 2, message: expect.stringContaining('no ledger') })
  })

  it('a collector that fails or is slow does not touch the reply; the error goes to on.error', async () => {
    const failing = app([say('Hello!')], { send: () => { throw new Error('Trace collector answered 503') } })
    expect((await chat(failing.teovo, 'hi')).text).toBe('Hello!')
    await until(() => failing.errors.length === 1)
    expect(String(failing.errors[0])).toContain('503')
    // Slow: the reply's stream ends without waiting for it.
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let done = false
    const slow = app([say('Hello!')], { send: async () => { await held; done = true } })
    expect((await chat(slow.teovo, 'hi')).text).toBe('Hello!')
    expect(done).toBe(false)
    release()
    await until(() => done)
  })

  it('on Workers the send is kept alive through the ExecutionContext', async () => {
    const { teovo, sent } = app([say('Hello!')])
    const kept: Promise<unknown>[] = []
    const res = await teovo.fetch(new Request('https://teovo.test/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'hi' }] } }),
    }), { waitUntil: (p) => { kept.push(p) } })
    await res.text()
    expect(kept).toHaveLength(1)
    await Promise.all(kept)
    expect(sent).toHaveLength(1)
  })

  it('a reply the app starts has sent its trace by the time start() returns', async () => {
    const { teovo, sent } = app([say('Three orders today.')])
    const r = await teovo.start({ identity: nisha, text: 'Morning check', db: null })
    expect(r.status).toBe('done')
    expect(sent.map((s) => s.run.runId)).toEqual([r.runId])
  })

  it('long runs send it once, after the run is finished in the log', async () => {
    const { teovo, sent, storage } = app([callTool('find_customer', { name: 'Riya' }), say('Riya owes 250.')], {}, { runs: { heartbeatMs: 10, pollMs: 10, flushMs: 5, asUser: () => null } })
    expect((await chat(teovo, 'what does Riya owe?')).text).toBe('Riya owes 250.')
    await until(() => sent.length === 1)
    const { run, trace } = sent[0]!
    expect(run.status).toBe('done')
    expect((await storage.getRun!('shop', run.runId))!.finishedAt).toBeTruthy()
    expect(spansOf(trace).map((s) => s.name)).toEqual(['chat gemini-test', 'execute_tool find_customer'])
    await new Promise((r) => setTimeout(r, 50))
    expect(sent).toHaveLength(1)
  })

  it('needs a storage with a run log to read, and a send', () => {
    const { getRun: _g, ...noLog } = memoryStorage()
    const make = (extra: Partial<AssistantConfig>) => () => createAssistant({ identify: () => nisha, asUser: () => null, instructions: '', storage: memoryStorage(), tools: [], models: [scriptedModel([])], ...extra })
    expect(make({ storage: noLog, traces: { send: () => {} } })).toThrow(/traces needs a storage/)
    expect(make({ traces: {} as TraceExport })).toThrow(/traces needs send/)
  })

  it('the audit lists traces that carry content as a check', () => {
    const rules = (traces: TraceExport) => createAssistant({ identify: () => nisha, asUser: () => null, instructions: '', storage: memoryStorage(), tools: [], models: [scriptedModel([])], traces }).audit().map((f) => `${f.level}:${f.rule}`)
    expect(rules({ send: () => {}, content: true })).toContain('check:traces-with-content')
    expect(rules({ send: () => {} })).not.toContain('check:traces-with-content')
  })
})

describe('runTrace without content', () => {
  it('keeps names, timings and ids; drops inputs, results, refused replies, step errors and the rating note', () => {
    const run: RunDetail = {
      id: '0b5c1d4e-8a6f-4c2b-9d1e-3f7a5b9c2d10', threadId: 't1', tenantId: 'shop', userId: 'nisha', model: 'gemini-test', status: 'done',
      startedAt: '2026-12-04T10:00:00.000Z', finishedAt: '2026-12-04T10:00:03.000Z', rating: -1, ratingNote: 'wrong customer', question: 'who owes?',
      usage: { messages: 1, input_tokens: 120, output_tokens: 30 },
      steps: [
        { runId: 'r', seq: 1, type: 'tool', name: 'list_orders', toolCallId: 'c1', input: { unpaid: true }, output: [{ customer: 'Riya' }], truncated: false, durationMs: 400, at: '2026-12-04T10:00:01.000Z' },
        { runId: 'r', seq: 2, type: 'tool', name: 'ledger', toolCallId: 'c2', input: {}, truncated: false, error: 'Riya has no ledger', durationMs: 100, at: '2026-12-04T10:00:02.000Z' },
        { runId: 'r', seq: 3, type: 'check', name: 'no-claims', input: 'I refunded Riya.', error: 'It says a change is done.', truncated: false, durationMs: 0, at: '2026-12-04T10:00:02.500Z' },
      ],
    }
    const lean = runTrace(run, { content: false })
    const text = JSON.stringify(lean)
    for (const word of ['Riya', 'wrong customer', 'unpaid', 'refunded', 'It says', 'who owes']) expect(text).not.toContain(word)
    const spans = spansOf(lean)
    expect(spans.map((s) => s.name)).toEqual(['chat gemini-test', 'execute_tool list_orders', 'execute_tool ledger', 'check no-claims'])
    expect(spans.map((s) => s.status.code)).toEqual([1, 1, 2, 0])
    expect(attr(spans[0]!, 'teovo.rating')).toBe('-1')
    expect(attr(spans[0]!, 'gen_ai.usage.input_tokens')).toBe('120')
    // The download (and runTrace by default) still has all of it.
    const full = JSON.stringify(runTrace(run))
    for (const word of ['Riya has no ledger', 'wrong customer', 'I refunded Riya.']) expect(full).toContain(word)
  })
})

describe('postTrace', () => {
  it('posts the trace as JSON with the collector\'s headers, and throws on a refusal', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    let status = 200
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}', { status }) })
    const trace: OtlpTrace = { resourceSpans: [{ scopeSpans: [] }] }
    const who = { runId: 'r', threadId: 't', tenantId: 'shop', userId: 'nisha', status: 'done' as const }
    const send = postTrace('https://otlp.example.test/v1/traces', { headers: { authorization: 'Bearer k' } })
    await send(trace, who)
    expect(calls[0]!.url).toBe('https://otlp.example.test/v1/traces')
    expect(calls[0]!.init.method).toBe('POST')
    expect(calls[0]!.init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer k' })
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(trace)
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal)
    status = 401
    await expect(send(trace, who)).rejects.toThrow('Trace collector answered 401')
  })
})
