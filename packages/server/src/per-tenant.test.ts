import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { chat, say, scriptedModel } from './testing'
import type { Identity } from './tools'

const who = { current: { tenantId: 'iceland-trips', userId: 'asha', role: 'owner' } as Identity }
const sites: Record<string, string[]> = { 'iceland-trips': ['iceland-trips.com', '*.iceland-trips.com', 'evil.test/x', 'https://a.test', '*', 42 as never], 'pune-bakes': ['punebakes.in'] }

function app(extra: { boom?: boolean } = {}) {
  const model = scriptedModel([say('Hi.'), say('Hi.')])
  const teovo = createAssistant({
    identify: () => who.current, asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [model], tools: [],
    name: (i) => (i.tenantId === 'pune-bakes' ? 'Bake Help' : undefined),
    links: { hosts: (i) => { if (extra.boom) throw new Error('db down'); return sites[i.tenantId] ?? [] } },
  })
  const policy = async () => (await teovo.fetch(new Request('https://a.test/policy'))).json() as Promise<{ name?: string; linkHosts?: string[] }>
  return { teovo, model, policy }
}

describe('name and link hosts per tenant', () => {
  it('each tenant gets its own, as the app decides; anything that is not a host is dropped', async () => {
    const a = app()
    who.current = { tenantId: 'iceland-trips', userId: 'asha', role: 'owner' }
    expect(await a.policy()).toMatchObject({ linkHosts: ['iceland-trips.com', '*.iceland-trips.com'] })
    expect((await a.policy()).name).toBeUndefined()
    who.current = { tenantId: 'pune-bakes', userId: 'ravi', role: 'owner' }
    expect(await a.policy()).toMatchObject({ name: 'Bake Help', linkHosts: ['punebakes.in'] })
    await chat(a.teovo, 'hello')
    expect(JSON.stringify(a.model.doStreamCalls.at(-1)!.prompt)).toContain('Your name is Bake Help')
  })

  it('a hosts function that fails allows no other sites', async () => {
    const a = app({ boom: true })
    expect((await a.policy()).linkHosts).toEqual([])
  })
})
