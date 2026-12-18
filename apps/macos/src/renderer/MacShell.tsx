import { createJsonDocument, isDirty, type JsonDocument, type JsonHistoryEntry } from '@jsonbranch/json-core'
import { IconButton, JsonWorkbench, TextSlot } from '@jsonbranch/json-view'
import { FileDown, FolderOpen, Save, X } from 'lucide-react'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { MacFileCommand, MacFileStamp, MacSaveResult, RecentDocument } from '../shared/macos-api'
import logoUrl from '../../../../build/icon.png'
import './mac-shell.css'

type Save = (content: string, options?: { overwrite?: boolean }) => Promise<MacSaveResult>

const copy = {
  zh: {
    close: '关闭',
    save: '存储',
    discard: '不存储',
    cancel: '取消',
    overwrite: '覆盖',
    dirty: '未存储',
    untitled: '未打开的文档',
    open: '打开',
    saveFile: '保存',
    saveAs: '另存为',
    openHint: '打开 ⌘O',
    saveHint: '保存 ⌘S',
    saveAsHint: '另存为 ⇧⌘S',
    ask: '关闭前要存储这份 JSON 吗？',
    stale: '磁盘上的文件已经变了。要覆盖它吗？'
  },
  en: {
    close: 'Close',
    save: 'Save',
    discard: "Don't Save",
    cancel: 'Cancel',
    overwrite: 'Overwrite',
    dirty: 'Unsaved',
    untitled: 'Untitled',
    open: 'Open',
    saveFile: 'Save',
    saveAs: 'Save As',
    openHint: 'Open ⌘O',
    saveHint: 'Save ⌘S',
    saveAsHint: 'Save As ⇧⌘S',
    ask: 'Save this JSON before closing?',
    stale: 'The file on disk has changed. Overwrite it?'
  }
}

