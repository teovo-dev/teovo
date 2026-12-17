// @vitest-environment happy-dom
// Full screen and Download on every view and picture in a message: the frame, the viewer, each kind's files, an
// app's own view, labels.
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { builtinViews, createAssistant, defineView, memoryStorage } from '@teovo/server'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AssistantPanel, AssistantProvider, DownloadMenu, extensionOf, FullScreen, sheetTsv, svgFile, ViewFrame, type AssistantPanelProps, type AssistantProviderProps, type ViewProps } from './index'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; document.body.style.overflow = '' })

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
const call = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])

const pictureView = defineView({ name: 'picture', description: 'A picture the app made.', data: z.object({ id: z.string(), title: z.string() }) })

function mount(steps: ReturnType<typeof say>[], panel: AssistantPanelProps = {}, provider: Partial<AssistantProviderProps> = {}, server: { attachments?: object } = {}) {
  const teovo = createAssistant({
    identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }), asUser: () => null, tools: [], instructions: 'Help.', storage: memoryStorage(),
    models: [new MockLanguageModelV4({ doStream: steps as never })], views: [...builtinViews, pictureView], name: 'Oven', ...server,
  })
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
  return render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} {...provider}><AssistantPanel {...panel} /></AssistantProvider>)
}
async function ask(text: string) {
  await userEvent.type(screen.getByLabelText('Message'), text)
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
}
/** Files the panel saves: their names and contents. */
function saving() {
  const made: Blob[] = []
  const names: string[] = []
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { made.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  return { made, names }
}

const table = { title: 'Unpaid', columns: [{ key: 'name', label: 'Customer' }, { key: 'due', label: 'Due', format: 'money' }], rows: [{ name: 'Asha', due: 900 }, { name: '=cmd\tx', due: 50 }] }
const chart = { title: 'Sales', type: 'bar', x: { key: 'day', label: 'Day', format: 'date' }, series: [{ key: 'total', label: 'Total', format: 'money' }], rows: [{ day: '2026-12-01', total: 120 }, { day: '2026-12-02', total: 80 }] }

describe('full screen', () => {
  it('opens a view in a dialog over the page, closes on Escape, and gives focus back', async () => {
    mount([call('show_table', table), say('Two are unpaid.')])
    await ask('unpaid?')
    const open = await screen.findByRole('button', { name: 'Full screen: Unpaid' })
    await userEvent.click(open)
    const dialog = screen.getByRole('dialog', { name: 'Unpaid' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.parentElement!.parentElement).toBe(document.body)   // drawn at the end of the page, above the chat
    expect(within(dialog).getByText('Asha')).toBeTruthy()             // the table itself, drawn again
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }))
    expect(document.body.style.overflow).toBe('hidden')
    // Its Download is there too.
    expect(within(dialog).getByRole('button', { name: 'Download' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(open)
    expect(document.body.style.overflow).toBe('')
  })

  it('keeps the keyboard inside, and closes on ✕ or a click beside it', async () => {
    mount([call('show_chart', chart), say('Sales went down.')])
    await ask('sales?')
    await userEvent.click(await screen.findByRole('button', { name: 'Full screen: Sales' }))
    const dialog = screen.getByRole('dialog', { name: 'Sales' })
    for (let i = 0; i < 6; i++) {
      await userEvent.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    // The chart still works full screen: it switches to its table.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show as table' }))
    expect(within(dialog).getByRole('table')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Full screen: Sales' }))
    await userEvent.click(document.querySelector('.tv-full-backdrop')!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape in the viewer does not close the chat sheet behind it', async () => {
    const away = vi.fn()
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') away() })
    mount([call('show_table', table), say('Two are unpaid.')])
    await ask('unpaid?')
    await userEvent.click(await screen.findByRole('button', { name: 'Full screen: Unpaid' }))
    await userEvent.keyboard('{Escape}')
    expect(away).not.toHaveBeenCalled()
  })

  it('opens a picture sent with a message, and saves its file', async () => {
    const { names } = saving()
    // The picture's own file, read back from where the chat shows it (the provider's requests have their own fetch).
    vi.stubGlobal('fetch', async () => new Response(new Blob(['png'], { type: 'image/png' })))
    mount([say('A croissant.')], { attach: true }, {}, { attachments: {} })
    await userEvent.upload(screen.getByLabelText('Attach pictures'), new File([new Uint8Array([137, 80, 78, 71])], 'bill.png', { type: 'image/png' }))
    await ask('what is this?')
    await userEvent.click(await screen.findByRole('button', { name: 'Open bill.png' }))
    const dialog = screen.getByRole('dialog', { name: 'bill.png' })
    expect(within(dialog).getByRole('img', { name: 'bill.png' })).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Download: Save the picture' }))
    await vi.waitFor(() => expect(names).toEqual(['bill.png']))
  })
})

describe('download', () => {
  it('copies a table for a spreadsheet, keeping formulas out', async () => {
    const wrote: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { wrote.push(t) } } })
    mount([call('show_table', table), say('Two are unpaid.')])
    await ask('unpaid?')
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Unpaid' })).getByRole('button', { name: 'Download' }))
    const menu = screen.getByRole('menu')
    expect(document.activeElement).toBe(within(menu).getAllByRole('menuitem')[0])
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement?.textContent).toBe('Copy as a table')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => expect(wrote).toEqual(["Customer\tDue\nAsha\t900\n'=cmd x\t50"]))
    await vi.waitFor(() => expect(screen.getByRole('toolbar', { name: 'Unpaid' }).querySelector('[role="status"]')!.textContent).toBe('Copied'))
  })

  it('closes the menu on Escape and goes back to its button', async () => {
    mount([call('show_table', table), say('Two are unpaid.')])
    await ask('unpaid?')
    const button = within(await screen.findByRole('toolbar', { name: 'Unpaid' })).getByRole('button', { name: 'Download' })
    await userEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('offers a chart as PNG, SVG, CSV, copied, and PDF; the SVG looks as drawn and holds nothing else', async () => {
    const { made, names } = saving()
    mount([call('show_chart', chart), say('Sales went down.')])
    await ask('sales?')
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Sales' })).getByRole('button', { name: 'Download' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Picture (PNG)', 'Drawing (SVG)', 'CSV, for a spreadsheet', 'Copy as a table', 'Print or save as PDF'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Drawing (SVG)' }))
    await vi.waitFor(() => expect(names).toEqual(['Sales.svg']))
    const text = await made[0]!.text()
    expect(made[0]!.type).toBe('image/svg+xml')
    expect(text).toMatch(/^<\?xml/)
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(text).not.toContain('class=')
    expect(text).toContain('<rect')
  })

  it('says so when a picture can\'t be made', async () => {
    mount([call('show_chart', chart), say('Sales went down.')])
    await ask('sales?')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Sales' })).getByRole('button', { name: 'Download' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Picture (PNG)' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This browser can’t make a picture.')
  })
})

describe('html drawings', () => {
  const html = (markup: string) => {
    const teovo = createAssistant({
      identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }), asUser: () => null, tools: [], instructions: 'Help.', storage: memoryStorage(), html: true,
      models: [new MockLanguageModelV4({ doStream: [call('show_html', { title: 'Marks <b>', summary: 'How marks are given', html: markup, height: 200 }), say('Here.')] as never })],
    })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><AssistantPanel /></AssistantProvider>)
  }

  it('saves a drawing as a web page that still loads and runs nothing, and opens it at full height', async () => {
    const { made, names } = saving()
    html('<table><tr><td>Q1</td><td>2 marks</td></tr></table>')
    await ask('marks?')
    await screen.findByText('Here.')
    const bar = await screen.findByRole('toolbar', { name: 'Marks <b>' })
    await userEvent.click(within(bar).getByRole('button', { name: 'Download' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Web page (HTML)', 'Print or save as PDF'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Web page (HTML)' }))
    await vi.waitFor(() => expect(names).toEqual(['Marks b.html']))
    const page = await made[0]!.text()
    expect(page).toContain(`content="default-src 'none'`)
    expect(page).toContain('<title>Marks &lt;b&gt;</title>')
    expect(page).toContain('<td>2 marks</td>')
    await userEvent.click(within(bar).getByRole('button', { name: 'Full screen: Marks <b>' }))
    const frame = within(screen.getByRole('dialog')).getByTitle(/Marks <b>/) as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.style.height).toBe('')   // the viewer's height, not the chat's 360px
  })

  it('prints a drawing from a frame that runs no script', async () => {
    html('<p>Q1: 2 marks</p>')
    await ask('marks?')
    await screen.findByText('Here.')
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Marks <b>' })).getByRole('button', { name: 'Download' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Print or save as PDF' }))
    const f = document.querySelector<HTMLIFrameElement>('iframe[aria-hidden="true"]')!
    expect(f.getAttribute('sandbox')).toBe('allow-same-origin allow-modals')
    expect(f.srcdoc).toContain('Content-Security-Policy')
  })
})

