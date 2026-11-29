import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import type { Identity } from './tools'
import { builtinViews } from './views'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
const due = new Map([[4, 250], [7, 600], [9, 0]])

function app(steps: Step[]) {
  const storage = memoryStorage()
  const model = scriptedModel(steps)
  const got: unknown[] = []
  const teovo = createAssistant({
    identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, tools: [], models: [model], views: builtinViews,
    picks: {
      mark_paid: {
        description: 'mark several orders as paid', key: 'no',
        handle: (ids) => {
          got.push(ids)
          if (ids.some((no) => due.get(Number(no)) === 0)) throw new Error('Order #9 is already paid.')
          return { kind: 'mark_paid', title: `Mark ${ids.length} orders paid`, lines: ids.map((no) => `Order #${no}: ₹${due.get(Number(no))}`), payload: { ids } }
        },
      },
    },
  })
  return { teovo, storage, model, got }
}
const table = (pick?: object, rows: object[] = [{ no: 4, name: 'Riya', due: 250 }, { no: 7, name: 'Kabir', due: 9999 }, { no: 9, name: 'Asha', due: 0 }], showKey = true) =>
  callTool('show_table', { title: 'Unpaid', columns: [...(showKey ? [{ key: 'no', label: 'Order' }] : []), { key: 'name', label: 'Customer' }, { key: 'due', label: 'Due', format: 'money' }], rows, ...(pick ? { pick } : {}) })
const viewOf = async (storage: ReturnType<typeof memoryStorage>, threadId: string) =>
  ((await storage.listMessages(threadId))[1]!.parts.find((p) => p.type === 'data-view') as { id: string }).id
const send = (teovo: ReturnType<typeof createAssistant>, threadId: string, viewId: string, values: unknown) =>
  teovo.fetch(new Request(`https://a.test/threads/${threadId}/views/${viewId}/submit`, { method: 'POST', body: JSON.stringify({ values }) }))

describe('tick lists: ticked rows become one card', () => {
  it('the model is told the kinds; ticked rows reach the app as ids only, and the card sits under the table', async () => {
    const a = app([table({ kind: 'mark_paid', label: 'Mark paid' }), say('Tick the ones that paid.')])
    const out = await chat(a.teovo, 'mark some orders paid')
    expect(JSON.stringify(a.model.doStreamCalls[0]!.prompt)).toContain('mark_paid (mark several orders as paid; key \\"no\\")')
    const id = await viewOf(a.storage, out.threadId!)
    const res = await send(a.teovo, out.threadId!, id, { rows: [1, 0, 1] })
    expect(res.status).toBe(200)
    const { card } = (await res.json()) as { card: { title: string; lines: string[] } }
    // The app reads its own numbers: the model's ₹9999 for order 7 never reaches the card.
    expect(card).toMatchObject({ title: 'Mark 2 orders paid', lines: ['Order #4: ₹250', 'Order #7: ₹600'] })
    expect(a.got).toEqual([[4, 7]])
    const [, reply] = await a.storage.listMessages(out.threadId!)
    const parts = reply!.parts.map((p) => p.type)
    expect(parts.indexOf('data-card')).toBe(parts.indexOf('data-view') + 1)
    expect((await send(a.teovo, out.threadId!, id, { rows: [0] })).status).toBe(409)   // sent once
  })

  it('refuses rows the table did not have, no rows, and the app\'s own refusal comes back as a sentence', async () => {
    const a = app([table({ kind: 'mark_paid' }), say('Tick them.')])
    const out = await chat(a.teovo, 'mark paid')
    const id = await viewOf(a.storage, out.threadId!)
    expect(await (await send(a.teovo, out.threadId!, id, { rows: [5] })).json()).toEqual({ error: 'Only rows from the list can be ticked.' })
    expect((await send(a.teovo, out.threadId!, id, { rows: [] })).status).toBe(400)
    expect((await send(a.teovo, out.threadId!, id, { rows: ['0'] })).status).toBe(400)
    const refused = await send(a.teovo, out.threadId!, id, { rows: [2] })
    expect([refused.status, await refused.json()]).toEqual([422, { error: 'Order #9 is already paid.' }])
  })

  it('a table without pick can\'t be sent, and an unknown kind or a row without its key is refused to the model', async () => {
    const plain = app([table(), say('Here.')])
    const out = await chat(plain.teovo, 'unpaid?')
    expect((await send(plain.teovo, out.threadId!, await viewOf(plain.storage, out.threadId!), { rows: [0] })).status).toBe(404)
    const wrong = app([table({ kind: 'delete_all' }), table({ kind: 'mark_paid' }, [{ name: 'Riya', due: 250 }]), say('Sorry.')])
    await chat(wrong.teovo, 'mark paid')
    const results = JSON.stringify(wrong.model.doStreamCalls.slice(1).map((c) => c.prompt))
    expect(results).toContain('There is no tick list for \\"delete_all\\"')
    expect(results).toContain('Every row of a \\"mark_paid\\" tick list needs its \\"no\\"')
  })

  it('refuses a tick list that hides its key column, so the user sees which records they tick', async () => {
    const hidden = app([table({ kind: 'mark_paid' }, undefined, false), say('Sorry.')])
    const out = await chat(hidden.teovo, 'mark paid')
    expect(JSON.stringify(hidden.model.doStreamCalls[1]!.prompt)).toContain('must show its \\"no\\" column')
    expect((await hidden.storage.listMessages(out.threadId!))[1]!.parts.some((p) => p.type === 'data-view')).toBe(false)
  })
})
