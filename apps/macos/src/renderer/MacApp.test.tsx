import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JsonbranchApi } from '../shared/macos-api'
import { MacApp } from './MacApp'

afterEach(() => {
  cleanup()
  delete (window as { jsonbranch?: JsonbranchApi }).jsonbranch
})

function useChinese(): void {
  Object.defineProperty(window.navigator, 'language', { configurable: true, value: 'zh-CN' })
}

function installApi(overrides: Partial<JsonbranchApi>): JsonbranchApi {
  const api: JsonbranchApi = {
    restoreDocument: vi.fn(async () => ({ status: 'canceled' as const })),
    openPendingDocument: vi.fn(async () => ({ status: 'canceled' as const })),
    openRecentDocument: vi.fn(async () => ({ status: 'canceled' as const })),
    listRecentDocuments: vi.fn(async () => []),
    readRecentVersion: vi.fn(async () => null),
    onFileCommand: () => () => {},
    finishWindowAction: vi.fn(),
    openSelectedFile: vi.fn(async () => ({ status: 'canceled' as const })),
    openDocument: vi.fn(async () => ({ status: 'canceled' as const })),
    saveDocument: vi.fn(async () => ({ status: 'denied' as const })),
    saveDocumentAs: vi.fn(async () => ({ status: 'canceled' as const })),
    writeClipboard: vi.fn(async () => {}),
    confirmDiscard: vi.fn(async () => 'cancel' as const),
    onOpenFromOs: () => () => {},
    onRequestSaveClose: () => () => {},
    notifyOsCloseReady: () => {},
    readEditorFontSize: vi.fn(async () => 13),
    writeEditorFontSize: vi.fn(async () => ({ ok: true })),
    readJsonHistory: vi.fn(async () => []),
    writeJsonHistory: vi.fn(async () => {}),
    ...overrides
  }
  window.jsonbranch = api
  return api
}

describe('MacApp editor font', () => {
  it('restores a valid size and falls back when the read fails', async () => {
    useChinese()
    installApi({ readEditorFontSize: vi.fn(async () => 18) })
    render(<MacApp />)
    expect(await screen.findByRole('button', { name: '增大字号，当前 18' })).toBeTruthy()
    cleanup()
    useChinese()
    installApi({ readEditorFontSize: vi.fn(async () => { throw new Error('missing') }) })
    render(<MacApp />)
    expect(await screen.findByRole('button', { name: '增大字号，当前 13' })).toBeTruthy()
  })

  it('keeps the new size visible when the preference write fails and does not save a file', async () => {
    useChinese()
    const api = installApi({
      readEditorFontSize: vi.fn(async () => 13),
      writeEditorFontSize: vi.fn(async () => ({ ok: false }))
    })
    render(<MacApp />)
    fireEvent.click(await screen.findByRole('button', { name: '增大字号，当前 13' }))
    expect(await screen.findByText('字号未能记在本机')).toBeTruthy()
    expect(screen.getByRole('button', { name: '增大字号，当前 14' })).toBeTruthy()
    expect(api.saveDocument).not.toHaveBeenCalled()
    expect(api.saveDocumentAs).not.toHaveBeenCalled()
    expect(screen.getByText('未打开的文档')).toBeTruthy()
    expect(screen.queryByText('未存储')).toBeNull()
  })
})

