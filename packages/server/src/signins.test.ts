import { scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import type { Alert } from './alerts'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'

describe('failed sign-ins', () => {
  function app(signIns?: { limit?: number } | false, trustProxy: boolean | 'cloudflare' | undefined = true) {
    let asked = 0
    const alerts: Alert[] = []
    const teovo = createAssistant({
      identify: (req) => { asked++; return req.headers.get('authorization') === 'Bearer good' ? { tenantId: 't', userId: 'u', role: 'owner' } : null },
      asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [scriptedModel([])], tools: [],
      alerts: { send: (a) => { alerts.push(a) } }, ...(signIns !== undefined ? { signIns } : {}), ...(trustProxy !== undefined ? { trustProxy } : {}),
    })
    // The proxy appends the address it saw: the last entry. Anything before it, the client wrote.
    const get = (ip: string, token = 'bad', claimed = '198.51.100.1') => teovo.fetch(new Request('https://a.test/threads', { headers: { 'x-forwarded-for': `${claimed}, ${ip}`, 'cf-connecting-ip': claimed, authorization: `Bearer ${token}` } }))
    return { get, alerts, asked: () => asked }
  }

  it('refuses an address after too many failures, without asking identify, and alerts once', async () => {
    const a = app({ limit: 3 })
    for (let i = 0; i < 3; i++) expect((await a.get('1.2.3.4')).status).toBe(401)
    expect((await a.get('1.2.3.4')).status).toBe(429)
    expect((await a.get('1.2.3.4', 'good')).status).toBe(429)   // even a right token, while the address is refused
    expect(a.asked()).toBe(3)
    expect((await a.get('5.6.7.8', 'good')).status).toBe(200)  // other addresses are unaffected
    await new Promise((r) => setTimeout(r, 0))
    expect(a.alerts.map((x) => x.kind)).toEqual(['sign-ins'])
    expect(a.alerts[0]!.text).not.toContain('1.2.3.4')
  })

  it('counts nothing without an address, and can be turned off', async () => {
    const off = app(false)
    for (let i = 0; i < 25; i++) await off.get('1.2.3.4')
    expect((await off.get('1.2.3.4', 'good')).status).toBe(200)
  })

  it("can't be dodged or turned on someone else with headers the client sets (EP-1)", async () => {
    const a = app({ limit: 3 })
    for (let i = 0; i < 3; i++) await a.get('1.2.3.4', 'bad', `10.9.9.${i}`)   // a new claimed address each time
    expect((await a.get('1.2.3.4', 'bad', '10.9.9.99')).status).toBe(429)
    const b = app({ limit: 3 })
    for (let i = 0; i < 5; i++) await b.get('6.6.6.6', 'bad', '203.0.113.7')    // claims to be the victim
    expect((await b.get('203.0.113.7', 'good')).status).toBe(200)                // the victim is not locked out
  })

  it('counts nothing until the app says which header to trust', async () => {
    const a = app({ limit: 2 }, false)
    for (let i = 0; i < 5; i++) await a.get('1.2.3.4')
    expect((await a.get('1.2.3.4', 'good')).status).toBe(200)
  })
})
