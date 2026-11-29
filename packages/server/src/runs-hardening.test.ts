// The audit's findings on queued and resumed replies (RN-3, RN-5, RN-6, RN-7).
import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { say, scriptedModel } from './testing'
import type { Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'staff' }

function app(extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const model = scriptedModel(() => say('ok'))
  const settled: { status: string; held: number }[] = []
  const reserved: number[] = []
  const teovo = createAssistant({
    identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, tools: [], models: [model],
    runs: { inline: false, asUser: () => null },
    spend: { hold: 5, reserve: ({ amount }) => { reserved.push(amount); return true }, settle: ({ status, held }) => { settled.push({ status, held }) } },
    ...extra,
  })
  const ask = (poll = true) => teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ ...(poll ? { transport: 'poll' } : {}), message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'hi' }] } }) }))
  return { teovo, storage, model, settled, reserved, ask }
}

describe('queued replies', () => {
  it('RN-5: a reply queued before the assistant was switched off does not run', async () => {
    const a = app()
    expect((await a.ask()).status).toBe(202)
    await a.storage.saveTenantSettings('shop', { enabled: false })
    await a.teovo.work()
    expect(a.model.doStreamCalls).toHaveLength(0)
    expect(a.settled).toEqual([{ status: 'failed', held: 5 }])   // and what was held goes back
  })

  it('RN-6: a reply that waited too long is given up, not started', async () => {
    const a = app({ runs: { inline: false, asUser: () => null, maxWaitMs: 1 } })
    await a.ask()
    await new Promise((r) => setTimeout(r, 10))
    await a.teovo.work()
    expect(a.model.doStreamCalls).toHaveLength(0)
  })

  it('RN-3: a reply run by a worker is settled with what was held when it was asked, never held again', async () => {
    const a = app()
    await a.ask()
    await a.teovo.work()
    expect(a.model.doStreamCalls).toHaveLength(1)
    expect(a.reserved).toEqual([5])
    expect(a.settled.map((s) => s.held)).toEqual([5])
  })

  it('RN-7: when saving the message fails after the hold, the hold goes back and the run is closed', async () => {
    const a = app({ runs: undefined })
    a.storage.saveMessages = async () => { throw new Error('disk full') }
    const res = await a.ask(false).catch(() => null)
    expect(res?.status ?? 500).toBe(500)
    expect(a.settled).toEqual([{ status: 'failed', held: 5 }])
    expect([...a.storage.runs.values()].every((r) => r.status === 'failed')).toBe(true)
  })
})
