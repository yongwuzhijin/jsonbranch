import { snapshotJsonHistory, type JsonHistoryEntry } from '@jsonbranch/json-core'
import { messages } from '@jsonbranch/json-view'
import { normalizeEditorFontSize } from '@jsonbranch/json-view/editor-font-size'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { MacFileStamp, MacOpenResult, MacSaveResult, RecentDocument } from '../shared/macos-api'
import { MacShell } from './MacShell'

type Opened = { path: string; content: string; stamp: MacFileStamp; key: number }

export function MacApp(): JSX.Element {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [notice, setNotice] = useState('')
  const [editorFontSize, setEditorFontSize] = useState(13)
  const [fontNotice, setFontNotice] = useState('')
  const [history, setHistory] = useState<JsonHistoryEntry[]>([])
  const [historyReady, setHistoryReady] = useState(false)
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null)
  const [draftKey, setDraftKey] = useState(0)
  const [isNew, setIsNew] = useState(false)
  const [detached, setDetached] = useState('')
  const documentKey = useRef(0)
  const locale = navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh'
  const api = window.jsonbranch

  const [recent, setRecent] = useState<RecentDocument[]>([])
  const [restoring, setRestoring] = useState(Boolean(api?.restoreDocument))

  async function refreshRecent(): Promise<void> {
    if (api?.listRecentDocuments) setRecent(await api.listRecentDocuments())
  }

  function acceptOpen(result: MacOpenResult): void {
    if (result.status === 'ok') {
      setOpened({ path: result.path, content: result.content, stamp: result.stamp, key: ++documentKey.current })
      setActiveHistoryId(null)
      setIsNew(false)
      setNotice('')
    } else if (result.status === 'error') {
      const reasons = {
        'bad-extension': ['请选择 .json 文件。', 'Choose a .json file.'],
        'too-large': ['JSON 文件超过 20 MiB。', 'The JSON file exceeds 20 MiB.'],
        'not-utf8': ['JSON 文件不是 UTF-8 编码。', 'The JSON file is not UTF-8.'],
        'not-file': ['文件不存在或无法读取。', 'The file is missing or unreadable.']
      }
      setNotice(reasons[result.reason][locale === 'zh' ? 0 : 1])
    }
  }

  useEffect(() => {
    if (!api?.restoreDocument) return
    let alive = true
    void api.restoreDocument().then((result) => {
      if (alive) acceptOpen(result)
    }).catch(() => {
      if (alive) setNotice(locale === 'zh' ? '未能恢复上次打开的文件。' : 'Unable to restore the last file.')
    }).finally(() => {
      if (!alive) return
      setRestoring(false)
      void refreshRecent().catch(() => setNotice(locale === 'zh' ? '无法读取最近文件。' : 'Cannot read recent files.'))
    })
    return () => { alive = false }
  }, [api])

  useEffect(() => {
    if (!api?.readJsonHistory) {
      setHistoryReady(true)
      return
    }
    let cancelled = false
    void api.readJsonHistory()
      .then((entries) => {
        if (!cancelled) setHistory(entries)
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setHistoryReady(true)
      })
    return () => {
      cancelled = true
    }
  }, [api])

  useEffect(() => {
    if (!api) {
      return
    }
    let cancelled = false
    void api.readEditorFontSize()
      .then((size) => {
        if (!cancelled) {
          setEditorFontSize(normalizeEditorFontSize(size))
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEditorFontSize(13)
        }
      })
    return () => {
      cancelled = true
    }
  }, [api])

  async function changeFont(size: number): Promise<void> {
    const next = normalizeEditorFontSize(size)
    setEditorFontSize(next)
    try {
      const result = await api.writeEditorFontSize(next)
      setFontNotice(result.ok ? '' : messages(locale).fontSaveFailed)
    } catch {
      setFontNotice(messages(locale).fontSaveFailed)
    }
  }

  async function open(action: () => Promise<MacOpenResult> = () => api.openDocument()): Promise<void> {
    try {
      acceptOpen(await action())
      await refreshRecent()
    } catch (error) {
      setNotice(String(error))
    }
  }

  async function loadVersion(path: string, at: number): Promise<void> {
    try {
      const content = await api.readRecentVersion(path, at)
      if (content === null) {
        setNotice(locale === 'zh' ? '此版本已不在本地。' : 'This version is no longer available locally.')
        await refreshRecent()
        return
      }
      setOpened(null)
      setActiveHistoryId(null)
      setIsNew(true)
      setDraftKey(++documentKey.current)
      setDetached(content)
      setNotice('')
    } catch (error) {
      setNotice(String(error))
    }
  }

  async function save(content: string, options?: { overwrite?: boolean }): Promise<MacSaveResult> {
    if (!opened) {
      return saveAs(content)
    }
    const result = await api.saveDocument({
      path: opened.path,
      content,
      previous: opened.content,
      stamp: opened.stamp,
      overwrite: options?.overwrite ?? false
    })
    if (result.status === 'ok') {
      void refreshRecent().catch(() => undefined)
      setOpened((current) => (current ? { ...current, content, stamp: result.stamp } : current))
    }
    return result
  }

  async function saveAs(content: string): Promise<MacSaveResult> {
    const created = await api.saveDocumentAs({ content })
    if (created.status === 'ok') {
      // Saving a new document must not remount MacShell while its close/save
      // continuation is still running.
      setOpened({ path: created.path, content, stamp: created.stamp, key: opened?.key ?? draftKey })
      setIsNew(false)
      setDetached('')
      void refreshRecent().catch(() => undefined)
      return created
    }
    if (created.status === 'canceled') {
      return created
    }
    return created
  }

  function newDocument(): void {
    const revision = snapshotJsonHistory(history, '', Date.now(), crypto.randomUUID())
    setHistory(revision.entries)
    setActiveHistoryId(revision.activeId)
    void api?.writeJsonHistory?.(revision.entries)
    setOpened(null)
    setDetached('')
    setDraftKey(++documentKey.current)
    setIsNew(true)
  }

  return (
    <div className="mac-app">
      {!api && <p role="alert">{locale === 'zh' ? '文件服务未启动，请重新打开枝序。' : 'File services could not start. Reopen JSONBranch.'}</p>}
      {notice ? <p role="alert">{notice}</p> : null}
      {fontNotice ? <p role="alert">{fontNotice}</p> : null}
      {restoring ? <p role="status">{locale === 'zh' ? '正在恢复文件…' : 'Restoring file…'}</p> : <MacShell
        key={opened?.key ?? draftKey}
        path={opened?.path ?? null}
        initial={opened?.content ?? detached}
        locale={locale}
        editorFontSize={editorFontSize}
        onEditorFontSize={(size) => void changeFont(size)}
        history={history}
        historyReady={historyReady}
        activeHistoryId={activeHistoryId}
        onActiveHistoryChange={setActiveHistoryId}
        isNew={isNew}
        onNewDocument={newDocument}
        onHistoryChange={(entries) => {
          setHistory(entries)
          void api?.writeJsonHistory?.(entries)
        }}
        save={save}
        onOpen={api ? () => void open() : undefined}
        onOpenSelected={api ? (file) => void open(() => api.openSelectedFile(file)) : undefined}
        recent={api ? recent : undefined}
        onOpenRecent={(path) => void open(() => api.openRecentDocument(path))}
        onOpenFromSystem={() => void open(() => api.openPendingDocument())}
        onLoadVersion={(path, at) => void loadVersion(path, at)}
        onSaveAs={saveAs}
        onClosed={() => {
          setOpened(null)
          setDetached('')
          setActiveHistoryId(null)
          setIsNew(false)
          setDraftKey(++documentKey.current)
        }}
        onOsCloseReady={() => window.jsonbranch.notifyOsCloseReady()}
      />}
    </div>
  )
}