describe('MacApp new documents', () => {
  it('waits for the history read before allowing a new record', async () => {
    useChinese()
    let finish: (entries: []) => void = () => {}
    installApi({ readJsonHistory: () => new Promise((resolve) => { finish = resolve }) })
    await act(async () => { render(<MacApp />) })
    expect(screen.getByRole('button', { name: '新建 JSON' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: '保存当前快照' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { finish([]) })
    fireEvent.click(screen.getByRole('button', { name: '新建 JSON' }))
    expect(document.querySelectorAll('.json-history-card')).toHaveLength(1)
  })

  it('creates an explicit record and prompts even when closing a blank new JSON', async () => {
    useChinese()
    const api = installApi({})
    await act(async () => { render(<MacApp />) })
    fireEvent.click(screen.getByRole('button', { name: '新建 JSON' }))
    expect(document.querySelectorAll('.json-history-card')).toHaveLength(1)
    expect(document.title).toContain('未存储')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.saveDocumentAs).not.toHaveBeenCalled()
  })

  it('keeps a new JSON open if Save As is canceled and saves it before an OS close', async () => {
    useChinese()
    const saveDocumentAs = vi.fn()
      .mockResolvedValueOnce({ status: 'canceled' })
      .mockResolvedValueOnce({ status: 'ok', path: '/new.json', stamp: { mtimeMs: 1, size: 7 } })
    const notifyOsCloseReady = vi.fn()
    installApi({ saveDocumentAs, notifyOsCloseReady })
    await act(async () => { render(<MacApp />) })
    fireEvent.click(screen.getByRole('button', { name: '新建 JSON' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":1}' } })
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '存储' })) })
    expect(screen.getByDisplayValue('{"a":1}')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(notifyOsCloseReady).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await act(async () => { window.dispatchEvent(new Event('jsonbranch-request-save-close')) })
    expect(saveDocumentAs).toHaveBeenLastCalledWith({ content: '{"a":1}' })
    expect(notifyOsCloseReady).toHaveBeenCalledTimes(1)
  })

  it('does not lose unsaved text on New and does not remount the editor on Save As', async () => {
    useChinese()
    const api = installApi({
      saveDocumentAs: vi.fn(async () => ({ status: 'ok' as const, path: '/new.json', stamp: { mtimeMs: 1, size: 7 } })),
      saveDocument: vi.fn(async () => ({ status: 'ok' as const, path: '/new.json', stamp: { mtimeMs: 2, size: 7 } }))
    })
    await act(async () => { render(<MacApp />) })
    fireEvent.click(screen.getByRole('button', { name: '新建 JSON' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":1}' } })
    fireEvent.click(screen.getByRole('button', { name: '新建 JSON' }))
    expect(document.querySelectorAll('.json-history-card')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByDisplayValue('{"a":1}')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    expect(screen.getByText('new.json')).toBeTruthy()
    expect(screen.queryByText('未存储')).toBeNull()
    expect(screen.getByDisplayValue('{"a":1}')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a":2}' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    expect(api.saveDocument).toHaveBeenCalledWith(expect.objectContaining({ path: '/new.json', content: '{"a":2}', previous: '{"a":1}' }))
    expect(document.querySelectorAll('.json-history-card')).toHaveLength(1)
  })
})

describe('MacApp file session', () => {
  const content = '{"version":2}'
  const opened = { status: 'ok' as const, path: '/tmp/test.json', content, stamp: { mtimeMs: 2, size: content.length } }

  it('reopens the last disk document and lists recent files', async () => {
    useChinese()
    const api = installApi({
      restoreDocument: vi.fn(async () => opened),
      listRecentDocuments: vi.fn(async () => [{ path: '/tmp/other.json', versions: [] }]),
      openRecentDocument: vi.fn(async () => ({ ...opened, path: '/tmp/other.json' }))
    })
    render(<MacApp />)
    expect(await screen.findByDisplayValue(content)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '最近文件' }))
    fireEvent.click(await screen.findByRole('button', { name: 'other.json' }))
    expect(await screen.findByText('other.json')).toBeTruthy()
    expect(api.openRecentDocument).toHaveBeenCalledWith('/tmp/other.json')
  })

  it('opens an old version as a new draft without overwriting the active file', async () => {
    useChinese()
    const at = 1000
    const api = installApi({
      restoreDocument: vi.fn(async () => opened),
      listRecentDocuments: vi.fn(async () => [{ path: '/tmp/test.json', versions: [at] }]),
      readRecentVersion: vi.fn(async () => '{"version":1}')
    })
    render(<MacApp />)
    fireEvent.click(await screen.findByRole('button', { name: '最近文件' }))
    fireEvent.click(await screen.findByRole('button', { name: /打开副本/ }))
    expect(await screen.findByDisplayValue('{"version":1}')).toBeTruthy()
    expect(screen.getByText('未打开的文档')).toBeTruthy()
    expect(api.saveDocument).not.toHaveBeenCalled()
    expect(api.saveDocumentAs).not.toHaveBeenCalled()
  })

  it('opens Save As from the toolbar and native menu; closes only after a successful Save', async () => {
    useChinese()
    let command: Parameters<import('../shared/macos-api').JsonbranchApi['onFileCommand']>[0] = () => {}
    const saveDocumentAs = vi.fn()
      .mockResolvedValueOnce({ status: 'canceled' })
      .mockResolvedValueOnce({ status: 'canceled' })
      .mockResolvedValueOnce({ status: 'canceled' })
      .mockResolvedValueOnce({ status: 'ok', path: opened.path, stamp: opened.stamp })
    const api = installApi({ saveDocumentAs, onFileCommand: (cb) => { command = cb; return () => {} } })
    render(<MacApp />)
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: content } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '另存为' })) })
    await act(async () => { command('save-as') })
    expect(saveDocumentAs).toHaveBeenCalledTimes(2)
    act(() => { command('close') })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '存储' })) })
    expect(screen.getByDisplayValue(content)).toBeTruthy()
    expect(api.finishWindowAction).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '存储' })) })
    expect(saveDocumentAs).toHaveBeenLastCalledWith({ content })
    expect(api.finishWindowAction).toHaveBeenCalledExactlyOnceWith('close')
  })
})

describe('MacApp opens user-selected files', () => {
  const file = new File(['{"loaded":true}'], 'picked.json', { type: 'application/json' })
  const result = {
    status: 'ok' as const,
    path: '/tmp/picked.json',
    content: '{"loaded":true}',
    stamp: { mtimeMs: 1, size: 15 }
  }

  it('opens the picker from the toolbar and loads the selected disk file', async () => {
    useChinese()
    const api = installApi({ openSelectedFile: vi.fn(async () => result) })
    render(<MacApp />)
    const button = await screen.findByRole('button', { name: '打开' })
    const input = screen.getByTestId('mac-file-picker') as HTMLInputElement
    const click = vi.spyOn(input, 'click')
    fireEvent.click(button)
    expect(click).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByDisplayValue(result.content)).toBeTruthy()
    expect(api.openSelectedFile).toHaveBeenCalledWith(file)
  })

  it('captures a file dropped over the editor without overwriting dirty text on cancel', async () => {
    useChinese()
    const api = installApi({ openSelectedFile: vi.fn(async () => result) })
    render(<MacApp />)
    const editor = await screen.findByRole('textbox')
    fireEvent.change(editor, { target: { value: '{"draft":1}' } })
    const dataTransfer = { files: [file], types: ['Files'], dropEffect: 'none' }
    expect(fireEvent.dragOver(editor, { dataTransfer })).toBe(false)
    expect(dataTransfer.dropEffect).toBe('copy')
    expect(fireEvent.drop(editor, { dataTransfer })).toBe(false)
    expect(api.openSelectedFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByDisplayValue('{"draft":1}')).toBeTruthy()
    fireEvent.drop(editor, { dataTransfer })
    fireEvent.click(screen.getByRole('button', { name: '不存储' }))
    expect(await screen.findByDisplayValue(result.content)).toBeTruthy()
    expect(api.openSelectedFile).toHaveBeenCalledTimes(1)
  })
})
