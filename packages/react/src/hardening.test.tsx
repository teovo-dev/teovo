// @vitest-environment happy-dom
// The panel's guards from the browser-side audit: app paths only, a screen left out stays out, nothing one person
// typed is kept for the next, mail links, personal words out of addresses, and own-site links by origin.
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { browserTool, createAssistant, memoryStorage, type AssistantConfig } from '@teovo/server'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AssistantPanel, AssistantProvider, ThreadList, forgetAssistant, isAppPath, linkCheck, Markdown, useAssistant, useAssistantContext, useBrowserTool, type Action, type AssistantProviderProps } from './index'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
const call = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])

function server(steps: ReturnType<typeof say>[], extra: Partial<AssistantConfig> = {}) {
  const requests: { url: string; method: string; body?: any }[] = []
  const model = new MockLanguageModelV4({ doStream: steps as never })
  const teovo = createAssistant({
    identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }),
    asUser: () => null, tools: [], instructions: 'Help.', storage: memoryStorage(), models: [model], ...extra,
  })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method ?? 'GET', ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) })
    return teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))
  }) as typeof globalThis.fetch
  const chats = () => requests.filter((r) => r.url.endsWith('/chat')).map((r) => r.body)
  return { fetch, requests, chats, model }
}
const mount = (props: Partial<AssistantProviderProps> & { fetch: typeof fetch }, extra?: React.ReactNode) =>
  render(<AssistantProvider endpoint="/api/assistant" {...props}>{extra}<AssistantPanel /></AssistantProvider>)
async function ask(text: string) {
  await userEvent.type(screen.getByLabelText('Message'), text)
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
}
function Screen({ path, title = 'Orders' }: { path: string; title?: string }) { useAssistantContext({ path, title, record: { type: 'order', id: '4' } }); return null }

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

describe('a remembered conversation still loading', () => {
  it('does not stop or replace a question sent before it arrives (a link that asks one)', async () => {
    const { fetch, chats } = server([say('First.'), say('Second.')])
    const first = mount({ fetch })
    await ask('one')
    await screen.findByText('First.')
    first.unmount()
    // Reopened: the remembered conversation loads slowly, and a question is sent meanwhile.
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (/\/threads\/[^/]+$/.test(String(input))) await held
      return fetch(input, init)
    }) as typeof globalThis.fetch
    mount({ fetch: slow })
    await ask('two')
    await screen.findByText('Second.')
    release()
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByText('Second.')).toBeTruthy()
    expect(screen.queryByText('First.')).toBeNull()
    expect(screen.queryByText(/Stopped/)).toBeNull()
    expect(chats().length).toBe(2)
  })
})

describe('UI-1: only paths inside the app reach onAction', () => {
  it('isAppPath refuses what a browser reads as another site', () => {
    for (const p of ['/', '/orders/142?unpaid=yes', '/help#refunds']) expect(isAppPath(p), p).toBe(true)
    for (const p of ['//evil.test', '/\\evil.test', '/\t/evil.test', '/\n/evil.test', '/ x', 'https://evil.test', 'javascript:alert(1)', '', '/\u0000'])
      expect(isAppPath(p), JSON.stringify(p)).toBe(false)
  })

  it('a navigate button, record link or card link that leaves the app is not drawn, and runAction drops it', async () => {
    const id = crypto.randomUUID()
    const parts = [
      { type: 'text', text: 'Here.' },
      { type: 'data-sources', id: 's', data: { links: [{ label: 'Order 1', to: '/orders/1' }, { label: 'Sneaky', to: '/\\evil.test' }] } },
      { type: 'data-action', id: 'a1', data: { label: 'Bad button', action: 'navigate', args: { to: '/\t/evil.test' } } },
      { type: 'data-action', id: 'a2', data: { label: 'Good button', action: 'navigate', args: { to: '/orders/2' } } },
      { type: 'data-card', id: 'c', data: { id: 'c', kind: 'pay', title: 'Paid', status: 'confirmed', payload: {}, note: 'Saved', link: { label: 'See elsewhere', to: '//evil.test' } } },
    ]
    // An older or misbehaving server: the panel checks again.
    const fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith(`/threads/${id}`)) return Response.json({ messages: [{ id: 'm', role: 'assistant', parts }] })
      if (url.endsWith('/policy')) return Response.json({ pictures: true })
      return Response.json({ suggestions: [], allowance: [], words: [] })
    }) as typeof globalThis.fetch
    const onAction = vi.fn()
    let run: ((a: Action) => void) | undefined
    function Grab() { run = useAssistant().runAction; return null }
    mount({ fetch, threadId: id, onAction }, <Grab />)
    await screen.findByText('Here.')
    expect(screen.queryByRole('button', { name: 'Sneaky' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Bad button' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'See elsewhere' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Order 1' }))
    await userEvent.click(screen.getByRole('button', { name: 'Good button' }))
    run!({ label: 'x', action: 'navigate', args: { to: '/\\evil.test' } })
    run!({ label: 'x', action: 'navigate' })
    run!({ label: 'Call', action: 'call', args: { phone: '1' } })   // not a path: the app's own action
    expect(onAction.mock.calls.map(([a]) => a.args?.to ?? a.action)).toEqual(['/orders/1', '/orders/2', 'call'])
  })
})

