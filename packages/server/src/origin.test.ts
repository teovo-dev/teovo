import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createAssistant, sameSite } from './assistant'
import { memoryStorage } from './storage'

const post = (headers: Record<string, string>, url = 'https://shop.test/api/assistant/cards/00000000-0000-0000-0000-000000000000/confirm') =>
  new Request(url, { method: 'POST', headers })

describe('requests from other sites', () => {
  it('refuses a change sent by a page on another site, before asking who it is', async () => {
    let identified = 0
    const teovo = createAssistant({
      identify: () => { identified++; return { tenantId: 't', userId: 'u', role: 'owner' } }, asUser: () => null,
      instructions: 'Help.', storage: memoryStorage(), models: [new MockLanguageModelV4()], tools: [],
    })
    const res = await teovo.fetch(post({ origin: 'https://evil.test', cookie: 'session=abc' }))
    expect(res.status).toBe(403)
    expect(identified).toBe(0)
    const own = await teovo.fetch(post({ origin: 'https://shop.test' }))
    expect(own.status).not.toBe(403)
  })

  it('lets through its own origin, allowed origins, a proxy\'s host, and servers with no Origin', () => {
    expect(sameSite(post({ origin: 'https://shop.test' }), undefined)).toBe(true)
    expect(sameSite(post({ origin: 'https://app.shop.test' }), ['https://app.shop.test/'])).toBe(true)
    expect(sameSite(post({ origin: 'https://shop.test', 'x-forwarded-host': 'shop.test' }, 'http://10.0.0.4:8080/api/chat'), undefined, true)).toBe(true)
    // Without a trusted proxy, x-forwarded-host is the client's own word, and doesn't count.
    expect(sameSite(post({ origin: 'https://evil.test', 'x-forwarded-host': 'evil.test' }), undefined)).toBe(false)
    expect(sameSite(post({}), undefined)).toBe(true)
  })

  it('refuses other sites, look-alikes, opaque origins and cross-site requests with no Origin', () => {
    expect(sameSite(post({ origin: 'https://app.shop.test' }), undefined)).toBe(false)
    expect(sameSite(post({ origin: 'https://shop.test.evil.test' }), undefined)).toBe(false)
    expect(sameSite(post({ origin: 'null' }), undefined)).toBe(false)
    expect(sameSite(post({ 'sec-fetch-site': 'cross-site' }), undefined)).toBe(false)
  })

  it("lets reads through, and '*' turns the check off", () => {
    expect(sameSite(new Request('https://shop.test/api/threads', { headers: { origin: 'https://evil.test' } }), undefined)).toBe(true)
    expect(sameSite(post({ origin: 'https://evil.test' }), '*')).toBe(true)
  })
})
