import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { JsonbranchApi, MacOpenResult, MacFileCommand } from '../shared/macos-api'

const api: JsonbranchApi = {
  restoreDocument: () => ipcRenderer.invoke('jsonbranch:restoreDocument'),
  openPendingDocument: () => ipcRenderer.invoke('jsonbranch:openPendingDocument'),
  openRecentDocument: (path) => ipcRenderer.invoke('jsonbranch:openRecentDocument', path),
  listRecentDocuments: () => ipcRenderer.invoke('jsonbranch:listRecentDocuments'),
  readRecentVersion: (path, at) => ipcRenderer.invoke('jsonbranch:readRecentVersion', path, at),
  onFileCommand: (callback) => {
    const listener = (_event: IpcRendererEvent, command: MacFileCommand) => callback(command)
    ipcRenderer.on('jsonbranch:menu', listener)
    return () => ipcRenderer.removeListener('jsonbranch:menu', listener)
  },
  finishWindowAction: (action) => ipcRenderer.send('jsonbranch:window-action-ready', action),
  openSelectedFile: (file) => {
    const path = webUtils.getPathForFile(file)
    return path ? ipcRenderer.invoke('jsonbranch:openSelectedFile', path) : Promise.resolve({ status: 'error', reason: 'not-file' })
  },
  openDocument: () => ipcRenderer.invoke('jsonbranch:openDocument'),
  saveDocument: (input) => ipcRenderer.invoke('jsonbranch:saveDocument', input),
  saveDocumentAs: (input) => ipcRenderer.invoke('jsonbranch:saveDocumentAs', input),
  writeClipboard: (text) => ipcRenderer.invoke('jsonbranch:writeClipboard', text),
  confirmDiscard: () => ipcRenderer.invoke('jsonbranch:confirmDiscard'),
  onOpenFromOs: (callback) => {
    const listener = (_event: IpcRendererEvent, result: MacOpenResult) => callback(result)
    ipcRenderer.on('jsonbranch:openFromOs', listener)
    return () => ipcRenderer.removeListener('jsonbranch:openFromOs', listener)
  },
  onRequestSaveClose: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('jsonbranch:request-save-close', listener)
    return () => ipcRenderer.removeListener('jsonbranch:request-save-close', listener)
  },
  readEditorFontSize: () => ipcRenderer.invoke('jsonbranch:readEditorFontSize'),
  writeEditorFontSize: (size: number) => ipcRenderer.invoke('jsonbranch:writeEditorFontSize', size),
  readJsonHistory: () => ipcRenderer.invoke('jsonbranch:readJsonHistory'),
  writeJsonHistory: (entries) => ipcRenderer.invoke('jsonbranch:writeJsonHistory', entries),
  notifyOsCloseReady: () => {
    ipcRenderer.send('jsonbranch:os-close-ready')
  }
}

contextBridge.exposeInMainWorld('jsonbranch', Object.freeze(api))