describe('UI-2: a screen the user left out offers no browser tools', () => {
  it('sends no browser tools after ×, so the screen is never read', async () => {
    const outline = browserTool({ name: 'read_outline', description: 'Headings', input: z.object({}) })
    const s = server([say('First.'), call('read_outline', {}), say('Could not.')], { tools: [outline] })
    const read = vi.fn(() => ['Secret plan'])
    function Editor() { useBrowserTool('read_outline', read); return null }
    mount({ fetch: s.fetch }, <><Screen path="/docs/1" /><Editor /></>)
    await ask('hi')
    await screen.findByText('First.')
    expect(s.chats()[0].browserTools).toEqual(['read_outline'])
    await userEvent.click(screen.getByRole('button', { name: 'Don’t use this screen' }))
    await ask('outline?')
    await screen.findByText('Could not.')
    expect(s.chats()[1].browserTools).toBeUndefined()
    expect(s.chats()[1].page).toBeUndefined()
    // The server doesn't offer it, so the call is refused there; the screen's handler never ran.
    expect(read).not.toHaveBeenCalled()
    expect(JSON.stringify(s.model.doStreamCalls[2]!.prompt)).not.toContain('Secret plan')
  })
})

describe('UI-3 and UI-4: nothing one person typed is kept for the next', () => {
  it('drafts, phrases, chip taps and the open conversation are kept per userKey, and forgetAssistant clears them', async () => {
    const s = server([say('Hello Riya.'), say('Hi.')])
    const one = mount({ fetch: s.fetch, userKey: 'riya@shop.test' })
    await ask('who owes money today?')
    await screen.findByText('Hello Riya.')
    await userEvent.type(screen.getByLabelText('Message'), 'half typed')
    const keys = () => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]
    // No email in the key names, and nothing under the bare names.
    expect(keys().some((k) => k.includes('riya'))).toBe(false)
    expect(keys().filter((k) => k.startsWith('teovo-phrases') || k.startsWith('teovo:thread') || k.startsWith('teovo-draft:')).every((k) => k.includes('@'))).toBe(true)
    expect(keys().some((k) => k.startsWith('teovo-phrases@'))).toBe(true)
    one.unmount()

    // Someone else on the same browser: no draft, no ↑ recall, no completions, a fresh chat.
    mount({ fetch: s.fetch, userKey: 'kabir@shop.test' })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await waitFor(() => expect(screen.queryByText('Hello Riya.')).toBeNull())
    expect(box.value).toBe('')
    await userEvent.type(box, '{ArrowUp}')
    expect(box.value).toBe('')
    await userEvent.type(box, 'who ')
    expect(document.querySelector('.tv-complete')?.textContent ?? '').not.toContain('owes')
    cleanup()

    // Riya again: her draft and conversation are back.
    mount({ fetch: s.fetch, userKey: 'riya@shop.test' })
    await screen.findByText('Hello Riya.')
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('half typed')
    cleanup()

    forgetAssistant()
    expect(keys().filter((k) => k.startsWith('teovo'))).toEqual([])
  })

  it('without a userKey, phrases last only for the tab, and an old shared list is removed', async () => {
    localStorage.setItem('teovo-phrases', JSON.stringify(['someone else wrote this']))
    const s = server([say('Ok.')])
    mount({ fetch: s.fetch })
    await ask('how are sales this week?')
    await screen.findByText('Ok.')
    expect(localStorage.getItem('teovo-phrases')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('teovo-phrases')!)).toEqual(['how are sales this week?'])
  })

  it('forgetAssistant also clears a rememberThread key the app chose, for every user', () => {
    localStorage.setItem('shop.chat.1@abc', 'x')
    localStorage.setItem('shop.chat.1', 'y')
    localStorage.setItem('app.theme', 'dark')
    forgetAssistant({ keys: ['shop.chat.1'] })
    expect(Object.keys(localStorage)).toEqual(['app.theme'])
  })

  it('an accepted privacy notice belongs to the person who accepted it', async () => {
    const s = server([])
    await s.fetch('/api/assistant/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, privacy: { notice: 'Questions go to Google Gemini.' } }) })
    mount({ fetch: s.fetch, userKey: 'u1' })
    await userEvent.click(await screen.findByRole('button', { name: 'I understand' }))
    cleanup()
    mount({ fetch: s.fetch, userKey: 'u2' })
    expect(await screen.findByRole('region', { name: 'About this assistant' })).toBeTruthy()
    cleanup()
    mount({ fetch: s.fetch, userKey: 'u1' })
    await waitFor(() => expect(s.requests.filter((r) => r.url.endsWith('/policy')).length).toBe(3))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'About this assistant' })).toBeNull())
  })
})

