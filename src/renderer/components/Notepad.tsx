import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2, Mic, Settings, Square, Volume2 } from 'lucide-react'

const starterContent = `# 今天的语音笔记

把光标放在这里，按住右 Option 直接听写。

- 也可以点右上角的「语音」按钮开始/结束录音
- 内容会自动保存为 Markdown 文件
`

function insertAtSelection(value: string, insertText: string, start: number, end: number) {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const needsLeadingSpace = before.length > 0 && !/[\s([{（【「『《]$/.test(before) && !/^[，。！？、；：,.!?;:)\]）】」』》]/.test(insertText)
  const text = `${needsLeadingSpace ? ' ' : ''}${insertText}`
  const nextCursor = before.length + text.length
  return { value: before + text + after, cursor: nextCursor }
}

function wordCount(content: string) {
  return content.replace(/\s+/g, '').length
}

function formatTime(value?: number) {
  if (!value) return ''
  return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

export function Notepad() {
  const [content, setContent] = useState(starterContent)
  const [notePath, setNotePath] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number>()
  const [recording, setRecording] = useState(false)
  const [dictationStatus, setDictationStatus] = useState('按住右 Option，或点击语音按钮听写')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const selectionRef = useRef({ start: 0, end: 0 })
  const saveTimerRef = useRef<number | null>(null)
  const contentRef = useRef(content)
  const loadedRef = useRef(false)

  const stats = useMemo(() => {
    const chars = wordCount(content)
    const lines = content.split(/\r?\n/).length
    return `${chars} 字 · ${lines} 行`
  }, [content])

  const rememberSelection = () => {
    const el = textareaRef.current
    if (!el) return
    selectionRef.current = { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
  }

  const focusEditor = () => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }

  useEffect(() => {
    contentRef.current = content
  }, [content])

  useEffect(() => {
    let disposed = false
    window.voiceIme.loadNote().then((note) => {
      if (disposed) return
      setContent(note.content || starterContent)
      setNotePath(note.path)
      setSavedAt(note.updatedAt || Date.now())
      setLoaded(true)
      loadedRef.current = true
      focusEditor()
    }).catch(() => {
      if (disposed) return
      setLoaded(true)
      loadedRef.current = true
      focusEditor()
    })

    const offFinal = window.voiceIme.onNoteDictationFinal(({ text }) => {
      const clean = text.trim()
      if (!clean) return
      const { start, end } = selectionRef.current
      const next = insertAtSelection(contentRef.current, clean, start, end)
      setContent(next.value)
      setDictationStatus('已插入语音内容')
      setRecording(false)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.selectionStart = next.cursor
        el.selectionEnd = next.cursor
        selectionRef.current = { start: next.cursor, end: next.cursor }
      })
    })

    const offStatus = window.voiceIme.onNoteDictationStatus(({ message, tone }) => {
      setDictationStatus(message)
      if (tone === 'error' || message.includes('已取消') || message.includes('录音太短') || message.includes('没有识别')) {
        setRecording(false)
      }
    })

    return () => {
      disposed = true
      offFinal()
      offStatus()
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!loadedRef.current) return
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    setSaving(true)
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        const result = await window.voiceIme.saveNote(content)
        setNotePath(result.path)
        setSavedAt(result.savedAt)
      } finally {
        setSaving(false)
      }
    }, 450)
  }, [content])

  const startDictation = async () => {
    rememberSelection()
    setRecording(true)
    setDictationStatus('正在准备麦克风…')
    const result = await window.voiceIme.startNoteDictation()
    if (!result.ok) {
      setRecording(false)
      setDictationStatus(result.message)
    }
  }

  const stopDictation = async () => {
    setDictationStatus('正在识别…')
    await window.voiceIme.stopNoteDictation()
  }

  const toggleDictation = async () => {
    if (recording) await stopDictation()
    else await startDictation()
  }

  const openSettings = () => {
    window.location.hash = '#/settings'
  }

  const openNoteFile = () => {
    void window.voiceIme.revealNoteFile()
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#fbfaf7] text-stone-950">
      <div className="mx-auto flex h-full max-w-[980px] flex-col px-8 pb-4 pt-10">
        <header className="flex h-12 shrink-0 items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold tracking-[0.24em] text-stone-400">voiceNote</span>
              {saving ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-500">
                  <Loader2 className="h-3 w-3 animate-spin" /> 保存中
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  <Check className="h-3 w-3" /> 已保存{savedAt ? ` ${formatTime(savedAt)}` : ''}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={openNoteFile}
              className="mt-1 max-w-[640px] truncate text-left text-xs text-stone-400 hover:text-stone-700"
              title={notePath || '自动保存到本机 Markdown 文件'}
            >
              {notePath || '正在准备本机 Markdown 文件…'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleDictation}
              className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold shadow-sm transition ${
                recording
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-stone-950 text-white hover:bg-stone-800'
              }`}
            >
              {recording ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-4 w-4" />}
              {recording ? '结束' : '语音'}
            </button>
            <button
              type="button"
              onClick={openSettings}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-stone-200 bg-white/70 text-stone-500 hover:bg-white hover:text-stone-900"
              title="设置"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </header>

        <main className="min-h-0 flex-1 py-6">
          <div className="relative h-full rounded-[28px] border border-stone-200/80 bg-white shadow-[0_30px_90px_rgba(41,37,36,0.08)]">
            {!loaded && (
              <div className="absolute inset-0 z-10 flex items-center justify-center rounded-[28px] bg-white/80 text-sm font-semibold text-stone-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在打开笔记…
              </div>
            )}
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              onSelect={rememberSelection}
              onKeyUp={rememberSelection}
              onClick={rememberSelection}
              onFocus={rememberSelection}
              spellCheck={false}
              placeholder="从这里开始记录。支持 Markdown：# 标题、- 列表、``` 代码块。"
              className="notepad-editor h-full w-full resize-none rounded-[28px] bg-transparent px-[7.5vw] py-14 text-[19px] leading-[1.9] text-stone-900 outline-none placeholder:text-stone-300"
            />
          </div>
        </main>

        <footer className="flex h-8 shrink-0 items-center justify-between gap-4 text-xs text-stone-400">
          <div className="inline-flex min-w-0 items-center gap-2 truncate">
            <Volume2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{dictationStatus}</span>
          </div>
          <div className="shrink-0">{stats}</div>
        </footer>
      </div>
    </div>
  )
}
