import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadEditorFontSize, saveEditorFontSize, type StorageArea } from './storage'
import { AUTO_SAVE_MS, ViewerApp } from './viewer'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function autoSave(ms = AUTO_SAVE_MS): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

describe('extension persistence', () => {
  it('does not replace typed text with a late storage read', async () => {
    let finish: (value: unknown) => void = () => {}
    const area: StorageArea = {
      get: (key) => {
        if (key !== 'document') {
          return Promise.resolve(undefined)
        }
        return new Promise((resolve) => { finish = resolve })
      },
      set: vi.fn(async () => {})
    }
    render(<ViewerApp area={area} locale="zh" />)
    expect(screen.queryByRole('textbox')).toBeNull()
    finish({ input: '{"late":1}', keepEscapes: true, showLineNumbers: false })
    expect(await screen.findByDisplayValue('{"late":1}')).toBeTruthy()
  })

  it('does not write an empty document when the stored record cannot be read', async () => {
    const area: StorageArea = {
      get: async () => { throw new Error('storage unavailable') },
      set: vi.fn(async () => {})
    }
    render(<ViewerApp area={area} locale="zh" />)
    expect((await screen.findByRole('alert')).textContent).toContain('无法读取本机记录')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":1}' } })
    expect(area.set).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('{"a":1}')).toBeTruthy()
  })

  it('keeps the text and reports a failed write', async () => {
    const area: StorageArea = {
      get: async () => ({ input: '{}', keepEscapes: true, showLineNumbers: false }),
      set: vi.fn(async () => { throw new Error('quota') })
    }
    vi.useFakeTimers()
    await act(async () => { render(<ViewerApp area={area} locale="zh" />) })
    const box = screen.getByDisplayValue('{}')
    fireEvent.change(box, { target: { value: '{"a":1}' } })
    expect(area.set).not.toHaveBeenCalled()
    await autoSave()
    expect(screen.getByRole('alert').textContent).toContain('无法保存在本机')
    expect(screen.getByDisplayValue('{"a":1}')).toBeTruthy()
  })

  it('returns 13 for a missing or illegal font value and does not write the document', async () => {
    const set = vi.fn(async () => {})
    expect(await loadEditorFontSize({ get: async () => undefined, set })).toBe(13)
    expect(await loadEditorFontSize({ get: async () => '13', set })).toBe(13)
    expect(await loadEditorFontSize({ get: async () => 11, set })).toBe(13)
    expect(await loadEditorFontSize({ get: async () => { throw new Error('storage unavailable') }, set })).toBe(13)
    expect(set).not.toHaveBeenCalled()
    await saveEditorFontSize({ get: async () => undefined, set }, 18)
    expect(set).toHaveBeenCalledWith('editorFontSize', 18)
    expect(set).not.toHaveBeenCalledWith('document', expect.anything())
  })

  it('remembers a font change without rewriting the document record', async () => {
    const set = vi.fn(async () => {})
    const area: StorageArea = {
      get: async (key) => (key === 'document' ? { input: '{"a":1}', keepEscapes: true, showLineNumbers: false } : undefined),
      set
    }
    render(<ViewerApp area={area} locale="zh" />)
    expect(await screen.findByDisplayValue('{"a":1}')).toBeTruthy()
    expect(set).not.toHaveBeenCalled()
    set.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '增大字号，当前 13' }))
    expect(await screen.findByRole('button', { name: '增大字号，当前 14' })).toBeTruthy()
    expect(set).toHaveBeenCalledWith('editorFontSize', 14)
    expect(set).not.toHaveBeenCalledWith('document', expect.anything())
    expect(screen.getByDisplayValue('{"a":1}')).toBeTruthy()
  })

  it('keeps the selected font and the document when font storage fails', async () => {
    vi.useFakeTimers()
    let failFont = true
    const set = vi.fn(async (key: string) => {
      if (key === 'editorFontSize' && failFont) {
        throw new Error('quota')
      }
    })
    const area: StorageArea = {
      get: async (key) => (key === 'document' ? { input: '{}', keepEscapes: true, showLineNumbers: false } : 13),
      set
    }
    await act(async () => { render(<ViewerApp area={area} locale="zh" />) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '增大字号，当前 13' })) })
    expect(screen.getByRole('alert').textContent).toContain('字号未能记在本机')
    expect(screen.getByRole('button', { name: '增大字号，当前 14' })).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"b":2}' } })
    expect(screen.getByDisplayValue('{"b":2}')).toBeTruthy()
    await autoSave()
    expect(set).toHaveBeenCalledWith('document', expect.objectContaining({ input: '{"b":2}' }))
    expect(screen.getByText('字号未能记在本机')).toBeTruthy()
    failFont = false
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '增大字号，当前 14' })) })
    expect(screen.getByRole('button', { name: '增大字号，当前 15' })).toBeTruthy()
    expect(screen.queryByText('字号未能记在本机')).toBeNull()
  })

  it('uses the English font error without blocking the editor', async () => {
    const area: StorageArea = {
      get: async (key) => (key === 'document' ? { input: '{}', keepEscapes: true, showLineNumbers: false } : 13),
      set: async (key) => {
        if (key === 'editorFontSize') {
          throw new Error('quota')
        }
      }
    }
    render(<ViewerApp area={area} locale="en" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Increase font size, current 13' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Font size was not saved on this device.')
    expect(screen.getByDisplayValue('{}')).toBeTruthy()
  })

  it('saves the latest draft every 30 seconds without creating snapshots and restores it', async () => {
    const values = new Map<string, unknown>()
    const set = vi.fn(async (key: string, value: unknown) => { values.set(key, value) })
    const area: StorageArea = { get: async (key) => values.get(key), set }
    vi.useFakeTimers()
    await act(async () => { render(<ViewerApp area={area} locale="zh" />) })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":1}' } })
    await autoSave(29_000)
    expect(set).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{draft' } })
    await autoSave(1000)
    expect(values.get('document')).toMatchObject({ input: '{draft', activeHistoryId: null })
    expect(values.get('jsonHistory')).toEqual([])
    const count = set.mock.calls.length
    await autoSave()
    expect(set).toHaveBeenCalledTimes(count)
    cleanup()
    vi.useRealTimers()
    render(<ViewerApp area={area} locale="zh" />)
    expect(await screen.findByDisplayValue('{draft')).toBeTruthy()
    expect(document.querySelectorAll('.json-history-card')).toHaveLength(0)
  })

  it('persists explicit new/snapshot immediately and retains the active record after reload', async () => {
    const values = new Map<string, unknown>()
    const area: StorageArea = {
      get: async (key) => values.get(key),
      set: vi.fn(async (key, value) => { values.set(key, value) })
    }
    vi.useFakeTimers()
    await act(async () => { render(<ViewerApp area={area} locale="zh" />) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新建 JSON' })) })
    const id = (values.get('document') as { activeHistoryId: string }).activeHistoryId
    expect(id).toBeTruthy()
    expect(values.get('jsonHistory')).toEqual([expect.objectContaining({ id, text: '' })])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":1}' } })
    fireEvent.click(screen.getByRole('button', { name: '添加转义' }))
    await autoSave()
    expect(values.get('jsonHistory')).toEqual([expect.objectContaining({ id, text: '"{\\"a\\":1}"' })])
    cleanup()
    vi.useRealTimers()
    render(<ViewerApp area={area} locale="zh" />)
    await screen.findByDisplayValue('"{\\"a\\":1}"')
    fireEvent.click(screen.getByRole('button', { name: '去除转义' }))
    expect(document.querySelectorAll('.json-history-card')).toHaveLength(1)
    expect(document.querySelector('.json-history-preview')?.textContent).toBe('{"a":1}')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存当前快照' })) })
    expect(values.get('jsonHistory')).toHaveLength(2)
    const latestId = (values.get('document') as { activeHistoryId: string }).activeHistoryId
    expect(latestId).not.toBe(id)
  })

  it('serializes slow autosaves so an older draft cannot overwrite a newer one', async () => {
    vi.useFakeTimers()
    let finish: () => void = () => {}
    const values = new Map<string, unknown>()
    values.set('document', { input: '{"a":0}', keepEscapes: true, showLineNumbers: false })
    let firstWrite = true
    const set = vi.fn(async (key: string, value: unknown) => {
      if (firstWrite) {
        firstWrite = false
        await new Promise<void>((resolve) => { finish = resolve })
      }
      values.set(key, value)
    })
    const area: StorageArea = { get: async (key) => values.get(key), set }
    await act(async () => { render(<ViewerApp area={area} locale="zh" />) })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":1}' } })
    await autoSave()
    // Reverting to the last saved content must still queue behind the older write.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":0}' } })
    await autoSave()
    expect(set).toHaveBeenCalledTimes(1)
    await act(async () => { finish() })
    expect(values.get('document')).toMatchObject({ input: '{"a":0}' })
    expect(set.mock.calls.filter(([key]) => key === 'document').map(([, value]) => value)).toEqual([
      expect.objectContaining({ input: '{"a":1}' }),
      expect.objectContaining({ input: '{"a":0}' })
    ])
  })
})