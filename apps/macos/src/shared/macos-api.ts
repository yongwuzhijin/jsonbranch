import type { JsonHistoryEntry } from '@jsonbranch/json-core'

export type MacFileStamp = {
  mtimeMs: number
  size: number
}

export type MacOpenResult =
  | { status: 'canceled' }
  | { status: 'error'; reason: 'not-file' | 'bad-extension' | 'not-utf8' | 'too-large' }
  | { status: 'ok'; path: string; content: string; stamp: MacFileStamp }

export type MacSaveResult =
  | { status: 'ok'; path: string; stamp: MacFileStamp }
  | { status: 'canceled' }
  | { status: 'unchanged' }
  | { status: 'stale' }
  | { status: 'denied' }
  | { status: 'failed'; message: string }

export type RecentDocument = { path: string; versions: number[]; modifiedAt?: number }
export type MacFileCommand = 'open' | 'save' | 'save-as' | 'close' | 'quit' | 'open-from-os'

export type JsonbranchApi = {
  restoreDocument(): Promise<MacOpenResult>
  openPendingDocument(): Promise<MacOpenResult>
  openRecentDocument(path: string): Promise<MacOpenResult>
  listRecentDocuments(): Promise<RecentDocument[]>
  readRecentVersion(path: string, at: number): Promise<string | null>
  onFileCommand(callback: (command: MacFileCommand) => void): () => void
  finishWindowAction(action: 'close' | 'quit'): void
  openSelectedFile(file: File): Promise<MacOpenResult>
  openDocument(): Promise<MacOpenResult>
  saveDocument(input: {
    path: string
    content: string
    previous: string
    stamp: MacFileStamp
    overwrite: boolean
  }): Promise<MacSaveResult>
  saveDocumentAs(input: { content: string }): Promise<MacSaveResult | { status: 'canceled' }>
  writeClipboard(text: string): Promise<void>
  confirmDiscard(): Promise<'save' | 'discard' | 'cancel'>
  onOpenFromOs(callback: (result: MacOpenResult) => void): () => void
  onRequestSaveClose(callback: () => void): () => void
  notifyOsCloseReady(): void
  readEditorFontSize(): Promise<number>
  writeEditorFontSize(size: number): Promise<{ ok: boolean }>
  readJsonHistory(): Promise<JsonHistoryEntry[]>
  writeJsonHistory(entries: JsonHistoryEntry[]): Promise<void>
}

export const jsonbranchMethods = [
  'restoreDocument',
  'openPendingDocument',
  'openRecentDocument',
  'listRecentDocuments',
  'readRecentVersion',
  'onFileCommand',
  'finishWindowAction',
  'openSelectedFile',
  'openDocument',
  'saveDocument',
  'saveDocumentAs',
  'writeClipboard',
  'confirmDiscard',
  'onOpenFromOs',
  'onRequestSaveClose',
  'notifyOsCloseReady',
  'readEditorFontSize',
  'writeEditorFontSize',
  'readJsonHistory',
  'writeJsonHistory'
] as const

declare global {
  interface Window {
    jsonbranch: JsonbranchApi
  }
}