describe("an app's own view", () => {
  const Picture = ({ part, expanded }: ViewProps<{ id: string; title: string }>) => <figure data-expanded={expanded ? 'yes' : 'no'}>{part.data.title}</figure>
  const shown = () => [call('show_picture', { id: 'p1', title: 'Volcano' }), say('Here it is.')]

  it('opens full screen drawn with expanded, and saves through its own export', async () => {
    const { made, names } = saving()
    mount(shown(), { views: { picture: { draw: Picture, export: (d) => [{ label: 'JPG', name: `${d.title}.jpg`, file: () => new Blob(['jpg'], { type: 'image/jpeg' }) }] } } })
    await ask('a volcano')
    await screen.findByText('Here it is.')
    expect(document.querySelector('figure')!.getAttribute('data-expanded')).toBe('no')
    await userEvent.click(screen.getByRole('button', { name: 'Full screen: Volcano' }))
    expect(screen.getByRole('dialog').querySelector('figure')!.getAttribute('data-expanded')).toBe('yes')
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Download: JPG' }))
    await vi.waitFor(() => expect(names).toEqual(['Volcano.jpg']))
    expect(made[0]!.type).toBe('image/jpeg')
  })

  it('offers a picture of what it shows with no export, nothing with export false, no viewer with expand false', async () => {
    mount(shown(), { views: { picture: Picture } })
    await ask('a volcano')
    await screen.findByText('Here it is.')
    expect(screen.getByRole('button', { name: 'Download: Save as a picture' })).toBeTruthy()
    cleanup()
    mount(shown(), { views: { picture: { draw: Picture, export: false, expand: false } } })
    await ask('a volcano')
    await screen.findByText('Here it is.')
    expect(document.querySelector('.tv-frame')).toBeNull()
  })

  it('takes the app\'s words, and expand={false} turns Full screen off everywhere', async () => {
    mount([call('show_table', table), say('Two are unpaid.')], { expand: false }, { labels: { download: 'Télécharger' } })
    await ask('unpaid?')
    await screen.findByText('Two are unpaid.')
    expect(screen.getByRole('button', { name: 'Télécharger' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Full screen/ })).toBeNull()
  })
})

