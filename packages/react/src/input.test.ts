// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptFor, shrinkPicture, typeOf } from './input'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('the file picker', () => {
  it('names the new office types by ending, and takes GIFs wherever PNGs are taken', () => {
    const accept = acceptFor(['image/png', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/rtf', 'text/html'])
    for (const e of ['.pptx', '.rtf', '.html', '.htm', 'image/gif', '.gif']) expect(accept.split(',')).toContain(e)
    expect(acceptFor(['image/jpeg']).split(',')).not.toContain('.gif')
  })

  it('knows a file by its ending when the browser gives no type, and RTF by either name', () => {
    expect(typeOf({ name: 'Plan.XLSX', type: '' })).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(typeOf({ name: 'deck.odp', type: '' })).toBe('application/vnd.oasis.opendocument.presentation')
    expect(typeOf({ name: 'orders.tsv', type: '' })).toBe('text/tab-separated-values')
    expect(typeOf({ name: 'note.rtf', type: 'text/rtf' })).toBe('application/rtf')
  })

  it('takes a CSV that Windows names as an Excel sheet as CSV, and leaves a real .xls alone', () => {
    expect(typeOf({ name: 'Orders.CSV', type: 'application/vnd.ms-excel' })).toBe('text/csv')
    expect(typeOf({ name: 'orders.xls', type: 'application/vnd.ms-excel' })).toBe('application/vnd.ms-excel')
  })
})

describe('a GIF', () => {
  it('is sent as a PNG of its first frame, even a small one', async () => {
    const drawn: unknown[] = []
    vi.stubGlobal('createImageBitmap', async () => ({ width: 40, height: 20, close: () => {} }))
    const make = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => ({ drawImage: (...a: unknown[]) => drawn.push(a) }), toBlob: (cb: (b: Blob) => void, type: string) => cb(new Blob([new Uint8Array(500)], { type })) }
      : make(tag)) as typeof document.createElement)
    const out = await shrinkPicture(new Blob([new Uint8Array(100)], { type: 'image/gif' }))
    expect(out.type).toBe('image/png')
    expect(drawn).toHaveLength(1)
    // A small PNG or JPEG is sent as it is.
    const png = new Blob([new Uint8Array(100)], { type: 'image/png' })
    expect(await shrinkPicture(png)).toBe(png)
  })
})
