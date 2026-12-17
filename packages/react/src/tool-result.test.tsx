// @vitest-environment happy-dom
// Tool results handed to the app as a reply is written (onToolResult, useToolResult), against the real server handler.
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { createAssistant, defineTool, memoryStorage, ToolError, type AssistantConfig } from '@teovo/server'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AssistantPanel, AssistantProvider, useToolResult, type ToolResult } from './index'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
let calls = 0
let last: { model: MockLanguageModelV4; storage: ReturnType<typeof memoryStorage> }
/** One step in which the model calls these tools (each call with an id of its own, as a real model gives). */
const call = (...tools: [name: string, input: unknown][]) => streamOf([
  ...tools.map(([toolName, input]) => ({ type: 'tool-call', toolCallId: `call-${++calls}`, toolName, input: JSON.stringify(input) })),
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
])

const tools = [
  defineTool({ name: 'show_place', kind: 'read', description: 'Show a place on the map', input: z.object({ place: z.string() }),
    run: ({ place }) => ({ shown: place, at: { lat: 35.01, lng: 135.77 } }) }),
  defineTool({ name: 'compare', kind: 'read', description: 'Compare two places', input: z.object({ a: z.string(), b: z.string() }), run: ({ a, b }) => ({ compared: [a, b] }) }),
  defineTool({ name: 'find_guide', kind: 'read', description: 'A local guide', input: z.object({}), run: () => ({ name: 'Aiko', phone: '9876543210' }) }),
  defineTool({ name: 'closed', kind: 'read', description: 'Always refuses', input: z.object({}), run: () => { throw new ToolError('No map is set up.') } }),
]

