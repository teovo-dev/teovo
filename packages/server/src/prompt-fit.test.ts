// The prompt fits the app: Teovo's rules name only the views the app has, the reach rule can be replaced or left
// out, and formats can follow the reader (their language) instead of one fixed setting.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, REACH_RULE, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { chat, say, scriptedModel } from './testing'
import { defineTool, type Identity } from './tools'
import { builtinViews, defineView, viewsRule, VIEWS_RULE } from './views'

const who: Identity = { tenantId: 't', userId: 'u', role: 'user' }
const find = defineTool({ name: 'find_place', kind: 'read', description: 'Find a place', input: z.object({ q: z.string() }), run: () => ({ ok: true }) })
const stage = defineView({ name: 'stage', description: 'The map stage. Never use it.', data: z.object({ actions: z.array(z.any()) }) })

function app(extra: Partial<AssistantConfig> = {}) {
  const model = scriptedModel([say('Hi.')])
  const teovo = createAssistant({ identify: () => who, asUser: () => null, tools: [find], instructions: 'Help.', storage: memoryStorage(), models: [model], ...extra })
  const system = () => String((model.doStreamCalls.at(-1)!.prompt[0] as { content: unknown }).content)
  return { teovo, system }
}

describe('the views rule names only the views the app has', () => {
  it('is VIEWS_RULE word for word with every built-in view', () => {
    expect(viewsRule(builtinViews)).toBe(VIEWS_RULE)
  })

  it('leaves out show_table, show_record and show_chart in an app with only its own view', async () => {
    const s = app({ views: [stage] })
    await chat(s.teovo, 'top 10 lithium producing countries')
    expect(s.system()).not.toMatch(/show_table|show_record|show_chart|show_choices/)
    expect(s.system()).not.toContain('the list')
    expect(s.system()).toContain('Leave out values shown as [hidden]')
  })

  it('names only the built-in views that are on', () => {
    const only = viewsRule(builtinViews.filter((v) => v.name === 'chart'))
    expect(only).toContain('(a chart)')
    expect(only).toContain('For a trend or a comparison the user wants to see at a glance, call show_chart.')
    expect(only).not.toMatch(/show_table|show_record|show_choices|"the list"/)
  })

  it('keeps the full rule by default', async () => {
    const s = app()
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('call show_table')
  })
})

describe('reachRule', () => {
  it('is said by default', async () => {
    const s = app()
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('Never say the app has no such feature')
  })

  it('is left out with false', async () => {
    const s = app({ reachRule: false })
    await chat(s.teovo, 'hello')
    expect(s.system()).not.toContain('You know this app only through your tools')
    expect(s.system()).not.toContain(REACH_RULE)
  })

  it('is replaced by a string', async () => {
    const s = app({ reachRule: 'Answer from what you know when the tools are silent.' })
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('Answer from what you know when the tools are silent.')
    expect(s.system()).not.toContain('You know this app only through your tools')
  })
})

describe('formats from a function', () => {
  it('follows the reader\'s screen', async () => {
    const s = app({ formats: ({ page }) => ((page?.state as { lang?: string } | undefined)?.lang === 'hi' ? { locale: 'hi-IN', currency: 'INR' } : { locale: 'en-US', currency: 'USD' }) })
    await chat(s.teovo, 'hello', { page: { path: '/', state: { lang: 'hi' } } })
    expect(s.system()).toContain('₹')
    expect(s.system()).not.toContain('$1,250.00')
  })

  it('falls back to the defaults when the function gives a locale Intl does not know', async () => {
    const errors: unknown[] = []
    const s = app({ formats: () => ({ currency: 'XX' }), on: { error: (e) => errors.push(e) } })
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('$1,250.00')
    expect(String(errors[0])).toContain('Unknown currency')
  })
})
