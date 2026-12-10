// @vitest-environment happy-dom
// The development check (decision 0007): buttons on the open screen that the server's screens[].actions don't name.
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { createAssistant, defineTool, memoryStorage } from '@teovo/server'
import { cleanup, render } from '@testing-library/react'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AssistantPanel, AssistantProvider, ScreenMap, screenWarning, undeclaredControls, useAssistantContext, type DeclaredScreen } from './index'

const settings: DeclaredScreen = { path: '/settings', title: 'Settings', listed: true, actions: [
  { label: 'Add sample orders', how: 'tool', controls: ['Load samples'] }, { label: 'Change password', how: 'screen' }, { label: 'Export everything', how: 'none' },
] }

afterEach(() => { cleanup(); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks() })

describe('undeclaredControls', () => {
  it('names buttons and switches the list doesn\'t, skipping the chat, ignored parts, hidden ones and plain words', () => {
    document.body.innerHTML = `
      <main>
        <button>Load samples</button><button> change   PASSWORD </button>
        <button role="switch" aria-label="Pause online orders"></button>
        <div role="button">Sign out</div><button>Cancel</button><button>×</button>
        <button hidden>Secret</button><div style="display:none"><button>Also hidden</button></div>
        <nav data-teovo-ignore><button>Orders</button></nav>
      </main>
      <div class="tv-sheet-root"><button>Send</button></div>`
    expect(undeclaredControls(document, settings)).toEqual(['Pause online orders', 'Sign out'])
  })

  it('says what to do, and lists actions still without a tool or onScreen', () => {
    expect(screenWarning(settings, ['Sign out'])).toBe('Teovo screen check: Settings (/settings) has buttons the assistant doesn\'t know about: "Sign out". List each in this screen\'s actions on the server (screens[].actions), with the tool that does it or onScreen: true, so the assistant can do it or point to it. Mark controls that do nothing worth listing with data-teovo-ignore. Settings (/settings) lists actions with neither a tool nor onScreen: "Export everything". See npx teovo coverage.')
    expect(screenWarning({ ...settings, actions: settings.actions.slice(0, 2) }, [])).toBeNull()
  })
})

describe('the provider in development', () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
  const model = new MockLanguageModelV4({ doStream: async () => ({ stream: new ReadableStream({ start(c) { for (const p of [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'x' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }]) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) }) })
  const sample = defineTool({ name: 'add_sample_orders', kind: 'propose', description: 'Add sample orders', input: z.object({}), run: () => ({ kind: 'add_sample_orders', title: 'Add', payload: {} }) })
  const teovo = createAssistant({
    identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, tools: [sample], instructions: '', storage: memoryStorage(), models: [model],
    screens: [{ path: '/settings', title: 'Settings', actions: [{ label: 'Add sample orders', tool: 'add_sample_orders' }] }],
  })
  const bodies: unknown[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/screens')) bodies.push(JSON.parse(String(init?.body)))
    return teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))
  }) as typeof globalThis.fetch
  function Settings({ extra }: { extra?: boolean }) {
    useAssistantContext({ path: '/settings/', title: 'Settings' })
    return <main><button>Add sample orders</button>{extra ? <button>Pause online orders</button> : null}</main>
  }

  it('warns once about a button the screen\'s list doesn\'t name, sending only the path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><Settings extra /><AssistantPanel /></AssistantProvider>)
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(String(warn.mock.calls[0]![0])).toContain('Settings (/settings) has buttons the assistant doesn\'t know about: "Pause online orders".')
    expect(bodies).toEqual([{ path: '/settings/' }])
  })

  it('says nothing when every button is listed, and nothing at all with checkScreen={false}', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    bodies.length = 0
    const r = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><Settings /><AssistantPanel /></AssistantProvider>)
    await vi.waitFor(() => expect(bodies).toHaveLength(1), { timeout: 3000 })
    await new Promise((res) => setTimeout(res, 50))
    expect(warn).not.toHaveBeenCalled()
    r.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} checkScreen={false}><Settings extra /><AssistantPanel /></AssistantProvider>)
    await new Promise((res) => setTimeout(res, 1300))
    expect(bodies).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('the screen map from the panel', () => {
  it('reports the screen\'s buttons once, not those in rows or the chat, and nothing with reportScreen={false}', async () => {
    const seen: unknown[] = []
    const teovo = createAssistant({ identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, tools: [], instructions: '', storage: memoryStorage(), models: [new MockLanguageModelV4()], screens: [{ path: '/settings', title: 'Settings' }] })
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/screens/seen')) seen.push(JSON.parse(String(init?.body)))
      return teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))
    }) as typeof globalThis.fetch
    function Settings() {
      useAssistantContext({ path: '/settings', title: 'Settings' })
      return <main><button>Demo data</button><ul><li><button>Call Riya</button></li></ul><table><tbody><tr><td><button>Remind</button></td></tr></tbody></table><div role="tablist"><button role="tab">Unpaid</button></div></main>
    }
    const r = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} checkScreen={false}><Settings /><AssistantPanel /></AssistantProvider>)
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 3000 })
    expect(seen[0]).toEqual({ path: '/settings', controls: ['Demo data'] })
    r.rerender(<AssistantProvider endpoint="/api/assistant" fetch={fetch} checkScreen={false}><Settings /><AssistantPanel /></AssistantProvider>)
    await new Promise((res) => setTimeout(res, 1700))
    expect(seen).toHaveLength(1)
    r.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} checkScreen={false} reportScreen={false}><Settings /><AssistantPanel /></AssistantProvider>)
    await new Promise((res) => setTimeout(res, 1700))
    expect(seen).toHaveLength(1)
  })

  it('shows admins the map with who saw each button, and hides one', async () => {
    const storage = memoryStorage()
    const teovo = createAssistant({
      identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, tools: [], instructions: '', storage, models: [new MockLanguageModelV4()],
      screens: [{ path: '/settings', title: 'Settings' }], screenMap: { people: 2 },
    })
    await storage.addSeenControls!({ tenantId: 't', userId: 'a', screen: '/settings', record: '', labels: ['Demo data'] })
    await storage.addSeenControls!({ tenantId: 't', userId: 'b', screen: '/settings', record: '', labels: ['Demo data', 'Sync now'] })
    await storage.addSeenControls!({ tenantId: 't', userId: 'b', screen: '/gone', record: '', labels: ['Old'] })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
    const r = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} checkScreen={false} reportScreen={false}><ScreenMap /></AssistantProvider>)
    await r.findByText('Sync now')
    expect(r.getByText('The assistant knows it is here')).toBeTruthy()
    expect(r.getByText('Waiting for 1 more person to see it')).toBeTruthy()
    expect(r.queryByText('Old')).toBeNull()
    r.getAllByRole('button', { name: 'Hide' })[0]!.click()
    await r.findByText('Hidden from the assistant')
  })
})
