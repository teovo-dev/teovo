import { createContext, useContext } from 'react'

/**
 * The words on the full-screen viewer and the download menu around every view and picture. Give
 * `AssistantProvider` the ones to change (`labels={{ fullScreen: 'Plein écran' }}`); the rest stay as they are here.
 */
export interface Labels {
  /** The button that opens a view or picture full screen. */
  fullScreen: string
  /** The download button, and the start of its name when it saves one thing ("Download: CSV"). */
  download: string
  /** The viewer's close button. */
  close: string
  /** Said (to screen readers, and on the button) once a file is saved. */
  saved: string
  /** Said once something is copied. */
  copied: string
  /** A table's or chart's rows as a CSV file. */
  csv: string
  /** A table's or chart's rows copied, to paste into a spreadsheet. */
  copyTable: string
  /** The browser's print window, where Save as PDF is. */
  pdf: string
  /** A picture of a table, chart, record or tiles. */
  png: string
  /** A chart as an SVG drawing. */
  svg: string
  /** An HTML drawing as a web page of its own. */
  html: string
  /** A picture in the chat, saved as its file. */
  picture: string
  /** An app's own view saved as a picture of what it shows. */
  asPicture: string
  /** Shown when making or saving a file failed. */
  failed: string
  /** Shown where the browser can't copy. */
  cantCopy: string
  /** Shown where the browser can't print. */
  cantPrint: string
}

export const defaultLabels: Labels = {
  fullScreen: 'Full screen',
  download: 'Download',
  close: 'Close',
  saved: 'Saved',
  copied: 'Copied',
  csv: 'CSV, for a spreadsheet',
  copyTable: 'Copy as a table',
  pdf: 'Print or save as PDF',
  png: 'Picture (PNG)',
  svg: 'Drawing (SVG)',
  html: 'Web page (HTML)',
  picture: 'Save the picture',
  asPicture: 'Save as a picture',
  failed: 'That couldn’t be saved.',
  cantCopy: 'This browser can’t copy here.',
  cantPrint: 'This browser can’t print.',
}

export const LabelsContext = createContext<Labels>(defaultLabels)

/** The labels in use: the provider's, or the defaults outside one. */
export const useLabels = (): Labels => useContext(LabelsContext)