export function MacShell(props: {
  path: string | null
  initial: string
  isNew?: boolean
  locale: 'zh' | 'en'
  save: Save
  onOpen?: () => void
  onOpenSelected?: (file: File) => void
  onOpenFromSystem?: () => void
  recent?: RecentDocument[]
  onOpenRecent?: (path: string) => void
  onLoadVersion?: (path: string, at: number) => void
  onSaveAs?: (content: string) => Promise<MacSaveResult>
  onNewDocument?: () => void
  onClosed?: () => void
  onOsCloseReady?: () => void
  editorFontSize?: number
  onEditorFontSize?: (size: number) => void
  history?: readonly JsonHistoryEntry[]
  historyReady?: boolean
  activeHistoryId?: string | null
  onActiveHistoryChange?: (id: string | null) => void
  onHistoryChange?: (entries: JsonHistoryEntry[]) => void
}): JSX.Element {
  const text = copy[props.locale]
  const [document, setDocument] = useState<JsonDocument>(() => createJsonDocument(props.initial))
  const [dialog, setDialog] = useState<'dirty' | 'stale' | null>(null)
  const [intent, setIntent] = useState<'close' | 'open' | 'new' | 'stay'>('close')
  const intentRef = useRef(intent)
  function chooseIntent(next: typeof intent): void {
    intentRef.current = next
    setIntent(next)
  }
  const [closed, setClosed] = useState(false)
  const [error, setError] = useState('')
  const osClose = useRef(false)
  const windowAction = useRef<'close' | 'quit' | null>(null)
  const pendingSwitch = useRef<(() => void) | null>(null)
  const commandRef = useRef<(command: MacFileCommand) => void>(() => {})
  const saving = useRef(false)
  const filePicker = useRef<HTMLInputElement>(null)
  const receiveFilesRef = useRef<(files: FileList) => void>(() => {})
  const [recentOpen, setRecentOpen] = useState(false)
  const storeRef = useRef<(overwrite: boolean, fromOs: boolean) => Promise<void>>(async () => {})
  const documentRef = useRef(document)
  documentRef.current = document
  const dirty = isDirty(document) || (props.isNew === true && props.path === null)

  useEffect(() => {
    const name = props.path?.split('/').at(-1) ?? '枝序'
    globalThis.document.title = dirty ? `${name} • 未存储` : name
  }, [dirty, props.path])

  function finish(): void {
    const action = windowAction.current
    windowAction.current = null
    if (action !== null) {
      setDialog(null)
      window.jsonbranch?.finishWindowAction?.(action)
      return
    }
    setClosed(true)
    setDialog(null)
    props.onClosed?.()
  }

  async function store(overwrite: boolean, fromOs = osClose.current, saveAs = false): Promise<void> {
    if (saving.current) return
    saving.current = true
    const content = documentRef.current.input
    let result: MacSaveResult
    try {
      result = saveAs && props.onSaveAs
        ? await props.onSaveAs(content)
        : await props.save(content, { overwrite })
    } catch (error) {
      result = { status: 'failed', message: error instanceof Error ? error.message : String(error) }
    } finally {
      saving.current = false
    }
    if (result.status === 'ok' || result.status === 'unchanged') {
      setDocument((current) => ({ ...current, baseline: content }))
      setError('')
      // Edits made while the disk write was pending are still unsaved.
      if (documentRef.current.input !== content) {
        osClose.current = false
        setDialog('dirty')
        return
      }
      if (!fromOs && intentRef.current === 'stay') {
        setDialog(null)
        return
      }
      if (intentRef.current === 'open' && !fromOs) {
        setDialog(null)
        runPendingSwitch()
        return
      }
      if (intentRef.current === 'new' && !fromOs) {
        setDialog(null)
        props.onNewDocument?.()
        return
      }
      finish()
      if (fromOs) {
        osClose.current = false
        props.onOsCloseReady?.()
      }
      return
    }
    if (result.status === 'canceled') {
      osClose.current = false
      return
    }
    if (result.status === 'stale') {
      setDialog('stale')
      return
    }
    osClose.current = false
    setError(result.status === 'failed' ? result.message : result.status)
  }

  storeRef.current = store

  useEffect(() => {
    const onRequest = () => {
      osClose.current = true
      intentRef.current = 'close'
      setIntent('close')
      void storeRef.current(false, true)
    }
    window.addEventListener('jsonbranch-request-save-close', onRequest)
    const unsubscribe = window.jsonbranch?.onRequestSaveClose(onRequest) ?? (() => {})
    return () => {
      window.removeEventListener('jsonbranch-request-save-close', onRequest)
      unsubscribe()
    }
  }, [])

  function runPendingSwitch(): void {
    const next = pendingSwitch.current
    pendingSwitch.current = null
    next?.()
  }

  function requestSwitch(next?: () => void): void {
    if (!next || saving.current) return
    setRecentOpen(false)
    if (!dirty) {
      next()
      return
    }
    pendingSwitch.current = next
    windowAction.current = null
    chooseIntent('open')
    setDialog('dirty')
  }

  function saveHere(): void {
    if (!dirty || saving.current) return
    windowAction.current = null
    osClose.current = false
    chooseIntent('stay')
    void store(false, false)
  }

  function saveCopy(): void {
    if (saving.current || !props.onSaveAs) return
    windowAction.current = null
    osClose.current = false
    chooseIntent('stay')
    void store(false, false, true)
  }

  commandRef.current = (command) => {
    if (saving.current || dialog !== null) return
    switch (command) {
      case 'open': return requestSwitch(props.onOpen)
      case 'open-from-os': return requestSwitch(props.onOpenFromSystem)
      case 'save': return saveHere()
      case 'save-as': return saveCopy()
      case 'close':
      case 'quit':
        windowAction.current = command
        if (!dirty) return finish()
        chooseIntent('close')
        setDialog('dirty')
    }
  }

  useEffect(() => window.jsonbranch?.onFileCommand?.((command) => commandRef.current(command)), [])

  receiveFilesRef.current = (files) => {
    if (dialog !== null || saving.current) return
    const file = files[0]
    if (file && props.onOpenSelected) requestSwitch(() => props.onOpenSelected?.(file))
  }

  const acceptsFiles = props.onOpenSelected !== undefined
  useEffect(() => {
    if (!acceptsFiles || closed) return
    // Capture file drops before the code editor can treat them as text or the
    // browser can navigate to the file. Leave ordinary text drags alone.
    const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files')
    const dragover = (event: DragEvent) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const drop = (event: DragEvent) => {
      const files = event.dataTransfer?.files
      if (!files?.length && !isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (files?.length) receiveFilesRef.current(files)
    }
    window.addEventListener('dragover', dragover, true)
    window.addEventListener('drop', drop, true)
    return () => {
      window.removeEventListener('dragover', dragover, true)
      window.removeEventListener('drop', drop, true)
    }
  }, [acceptsFiles, closed])


  if (closed) {
    return <p>{props.locale === 'zh' ? '已关闭' : 'Closed'}</p>
  }

  const fileName = props.path?.split('/').at(-1) ?? text.untitled
  const canSave = dirty && (props.path !== null || props.onSaveAs !== undefined)

  return (
    <div className="mac-shell">
      <header className="mac-title">
        <div className="mac-brand">
          <img className="mac-logo" src={logoUrl} alt="" width={22} height={22} />
          <span className="mac-brand-name">枝序</span>
          <span className="mac-brand-en">JSONBranch</span>
        </div>
        <span className="mac-title-rule" aria-hidden="true" />
        <div className="mac-file">
          <span className="mac-filename">{fileName}</span>
          {dirty ? <span className="mac-dirty">{text.dirty}</span> : null}
        </div>
        <div className="mac-actions">
          {acceptsFiles && (
            <input
              hidden
              data-testid="mac-file-picker"
              ref={filePicker}
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                if (event.currentTarget.files) receiveFilesRef.current(event.currentTarget.files)
                event.currentTarget.value = ''
              }}
            />
          )}
          {props.onOpen || acceptsFiles ? (
            <IconButton
              hint={text.openHint}
              label={text.open}
              onClick={() => {
                if (saving.current || dialog !== null) return
                if (acceptsFiles) filePicker.current?.click()
                else requestSwitch(props.onOpen)
              }}
            >
              <FolderOpen size={16} aria-hidden="true" />
            </IconButton>
          ) : null}
          {props.recent && (
            <button type="button" className="mac-recent-toggle" aria-expanded={recentOpen} onClick={() => setRecentOpen(!recentOpen)}>
              {props.locale === 'zh' ? '最近文件' : 'Recent Files'}
            </button>
          )}
          <IconButton hint={text.saveHint} label={text.saveFile} disabled={!canSave} onClick={saveHere}>
            <Save size={16} aria-hidden="true" />
          </IconButton>
          {props.onSaveAs ? (
            <IconButton hint={text.saveAsHint} label={text.saveAs} onClick={saveCopy}>
              <FileDown size={16} aria-hidden="true" />
            </IconButton>
          ) : null}
          <IconButton
            hint={text.close}
            label={text.close}
            onClick={() => {
              if (saving.current) return
              windowAction.current = null
              if (!dirty) {
                finish()
                return
              }
              chooseIntent('close')
              setDialog('dirty')
            }}
          >
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      {recentOpen && (
        <div className="mac-recent" aria-label={props.locale === 'zh' ? '最近文件' : 'Recent Files'}>
          {props.recent?.length === 0 && <p>{props.locale === 'zh' ? '还没有打开过文件' : 'No recent files'}</p>}
          {props.recent?.map(({ path, versions }) => (
            <div key={path}>
              <button type="button" title={path} onClick={() => requestSwitch(() => props.onOpenRecent?.(path))}>
                {path.split('/').at(-1)}
              </button>
              {versions.length > 0 && <details>
                <summary>{props.locale === 'zh' ? '本地版本' : 'Local versions'}</summary>
                {versions.map((at) => (
                  <button type="button" key={at} onClick={() => requestSwitch(() => props.onLoadVersion?.(path, at))}>
                    {props.locale === 'zh' ? '打开副本：' : 'Open copy: '}
                    {new Date(at).toLocaleString()}
                  </button>
                ))}
              </details>}
            </div>
          ))}
        </div>
      )}
      {dialog === 'dirty' && (
        <div className="mac-dialog" role="dialog" aria-label={text.ask}>
          <p>{text.ask}</p>
          <button type="button" onClick={() => void store(false)}>
            {text.save}
          </button>
          <button
            type="button"
            onClick={() => {
              if (saving.current) return
              setDialog(null)
              if (intent === 'open') {
                runPendingSwitch()
                return
              }
              if (intent === 'new') {
                props.onNewDocument?.()
                return
              }
              finish()
            }}
          >
            {text.discard}
          </button>
          <button
            type="button"
            onClick={() => {
              if (saving.current) return
              windowAction.current = null
              pendingSwitch.current = null
              osClose.current = false
              setDialog(null)
            }}
          >
            {text.cancel}
          </button>
        </div>
      )}
      {dialog === 'stale' && (
        <div className="mac-dialog" role="dialog" aria-label={text.stale}>
          <p>{text.stale}</p>
          <button type="button" onClick={() => void store(true)}>
            {text.overwrite}
          </button>
          <button
            type="button"
            onClick={() => {
              if (intentRef.current === 'stay') {
                setDialog(null)
                return
              }
              setDialog('dirty')
            }}
          >
            {text.cancel}
          </button>
        </div>
      )}
      {error ? <p role="alert">{error}</p> : null}
      <JsonWorkbench
        document={document}
        locale={props.locale}
        editorFontSize={props.editorFontSize}
        onEditorFontSize={props.onEditorFontSize}
        history={props.history}
        historyReady={props.historyReady}
        activeHistoryId={props.activeHistoryId}
        onActiveHistoryChange={props.onActiveHistoryChange}
        onHistoryChange={props.onHistoryChange}
        onNewDocument={props.onNewDocument ? () => {
          if (dirty) {
            chooseIntent('new')
            setDialog('dirty')
            return
          }
          props.onNewDocument?.()
        } : undefined}
        onDocument={setDocument}
        TextSlot={TextSlot}
        copyText={async (value) => {
          if (window.jsonbranch) {
            await window.jsonbranch.writeClipboard(value)
            return
          }
          await navigator.clipboard.writeText(value)
        }}
      />
    </div>
  )
}

export type { MacFileStamp }
