import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { saveDocumentAs } from './ipc-handlers'

const { showSaveDialog } = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog: { showSaveDialog } }))

const directory = mkdtempSync(join(tmpdir(), 'jsonbranch-dialog-'))
afterEach(() => { showSaveDialog.mockReset() })
afterAll(() => rmSync(directory, { recursive: true, force: true }))

it('asks for a destination on the owning window, writes exact text, and grants the result', async () => {
  const owner = {} as BrowserWindow
  const unsetExtension = join(directory, 'draft')
  const output = unsetExtension + '.json'
  const text = '{"id":9007199254740993}'
  showSaveDialog.mockResolvedValue({ canceled: false, filePath: unsetExtension })
  const grants = new Map()
  try {
    expect(await saveDocumentAs(grants, text, owner)).toMatchObject({ status: 'ok', path: expect.stringContaining('draft.json') })
    expect(showSaveDialog).toHaveBeenCalledWith(owner, { filters: [{ name: 'JSON', extensions: ['json'] }] })
    expect(readFileSync(output, 'utf8')).toBe(text)
    expect(grants.size).toBe(1)
  } finally { rmSync(output, { force: true }) }
})

it('cancels without writing or revoking the original grant', async () => {
  showSaveDialog.mockResolvedValue({ canceled: true })
  const grants = new Map([['/a.json', { mtimeMs: 1, size: 2 }]])
  expect(await saveDocumentAs(grants, '{}', null)).toEqual({ status: 'canceled' })
  expect(grants.has('/a.json')).toBe(true)
})