function server(steps: ReturnType<typeof say>[], extra: Partial<AssistantConfig> = {}) {
  const model = new MockLanguageModelV4({ doStream: steps as never })
  const storage = memoryStorage()
  const teovo = createAssistant({
    identify: () => ({ tenantId: 'school-1', userId: 'u1', role: 'student' }), asUser: () => null,
    tools, instructions: 'Help.', storage, models: [model], ...extra,
  })
  last = { model, storage }
  return (async (input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
}

async function ask(text: string) {
  await userEvent.type(screen.getByLabelText('Message'), text)
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
}

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

describe('tool results reach the app while the reply is written', () => {
  it('onToolResult gets each tool call once, with its input and output, before the reply ends', async () => {
    const fetch = server([call(['show_place', { place: 'Kyoto' }]), say('Kyoto is on the map.')])
    const order: string[] = []
    const got: ToolResult[] = []
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={(r) => { got.push(r); order.push('tool') }} onReply={() => order.push('reply')}><AssistantPanel /></AssistantProvider>)
    await ask('show me Kyoto')
    await screen.findByText('Kyoto is on the map.')
    await waitFor(() => expect(order).toEqual(['tool', 'reply']))
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ name: 'show_place', input: { place: 'Kyoto' }, output: { shown: 'Kyoto', at: { lat: 35.01, lng: 135.77 } } })
    expect(got[0]!.id).toBeTruthy()
    expect(got[0]!.messageId).toBeTruthy()
  })

  it('useToolResult gets only its own tool, and nothing once its screen has closed', async () => {
    const fetch = server([call(['show_place', { place: 'Kyoto' }], ['compare', { a: 'Kyoto', b: 'Osaka' }]), say('Done.'), call(['show_place', { place: 'Nara' }]), say('Nara now.')])
    const map: unknown[] = []
    function MapScreen() { useToolResult<{ shown: string }>('show_place', (r) => map.push(r.output.shown)); return null }
    const all = vi.fn()
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={all}><MapScreen /><AssistantPanel /></AssistantProvider>)
    await ask('Kyoto or Osaka?')
    await screen.findByText('Done.')
    await waitFor(() => expect(all).toHaveBeenCalledTimes(2))
    expect(map).toEqual(['Kyoto'])
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={all}><AssistantPanel /></AssistantProvider>)
    await ask('and Nara?')
    await screen.findByText('Nara now.')
    await waitFor(() => expect(all).toHaveBeenCalledTimes(3))
    expect(map).toEqual(['Kyoto'])
  })

  it('a conversation opened again replays nothing; a new reply in it is handed over as usual', async () => {
    const fetch = server([call(['show_place', { place: 'Kyoto' }]), say('Kyoto is on the map.'), call(['show_place', { place: 'Nara' }]), say('Nara now.')])
    let id: string | undefined
    const first = vi.fn()
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={first} onThread={(t) => { id = t }}><AssistantPanel /></AssistantProvider>)
    await ask('show me Kyoto')
    await screen.findByText('Kyoto is on the map.')
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    view.unmount()

    const got: unknown[] = []
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} threadId={id} onToolResult={(r) => got.push((r.input as { place: string }).place)}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('Kyoto is on the map.')
    await new Promise((r) => setTimeout(r, 20))
    expect(got).toEqual([])
    await ask('and Nara?')
    await screen.findByText('Nara now.')
    await waitFor(() => expect(got).toEqual(['Nara']))
  })

  it('a tool that failed hands over nothing, and a handler that throws does not break the reply or the other handlers', async () => {
    const fetch = server([call(['closed', {}], ['show_place', { place: 'Kyoto' }]), say('Kyoto is on the map.')])
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const names: string[] = []
    function MapScreen() { useToolResult('show_place', (r) => names.push(r.name)); return null }
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={() => { throw new Error('the map broke') }}><MapScreen /><AssistantPanel /></AssistantProvider>)
    await ask('show me Kyoto')
    await screen.findByText('Kyoto is on the map.')
    await waitFor(() => expect(names).toEqual(['show_place']))
    expect(quiet).toHaveBeenCalledTimes(1)   // only show_place reached the handler that throws; `closed` reached none
    quiet.mockRestore()
  })

  it('the output is what the model saw: hidden fields stay hidden in the browser', async () => {
    const fetch = server([call(['find_guide', {}]), say('Aiko can show you around.')], { redact: { fields: ['phone'] } })
    const got: ToolResult[] = []
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={(r) => got.push(r)}><AssistantPanel /></AssistantProvider>)
    await ask('a guide?')
    await screen.findByText('Aiko can show you around.')
    await waitFor(() => expect(got).toHaveLength(1))
    expect((got[0]!.output as { name: string }).name).toBe('Aiko')
    expect(JSON.stringify(got[0]!.output)).not.toContain('9876543210')
  })
})

