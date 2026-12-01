import { createJsonDocument, type JsonDocument, type JsonHistoryEntry } from '@jsonbranch/json-core'
import { JsonWorkbench, messages, TextSlot } from '@jsonbranch/json-view'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { chooseLocale } from '../../../src/shared/locale'
import { chromeLocalArea, loadEditorFontSize, loadJsonHistory, loadStoredDocument, saveEditorFontSize, saveJsonHistory, saveStoredDocument, type StorageArea } from './storage'

export const AUTO_SAVE_MS = 30_000

function storedFrom(document: JsonDocument, activeHistoryId: string | null) {
  return {
    input: document.input,
    keepEscapes: document.keepEscapes,
    showLineNumbers: document.showLineNumbers,
    activeHistoryId
  }
}

export function ViewerApp({ area, locale }: { area: StorageArea; locale: 'zh' | 'en' }) {
  const [ready, setReady] = useState(false)
  const [canPersist, setCanPersist] = useState(false)
  const [document, setDocument] = useState<JsonDocument>(createJsonDocument())
  const [notice, setNotice] = useState('')
  const [fontSize, setFontSize] = useState(13)
  const [fontReady, setFontReady] = useState(false)
  const [fontNotice, setFontNotice] = useState('')
  const [history, setHistory] = useState<JsonHistoryEntry[]>([])
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null)
  const [explicitSave, setExplicitSave] = useState(0)
  const current = useRef({ document: storedFrom(document, activeHistoryId), history })
  current.current = { document: storedFrom(document, activeHistoryId), history }
  const saved = useRef('')
  const saveQueue = useRef(Promise.resolve())
  const persist = useRef(() => {})
  const mounted = useRef(true)
  const fontHydrated = useRef(false)
  const copyTarget = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([loadStoredDocument(area), loadJsonHistory(area)])
      .then(([stored, snapshots]) => {
        if (cancelled) {
          return
        }
        setDocument({
          ...createJsonDocument(stored.input),
          keepEscapes: stored.keepEscapes,
          showLineNumbers: stored.showLineNumbers
        })
        setHistory(snapshots)
        const activeId = snapshots.some((entry) => entry.id === stored.activeHistoryId) ? stored.activeHistoryId ?? null : null
        setActiveHistoryId(activeId)
        saved.current = JSON.stringify({
          document: storedFrom({
            ...createJsonDocument(stored.input),
            keepEscapes: stored.keepEscapes,
            showLineNumbers: stored.showLineNumbers
          }, activeId),
          history: snapshots
        })
        setCanPersist(true)
        setReady(true)
      })
      .catch(() => {
        if (cancelled) {
          return
        }
        setNotice('无法读取本机记录')
        setCanPersist(false)
        setReady(true)
      })
    return () => {
      cancelled = true
    }
  }, [area])

  useEffect(() => {
    let cancelled = false
    void loadEditorFontSize(area).then((size) => {
      if (cancelled) {
        return
      }
      setFontSize(size)
      setFontReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [area])

  useEffect(() => {
    if (!fontReady) {
      return
    }
    if (!fontHydrated.current) {
      fontHydrated.current = true
      return
    }
    let cancelled = false
    void saveEditorFontSize(area, fontSize)
      .then(() => {
        if (!cancelled) {
          setFontNotice('')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFontNotice(messages(locale).fontSaveFailed)
        }
      })
    return () => {
      cancelled = true
    }
  }, [area, fontSize, fontReady, locale])

  persist.current = () => {
    if (!ready || !canPersist) return
    const snapshot = current.current
    const signature = JSON.stringify(snapshot)
    // Serialize writes so a slow older save cannot replace a newer one.
    saveQueue.current = saveQueue.current.then(async () => {
      if (signature === saved.current) return
      try {
        await saveJsonHistory(area, snapshot.history)
        await saveStoredDocument(area, snapshot.document)
        saved.current = signature
        if (mounted.current) setNotice('')
      } catch {
        if (mounted.current) setNotice('无法保存在本机')
      }
    })
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!ready || !canPersist) return
    const timer = window.setInterval(() => persist.current(), AUTO_SAVE_MS)
    return () => window.clearInterval(timer)
  }, [area, ready, canPersist])

  useEffect(() => {
    if (explicitSave > 0) persist.current()
  }, [explicitSave])

  if (!ready || !fontReady) {
    return <p>正在读取本机记录</p>
  }

  return (
    <>
      {notice ? <p role="alert">{notice}</p> : null}
      {fontNotice ? <p role="alert">{fontNotice}</p> : null}
      <JsonWorkbench
        document={document}
        locale={locale}
        editorFontSize={fontSize}
        onEditorFontSize={setFontSize}
        history={history}
        historyReady={ready}
        activeHistoryId={activeHistoryId}
        onActiveHistoryChange={setActiveHistoryId}
        onHistoryChange={(entries, reason) => {
          setHistory(entries)
          if (reason === 'explicit') setExplicitSave((revision) => revision + 1)
        }}
        onDocument={setDocument}
        TextSlot={TextSlot}
        copyText={async (text) => {
          try {
            await navigator.clipboard.writeText(text)
          } catch (error) {
            const area = copyTarget.current
            if (area) {
              area.value = text
              area.removeAttribute('aria-hidden')
              area.focus()
              area.select()
              area.setAttribute('aria-hidden', 'true')
            }
            throw error instanceof Error ? error : new Error('copy failed')
          }
        }}
      />
      <textarea ref={copyTarget} className="json-copy-sink" aria-hidden="true" tabIndex={-1} readOnly />
    </>
  )
}

function Viewer() {
  const [area] = useState(() => chromeLocalArea())
  const [locale] = useState(() => chooseLocale(navigator.language || 'zh'))
  return <ViewerApp area={area} locale={locale} />
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(<Viewer />)
}
