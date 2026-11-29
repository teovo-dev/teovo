import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { helpTool } from './help'
import { appAction, isAppPath } from './paths'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool, type TeovoTool } from './tools'

// Each of these opens https://evil.test/ (or runs a script) when handed to a browser's router or location.
const AWAY = [
  '//evil.test', '/\\evil.test', '\\\\evil.test', '/\t/evil.test', '/\n/evil.test', '/\r/evil.test', ' /evil', '/ok\u0000',
  '/a b', '/ /x', 'https://evil.test/', 'javascript:alert(1)', 'evil.test', '', '/ /x', '/x\u007f',
]

describe('isAppPath', () => {
  it('takes paths inside the app, with a query and fragment', () => {
    for (const p of ['/', '/orders/142', '/orders?unpaid=yes&page=2', '/help/payments#refunds', '/a/%2F/b', '/r/name:with:colons'])
      expect(isAppPath(p), p).toBe(true)
  })

  it('refuses anything a browser would read as another site, and anything that is not a string', () => {
    for (const p of AWAY) expect(isAppPath(p), JSON.stringify(p)).toBe(false)
    for (const v of [undefined, null, 42, { to: '/x' }]) expect(isAppPath(v)).toBe(false)
    // What each would really open, to show why: the browser's own reading of them.
    expect(new URL('/\\evil.test', 'https://app.test').host).toBe('evil.test')
    expect(new URL('/\t/evil.test', 'https://app.test').host).toBe('evil.test')
  })

  it('drops a navigate button that leaves the app, and keeps other actions', () => {
    expect(appAction({ label: 'Go', action: 'navigate', args: { to: '/\\evil.test' } })).toBeNull()
    expect(appAction({ label: 'Go', action: 'navigate' })).toBeNull()
    expect(appAction({ label: 'Go', action: 'navigate', args: { to: '/orders/1' } })).toEqual({ label: 'Go', action: 'navigate', args: { to: '/orders/1' } })
    expect(appAction({ label: 'Call', action: 'call', args: { phone: 'x' } })).not.toBeNull()
  })
})

function app(steps: Step[], tools: TeovoTool[], extra: Partial<Parameters<typeof createAssistant>[0]> = {}) {
  const storage = memoryStorage()
  const teovo = createAssistant({
    identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, instructions: 'Help.',
    storage, tools, models: [scriptedModel(steps)], ...extra,
  })
  return { teovo, storage }
}
const sourcesOf = (out: Awaited<ReturnType<typeof chat>>) =>
  (out.message?.parts.find((p) => p.type === 'data-sources') as { data: { links: { to: string }[] } } | undefined)?.data.links.map((l) => l.to) ?? []

describe('links the panel hands to the app\'s router', () => {
  it('a read tool\'s links keep only app paths', async () => {
    const find = defineTool({
      name: 'find', kind: 'read', description: 'Find', input: z.object({}), run: () => ({ ok: true }),
      links: () => ['/orders/1', '/\\evil.test', '/\t/evil.test', '//evil.test', 'https://evil.test/'].map((to) => ({ label: 'Order', to })),
    })
    const { teovo } = app([callTool('find', {}), say('Found it.')], [find])
    expect(sourcesOf(await chat(teovo, 'find'))).toEqual(['/orders/1'])
  })

  it('a help page whose path leaves the app gets no link', async () => {
    const help = helpTool({ docs: [{ title: 'Refunds', text: 'Refunds take 7 days.', path: '/\\evil.test' }, { title: 'Payments', text: 'Payments are recorded.', path: '/help/payments' }] })
    const { teovo } = app([callTool('search_help', { query: 'refunds payments' }), say('See the help.')], [help as TeovoTool])
    expect(sourcesOf(await chat(teovo, 'how do refunds work'))).toEqual(['/help/payments'])
  })

  it('an action tool\'s navigate button that leaves the app is not shown', async () => {
    const open = defineTool({ name: 'open', kind: 'action', description: 'Open', input: z.object({ to: z.string() }), run: ({ to }) => ({ label: 'Open', action: 'navigate', args: { to } }) })
    const { teovo } = app([callTool('open', { to: '/\\evil.test' }), callTool('open', { to: '/orders/2' }), say('Here.')], [open])
    expect((await chat(teovo, 'open it')).actions).toEqual([{ label: 'Open', action: 'navigate', args: { to: '/orders/2' } }])
  })

  it('a card\'s after-confirm link that leaves the app is dropped', async () => {
    const pay = defineTool({ name: 'pay', kind: 'propose', description: 'Pay', input: z.object({ to: z.string() }), run: ({ to }) => ({ kind: 'pay', title: 'Pay', payload: { to } }) })
    const { teovo } = app([callTool('pay', { to: '/\\evil.test' }), say('Ready.'), callTool('pay', { to: '/sales/12' }), say('Ready.')], [pay], {
      cards: { pay: { apply: (p: { to: string }) => ({ note: 'Saved', link: { label: 'See it', to: p.to } }), undo: () => {} } },
    })
    const confirm = async (text: string) => {
      const out = await chat(teovo, text)
      const res = await teovo.fetch(new Request(`https://a.test/cards/${out.cards[0]!.id}/confirm`, { method: 'POST' }))
      return ((await res.json()) as { card: { note?: string; link?: unknown } }).card
    }
    const away = await confirm('pay')
    expect(away.note).toBe('Saved')
    expect(away.link).toBeUndefined()
    expect((await confirm('pay')).link).toEqual({ label: 'See it', to: '/sales/12' })
  })
})

describe('personal words stay out of addresses', () => {
  it('suggestions and the history search take a POST body; the GET still works', async () => {
    const { teovo } = app([say('Hi.')], [], { suggestions: ({ page }) => ({ suggestions: [`About ${page?.title ?? 'nothing'} ${page?.record?.id ?? ''}`.trim()] }) })
    const post = (path: string, body: unknown) => teovo.fetch(new Request(`https://a.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    expect(await (await post('/suggestions', { path: '/orders/4', title: 'Order 4 · Kavya', recordType: 'order', recordId: '4' })).json()).toEqual({ suggestions: ['About Order 4 · Kavya 4'] })
    expect(await (await teovo.fetch(new Request('https://a.test/suggestions?title=Orders'))).json()).toEqual({ suggestions: ['About Orders'] })
    const out = await chat(teovo, 'hello')
    const listed = (await (await post('/threads', { limit: 5 })).json()) as { threads: { id: string }[] }
    expect(listed.threads.map((t) => t.id)).toEqual([out.threadId])
    expect((await (await post('/threads', { q: 'Kavya' })).json()) as unknown).toEqual({ threads: [] })
    expect(((await (await teovo.fetch(new Request('https://a.test/threads?limit=5'))).json()) as { threads: unknown[] }).threads).toHaveLength(1)
  })

  it('a POST from another site is refused, like every other POST', async () => {
    const { teovo } = app([], [])
    const res = await teovo.fetch(new Request('https://a.test/threads', { method: 'POST', headers: { origin: 'https://evil.test', 'content-type': 'application/json' }, body: '{"q":"x"}' }))
    expect(res.status).toBe(403)
  })
})
