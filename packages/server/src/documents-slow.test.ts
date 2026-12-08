import { describe, expect, it } from 'vitest'
import { closeStray, elements, htmlText, rtfText, wordText } from './documents'

// A file sent to the chat is read on the server before anything else. Each of these took minutes with the old
// patterns (a regular expression tried every opening tag to the end of the text); now each takes milliseconds.
const n = 100_000
const files: [string, (s: string) => string, string][] = [
  ['HTML: script tags never closed', htmlText, '<script '.repeat(n)],
  ['HTML: comments never closed', htmlText, '<!--'.repeat(n)],
  ['HTML: a "<" with no ">"', htmlText, '<'.repeat(n * 4)],
  ['HTML: a long run of spaces', htmlText, ' '.repeat(n * 8) + 'x'],
  ['Word: deleted text never closed', wordText, '<w:delText>'.repeat(n)],
  ['Word: a "<" with no ">"', wordText, '<'.repeat(n * 4)],
  ['Word: a long run of tabs', wordText, '\t'.repeat(n * 8) + 'x'],
  ['RTF: hidden groups never closed', rtfText, '{\\*'.repeat(n)],
  ['RTF: hidden groups with inner groups', rtfText, '{\\*{a}'.repeat(n)],
  ['RTF: font tables never closed', rtfText, '{\\fonttbl{a}'.repeat(n)],
]

describe('reading a hostile file takes time in proportion to its size', () => {
  for (const [name, read, text] of files) {
    it(name, () => {
      const t = performance.now()
      read(text)
      expect(performance.now() - t).toBeLessThan(1000)
    })
  }

  it('still reads ordinary markup the same way', () => {
    expect(htmlText('<p>Hello <b>there</b></p><script>x()</script><!-- note --><p>a &lt; b</p>')).toBe('Hello there\n\na < b')
    expect(wordText('<w:p><w:r><w:t>Kept</w:t></w:r><w:del><w:delText>gone</w:delText></w:del></w:p>')).toBe('Kept')
    expect(closeStray('a < b <i>c</i>')).toBe('a &lt; b <i>c</i>')
    expect(elements('<c r="A1"><v>1</v></c><c r="B1"/><c r="C1">', 'c')).toEqual([{ attrs: ' r="A1"', inner: '<v>1</v>' }, { attrs: ' r="B1"', inner: '' }])
  })
})
