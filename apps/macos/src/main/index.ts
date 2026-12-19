import { app, BrowserWindow, Menu, clipboard, ipcMain, protocol, session } from 'electron'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCloseGate } from './close-gate'
import { openJsonFromDisk, type MacOpenResult } from './document-io'
import { readEditorFontFile, writeEditorFontResult } from './editor-font-file'
import { readJsonHistoryFile, writeJsonHistoryFile } from './json-history-file'
import { openDocument, saveDocument, saveDocumentAs, confirmDiscard, type WindowGrants } from './ipc-handlers'
import { shouldBlockRequest, windowSecurityOptions } from './navigation'
import { resolveRendererFile } from './renderer-path'
import { applyCloseChoice, releaseClosedWindow, sendToLiveWindow, senderWebContentsId } from './window-lifetime'

import { RecentDocuments } from './recent-documents'

let recent: RecentDocuments | null = null
let quitting = false
let pendingOpen: string | null = null
function remember(path: string, content: string, modifiedAt: number): void {
  try { recent?.remember(path, content, modifiedAt) } catch (error) { console.error('Recent documents could not be saved', error) }
}
function accept(opened: MacOpenResult): MacOpenResult {
  if (opened.status === 'ok') {
    grants.clear()
    grants.set(opened.path, opened.stamp)
    remember(opened.path, opened.content, opened.stamp.mtimeMs)
  }
  return opened
}
async function openRemembered(path: string | null): Promise<MacOpenResult> {
  if (path === null) return { status: 'canceled' }
  const result = await openJsonFromDisk(path)
  return accept(result)
}
async function openPending(): Promise<MacOpenResult> {
  const file = pendingOpen
  pendingOpen = null
  return openRemembered(file)
}

const grants: WindowGrants = new Map()
const closeGate = createCloseGate()
let editorWindow: BrowserWindow | null = null

const rendererRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../renderer')

function contentType(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8'
  if (file.endsWith('.js')) return 'text/javascript'
  if (file.endsWith('.css')) return 'text/css'
  if (file.endsWith('.json')) return 'application/json'
  if (file.endsWith('.svg')) return 'image/svg+xml'
  if (file.endsWith('.png')) return 'image/png'
  if (file.endsWith('.ttf')) return 'font/ttf'
  return 'application/octet-stream'
}

function registerAppProtocol(): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    let pathname = decodeURIComponent(url.pathname)
    if (pathname === '/' || pathname === '') {
      pathname = '/index.html'
    }
    const file = resolveRendererFile(rendererRoot, pathname)
    if (file === null) {
      return new Response('denied', { status: 403 })
    }
    try {
      const bytes = await readFile(file)
      return new Response(bytes, {
        headers: {
          'content-type': contentType(file),
          'content-security-policy': "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'"
        }
      })
    } catch {
      return new Response('missing', { status: 404 })
    }
  })
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 760,
    title: '枝序',
    webPreferences: {
      ...windowSecurityOptions(),
      preload: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../preload/index.cjs')
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (shouldBlockRequest(url)) {
      event.preventDefault()
    }
  })
  window.on('close', (event) => {
    if (window.isDestroyed()) {
      return
    }
    const dirty = edited(window)
    if (closeGate.shouldPrevent(dirty)) {
      event.preventDefault()
      sendToLiveWindow(window, 'jsonbranch:menu', 'close')
    }
  })
  window.on('closed', () => {
    editorWindow = releaseClosedWindow(editorWindow, window)
  })
  editorWindow = window
  void window.loadURL('app://jsonbranch/index.html')
  return window
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
])