describe('the pieces, for the app\'s own screens', () => {
  it('ViewFrame and FullScreen work outside the panel, in English by default', async () => {
    render(<ViewFrame title="Map" full={() => <p>Big map</p>} downloads={[{ label: 'GeoJSON', run: () => {} }]}><p>Small map</p></ViewFrame>)
    await userEvent.click(screen.getByRole('button', { name: 'Full screen: Map' }))
    expect(screen.getByRole('dialog', { name: 'Map' }).textContent).toContain('Big map')
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Download: GeoJSON' }))
    expect(screen.getByRole('status').textContent).toBe('Saved')
  })

  it('shows an export\'s own error', async () => {
    render(<DownloadMenu title="Map" items={[{ label: 'A', run: () => { throw new Error('No map yet.') } }, { label: 'B', run: () => {} }]} />)
    await userEvent.click(screen.getByRole('button', { name: 'Download' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'A' }))
    expect((await screen.findByRole('alert')).textContent).toBe('No map yet.')
  })

  it('FullScreen copies the panel\'s colours onto itself', async () => {
    const host = document.createElement('div')
    host.style.setProperty('--tv-bg', 'rgb(1, 2, 3)')
    document.body.appendChild(host)
    render(<FullScreen title="X" from={host} onClose={() => {}}><p>x</p></FullScreen>)
    expect(screen.getByRole('dialog').style.getPropertyValue('--tv-bg')).toBe('rgb(1, 2, 3)')
    await act(async () => {})
  })

  it('helpers', () => {
    expect(sheetTsv({ columns: [{ key: 'a', label: 'A' }], rows: [{ a: '+1\nx' }, { a: -2 }] })).toBe("A\n'+1 x\n-2")
    expect([extensionOf('image/jpeg'), extensionOf('text/csv;charset=utf-8'), extensionOf('image/avif')]).toEqual(['jpg', 'csv', 'avif'])
    const div = document.createElement('div')
    div.innerHTML = '<svg viewBox="0 0 10 5" class="c"><a href="https://x.test"><text onclick="x()">Hi</text></a></svg>'
    return svgFile(div.firstChild as SVGSVGElement).text().then((t) => {
      expect(t).not.toContain('onclick')
      expect(t).not.toContain('https://x.test')
      expect(t).toContain('width="20"')
    })
  })
})