describe('ctx.show: data for the screen that the model never reads', () => {
  const outline = Array.from({ length: 40 }, (_, i) => [35 + i / 100, 135 + i / 100])
  const place = defineTool({ name: 'draw_place', kind: 'read', description: 'Draw a place on the map', input: z.object({ place: z.string() }),
    run: ({ place }, ctx) => { ctx.show!({ outline, guide: { name: 'Aiko', phone: '9876543210' } }); return { drawn: place } } })

  it('reaches the screen with the call\'s result; the model gets only what the tool returned', async () => {
    const fetch = server([call(['draw_place', { place: 'Kyoto' }]), say('Kyoto is drawn.')], { tools: [place], redact: { fields: ['phone'] } })
    const got: ToolResult[] = []
    function MapScreen() { useToolResult<{ drawn: string }, unknown, { outline: number[][] }>('draw_place', (r) => got.push(r)); return null }
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><MapScreen /><AssistantPanel /></AssistantProvider>)
    await ask('draw Kyoto')
    await screen.findByText('Kyoto is drawn.')
    await waitFor(() => expect(got).toHaveLength(1))
    expect(got[0]!.output).toEqual({ drawn: 'Kyoto' })
    // As the tool sent it: the person's own browser, so `redact` (which is for the model and the log) leaves it alone.
    expect(got[0]!.shown).toEqual({ outline, guide: { name: 'Aiko', phone: '9876543210' } })
    const toModel = JSON.stringify(last.model.doStreamCalls[1]!.prompt)
    expect(toModel).toContain('drawn')
    expect(toModel).not.toContain('135.39')
    expect(toModel).not.toContain('9876543210')
  })

  it('is kept nowhere: not with the conversation, not in the run log, and not handed over when it is opened again', async () => {
    const fetch = server([call(['draw_place', { place: 'Kyoto' }]), say('Kyoto is drawn.')], { tools: [place] })
    let id: string | undefined
    const first = vi.fn()
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={first} onThread={(t) => { id = t }}><AssistantPanel /></AssistantProvider>)
    await ask('draw Kyoto')
    await screen.findByText('Kyoto is drawn.')
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    view.unmount()
    const runs = await last.storage.listRuns!('school-1', { limit: 10 })
    const kept = JSON.stringify([await last.storage.listMessages(id!), runs, await last.storage.getRun!('school-1', runs[0]!.id)])
    expect(kept).toContain('draw_place')
    expect(kept).toContain('Kyoto is drawn.')
    expect(kept).not.toContain('135.39')
    expect(kept).not.toContain('9876543210')
    const again = vi.fn()
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} threadId={id} onToolResult={again}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('Kyoto is drawn.')
    await new Promise((r) => setTimeout(r, 20))
    expect(again).not.toHaveBeenCalled()
  })

  it('a tool that fails after showing hands over nothing; too much to show is refused with a sentence', async () => {
    const fails = defineTool({ name: 'half', kind: 'read', description: 'Fails late', input: z.object({}), run: (_i, ctx) => { ctx.show!({ at: [1, 2] }); throw new ToolError('The map is closed.') } })
    const huge = defineTool({ name: 'huge', kind: 'read', description: 'Too much', input: z.object({}), run: (_i, ctx) => { ctx.show!({ text: 'x'.repeat(200_001) }); return 'ok' } })
    const fetch = server([call(['half', {}], ['huge', {}]), say('I could not draw it.')], { tools: [fails, huge] })
    const got = vi.fn()
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={got}><AssistantPanel /></AssistantProvider>)
    await ask('draw it')
    await screen.findByText('I could not draw it.')
    await new Promise((r) => setTimeout(r, 20))
    expect(got).not.toHaveBeenCalled()
    const toModel = JSON.stringify(last.model.doStreamCalls[1]!.prompt)
    expect(toModel).toContain('The map is closed.')
    expect(toModel).toContain('too much to show at once')
  })
  it('a kept answer (cache.shown) hands its shown data over again, once, with no model call', async () => {
    const fetch = server([call(['draw_place', { place: 'Kyoto' }]), say('Kyoto is drawn.')], { tools: [place], cache: { shown: true } })
    const first: ToolResult[] = []
    const one = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onToolResult={(r) => first.push(r)}><AssistantPanel /></AssistantProvider>)
    await ask('draw Kyoto')
    await screen.findByText('Kyoto is drawn.')
    await waitFor(() => expect(first).toHaveLength(1))
    one.unmount()
    localStorage.clear(); sessionStorage.clear()   // a new conversation: the kept answer is for a first question

    const order: string[] = []
    const got: ToolResult[] = []
    function MapScreen() { useToolResult<{ drawn: string }, { place: string }, { outline: number[][] }>('draw_place', (r) => { got.push(r); order.push('screen') }); return null }
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onReply={() => order.push('reply')}><MapScreen /><AssistantPanel /></AssistantProvider>)
    await ask('draw Kyoto')
    await screen.findByText('Kyoto is drawn.')
    await waitFor(() => expect(order).toEqual(['screen', 'reply']))
    expect(last.model.doStreamCalls).toHaveLength(2)   // the first reply's two steps only
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ name: 'draw_place', input: { place: 'Kyoto' }, output: { drawn: 'Kyoto' }, shown: { outline, guide: { name: 'Aiko', phone: '9876543210' } } })
    expect(got[0]!.id).not.toBe(first[0]!.id)
    expect(got[0]!.messageId).toBeTruthy()
  })
})