app.whenReady().then(() => {
  registerAppProtocol()
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (shouldBlockRequest(details.url)) {
      callback({ cancel: true })
      return
    }
    callback({})
  })
  try { recent = new RecentDocuments(app.getPath('userData')) }
  catch (error) { console.error('Recent documents could not be read', error) }
  ipcMain.handle('jsonbranch:listRecentDocuments', () => {
    if (!recent) throw new Error('Recent documents unavailable')
    return recent.list()
  })
  ipcMain.handle('jsonbranch:restoreDocument', () => pendingOpen !== null ? openPending() : openRemembered(recent?.active ?? null))
  ipcMain.handle('jsonbranch:openPendingDocument', () => openPending())
  ipcMain.handle('jsonbranch:openRecentDocument', (_event, file: string) =>
    typeof file === 'string' && recent?.has(file) ? openRemembered(file) : { status: 'canceled' })
  ipcMain.handle('jsonbranch:readRecentVersion', (_event, file: string, at: number) => recent?.version(file, at) ?? null)
  ipcMain.handle('jsonbranch:openSelectedFile', (event, file: unknown) => {
    if (editorWindow === null || ownerFromSender(event.sender) !== editorWindow ||
        event.senderFrame !== event.sender.mainFrame || typeof file !== 'string' || !path.isAbsolute(file)) {
      return { status: 'error', reason: 'not-file' }
    }
    return openRemembered(file)
  })
  ipcMain.handle('jsonbranch:openDocument', async (event) => accept(await openDocument(ownerFromSender(event.sender))))
  ipcMain.handle('jsonbranch:saveDocument', async (_event, input: { path: string; content: string; previous: string; overwrite: boolean }) => {
    const result = await saveDocument(grants, input)
    if (result.status === 'ok') remember(result.path, input.content, result.stamp.mtimeMs)
    return result
  })
  ipcMain.handle('jsonbranch:saveDocumentAs', async (event, input: { content: string }) => {
    const result = await saveDocumentAs(grants, input.content, ownerFromSender(event.sender))
    if (result.status === 'ok') remember(result.path, input.content, result.stamp.mtimeMs)
    return result
  })
  ipcMain.on('jsonbranch:window-action-ready', (event, action) => {
    const window = ownerFromSender(event.sender)
    if (window === null || window !== editorWindow) return
    if (action === 'quit') {
      quitting = true
      closeGate.arm()
      app.quit()
    } else if (action === 'close') {
      applyCloseChoice(window, 'arm-and-close', () => closeGate.arm())
    }
  })
  ipcMain.handle('jsonbranch:writeClipboard', async (_event, text: string) => {
    clipboard.writeText(text)
  })
  ipcMain.handle('jsonbranch:readEditorFontSize', () => readEditorFontFile(app.getPath('userData')))
  ipcMain.handle('jsonbranch:writeEditorFontSize', (_event, size: unknown) => writeEditorFontResult(app.getPath('userData'), size))
  ipcMain.handle('jsonbranch:readJsonHistory', () => readJsonHistoryFile(app.getPath('userData')))
  ipcMain.handle('jsonbranch:writeJsonHistory', (_event, entries: unknown) => {
    writeJsonHistoryFile(app.getPath('userData'), Array.isArray(entries) ? entries : [])
  })
  ipcMain.handle('jsonbranch:confirmDiscard', async (event) => confirmDiscard(ownerFromSender(event.sender)))
  ipcMain.on('jsonbranch:os-close-ready', (event) => {
    applyCloseChoice(ownerFromSender(event.sender), 'arm-and-close', () => closeGate.arm())
  })
  createWindow()
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '枝序',
        submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }]
      },
      {
        label: '文件',
        submenu: [
          { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => sendToLiveWindow(editorWindow, 'jsonbranch:menu', 'open') },
          { label: '存储', accelerator: 'CmdOrCtrl+S', click: () => sendToLiveWindow(editorWindow, 'jsonbranch:menu', 'save') },
          { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendToLiveWindow(editorWindow, 'jsonbranch:menu', 'save-as') }
        ]
      },
      { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }
    ])
  )
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

function ownerFromSender(sender: Electron.WebContents): BrowserWindow | null {
  if (senderWebContentsId(sender) === null) {
    return null
  }
  const owner = BrowserWindow.fromWebContents(sender)
  if (owner === null || owner.isDestroyed()) {
    return null
  }
  return owner
}

function edited(window: BrowserWindow): boolean {
  return window.getTitle().endsWith(' • 未存储')
}

app.on('open-file', (event, file) => {
  event.preventDefault()
  pendingOpen = file
  if (!app.isReady()) return
  if (editorWindow === null || editorWindow.isDestroyed()) {
    createWindow()
  } else {
    sendToLiveWindow(editorWindow, 'jsonbranch:menu', 'open-from-os')
  }
})

app.on('before-quit', (event) => {
  if (editorWindow && !editorWindow.isDestroyed() && edited(editorWindow) && !quitting) {
    event.preventDefault()
    sendToLiveWindow(editorWindow, 'jsonbranch:menu', 'quit')
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