describe('UI-5 and UI-8: mail and own-site links', () => {
  const here = 'https://shop.test'
  it('mailto goes only to this app\'s domain or an allowed host, without its query, with the address shown', () => {
    expect(linkCheck('mailto:help@shop.test?subject=hi&body=98765&bcc=x@evil.test', {}, here)).toEqual({ ok: true, host: 'help@shop.test', href: 'mailto:help@shop.test' })
    expect(linkCheck('mailto:98765@evil.test', {}, here).ok).toBe(false)
    expect(linkCheck('mailto:a@docs.shop.test', { hosts: ['*.shop.test'] }, here).ok).toBe(true)
    expect(linkCheck('mailto:a@shop.test,b@evil.test', {}, here).ok).toBe(false)
    expect(linkCheck('mailto:help@shop.test', { outside: true }, here).ok).toBe(false)
  })

  it('draws the mail address beside the link and drops the query from its href', () => {
    const { container } = render(<AssistantProvider endpoint="/x" fetch={(async () => Response.json({})) as typeof fetch}><Mail /></AssistantProvider>)
    const a = container.querySelector('a')!
    expect(a.getAttribute('href')).toBe(`mailto:help@${location.hostname}`)
    expect(container.textContent).toBe(`Write to us (help@${location.hostname})`)
  })

  it('own site means the same origin: http:// to an https app is another site', () => {
    expect(linkCheck('https://shop.test/orders/1', {}, here)).toEqual({ ok: true, host: '', href: 'https://shop.test/orders/1' })
    expect(linkCheck('http://shop.test/orders/1', {}, here)).toMatchObject({ ok: false, host: 'shop.test' })
    expect(linkCheck('https://shop.test:8443/x', {}, here).ok).toBe(false)
  })

  it('in a reply that read outside text, a link to this app loses its query and fragment', () => {
    expect(linkCheck('https://shop.test/orders?phone=98765#98765', { outside: true }, here)).toEqual({ ok: true, host: '', href: 'https://shop.test/orders' })
    expect(linkCheck('https://shop.test/orders?unpaid=yes', {}, here).href).toBe('https://shop.test/orders?unpaid=yes')
  })
})

function Mail() { return <Markdown text={`[Write to us](mailto:help@${location.hostname}?body=secret)`} /> }

describe('UI-6: personal words stay out of addresses', () => {
  it('the screen\'s chips and a history search go as POST bodies', async () => {
    const s = server([], { suggestions: ({ page }) => ({ suggestions: [`About ${page?.title}`] }) })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Screen path="/orders/4" title="Order 4 · Kavya" /><AssistantPanel /><ThreadList /></AssistantProvider>)
    expect(await screen.findByRole('button', { name: 'About Order 4 · Kavya' })).toBeTruthy()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search conversations' }), 'Kavya')
    await waitFor(() => expect(s.requests.some((r) => r.url.endsWith('/threads') && r.method === 'POST')).toBe(true))
    expect(s.requests.every((r) => !/Kavya/.test(r.url))).toBe(true)
    expect(s.requests.find((r) => r.url.endsWith('/suggestions'))).toMatchObject({ method: 'POST', body: { path: '/orders/4', title: 'Order 4 · Kavya', recordType: 'order', recordId: '4' } })
    expect(s.requests.find((r) => r.url.endsWith('/threads') && r.method === 'POST')!.body).toEqual({ limit: 30, q: 'Kavya' })
  })
})
