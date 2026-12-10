// The shop's screens list what their buttons do (decision 0007): the coverage check holds them to it.
import { coverageOf, createAssistant, defineTool, memoryStorage } from '@teovo/server'
import { callTool, chat, say, scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { actionsMode, sampleOrdersCard, sampleOrdersTool, shopScreens } from './samples'
import { createShop } from './shop'

// The shop's other propose tools, by name (server.ts has the real ones).
const others = ['record_payment', 'settle_orders', 'set_status', 'recheck_upi', 'restock', 'change_total']
  .map((name) => defineTool({ name, kind: 'propose', description: name, input: z.object({}), run: () => ({ kind: name, title: name, payload: {} }) }))
const gaps = (mode: Parameters<typeof shopScreens>[0]) =>
  coverageOf({ screens: shopScreens(mode), tools: mode === 'linked' ? [...others, sampleOrdersTool] : others }).filter((f) => f.level === 'gap')

describe('the shop\'s screen actions', () => {
  it('has no gap when Add sample orders is linked to its tool, and every propose tool is on a screen', () => {
    expect(coverageOf({ screens: shopScreens('linked'), tools: [...others, sampleOrdersTool] })).toEqual([])
    expect(actionsMode(undefined)).toBe('linked')
  })

  it('reports the gap when the link is missing', () => {
    expect(gaps('unlinked').map((f) => [f.screen, f.subject])).toEqual([['/settings', 'Add sample orders']])
  })

  it('and the assistant refuses to start when the link names a tool it lacks', () => {
    const screens = shopScreens('linked')
    expect(() => createAssistant({ identify: () => null, asUser: () => null, tools: others, models: [scriptedModel([say('x')])], instructions: '', storage: memoryStorage(), screens }))
      .toThrow('createAssistant: screen /settings action "Add sample orders" names tool "add_sample_orders", which is not one of the assistant\'s tools')
  })

  it('adds five sample orders as a card the owner confirms, and Undo takes out those', async () => {
    const shop = createShop()
    const before = shop.orders.length
    const teovo = createAssistant({
      identify: () => ({ tenantId: 't', userId: 'owner', role: 'owner' }), asUser: () => ({ role: 'owner', shop }), tools: [...others, sampleOrdersTool],
      models: [scriptedModel([callTool('add_sample_orders', {}), say('Five sample orders are ready to confirm.')])], instructions: '', storage: memoryStorage(),
      screens: shopScreens('linked'), cards: { add_sample_orders: sampleOrdersCard },
    })
    const out = await chat(teovo, 'add some dummy data so I can test everything', { page: { path: '/dashboard' } })
    expect(out.cards.map((c) => c.title)).toEqual(['Add 5 sample orders'])
    const confirm = await teovo.fetch(new Request(`https://teovo.test/cards/${out.cards[0]!.id}/confirm`, { method: 'POST' }))
    expect(confirm.status).toBe(200)
    expect(shop.orders.filter((o) => o.sample)).toHaveLength(5)
    expect((await teovo.fetch(new Request(`https://teovo.test/cards/${out.cards[0]!.id}/undo`, { method: 'POST' }))).status).toBe(200)
    expect(shop.orders).toHaveLength(before)
  })
})
