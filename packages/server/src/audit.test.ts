import { scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { noClaimedChanges } from './checks'
import { memoryStorage } from './storage'
import { browserTool, defineTool } from './tools'

const base = (extra: Partial<AssistantConfig>) => createAssistant({
  identify: () => null, asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [scriptedModel([])], tools: [], ...extra,
})
const rules = (extra: Partial<AssistantConfig>) => base(extra).audit().map((f) => `${f.level}:${f.rule}`).sort()

describe('audit', () => {
  it('finds nothing to fix in a careful setup', () => {
    expect(rules({
      redact: { patterns: ['phone'] }, limits: { user: { messages: 100 } }, checks: [noClaimedChanges],
      tools: [
        defineTool({ name: 'get_review', kind: 'read', description: 'A customer review', input: z.object({}), untrusted: ['body'], run: () => ({}) }),
        defineTool({ name: 'refund', kind: 'propose', description: 'Refund', input: z.object({}), run: () => ({ kind: 'refund', title: 'Refund', payload: {} }) }),
      ],
      cards: { refund: { current: () => 1, describe: () => ({ title: 'Refund' }), apply: () => ({ undo: {} }), undo: () => {} } },
      links: { hosts: ['docs.shop.test'] }, trustProxy: 'cloudflare',
    })).toEqual([])
  })

  it('flags guards turned off, changes that cannot be taken back, and outside text not marked', () => {
    expect(rules({
      tools: [
        defineTool({ name: 'list_messages', kind: 'read', description: 'WhatsApp messages from customers', input: z.object({}), run: () => [] }),
        defineTool({ name: 'delete_order', kind: 'propose', description: 'Delete', input: z.object({}), run: () => ({ kind: 'delete_order', title: 'Delete', payload: {} }) }),
        defineTool({ name: 'tag', kind: 'propose', description: 'Tag', input: z.object({}), run: () => ({ kind: 'tag', title: 'Tag', payload: {} }) }),
        browserTool({ name: 'read_doc', description: 'The open document', input: z.object({}), trusted: true }),
      ],
      cards: { delete_order: { apply: () => {} } },
      links: { hosts: '*' }, allowedOrigins: '*',
    })).toEqual([
      'check:browser-tool-trusted', 'check:card-without-current', 'check:card-without-describe', 'check:no-claimed-changes-check', 'check:no-limits', 'check:no-redact',
      'check:propose-without-applier', 'check:read-tool-may-return-outside-text', 'check:sign-in-brake-off',
      'risk:card-without-undo', 'risk:links-anywhere', 'risk:origins-anywhere',
    ])
  })
})
