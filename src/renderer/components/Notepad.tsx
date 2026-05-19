import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  History,
  Loader2,
  Mic,
  Pencil,
  Plus,
  Search,
  Settings,
  Square,
  Trash2,
  Volume2
} from 'lucide-react'

const starterContent = ''

const appLogoUrl = new URL('../assets/logo.png', import.meta.url).href

type ViewMode = 'edit' | 'preview'
type SelectedEntry = { path: string; type: NoteTreeItem['type'] } | null
type NameDialogState = {
  mode: 'file' | 'folder' | 'rename'
  title: string
  confirmText: string
  defaultValue: string
  placeholder: string
  parentDir?: string
  target?: NonNullable<SelectedEntry>
} | null
type ContextMenuState = {
  x: number
  y: number
  entry?: NonNullable<SelectedEntry>
  parentDir?: string
} | null
type EditorPosition = { start: number; end: number; top: number; left: number }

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

function basename(filePath: string) {
  return filePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || filePath
}

function dirname(filePath: string) {
  const normalized = filePath.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index > 0 ? normalized.slice(0, index) : normalized
}

function shortPath(filePath: string, max = 72) {
  if (!filePath || filePath.length <= max) return filePath
  return `…${filePath.slice(-max)}`
}

function editorPositionStorageKey(filePath: string) {
  return `voiceNote.editorPosition:${filePath}`
}

function readEditorPosition(filePath: string, contentLength: number): EditorPosition {
  if (!filePath) return { start: 0, end: 0, top: 0, left: 0 }
  try {
    const raw = window.localStorage.getItem(editorPositionStorageKey(filePath))
    if (!raw) return { start: 0, end: 0, top: 0, left: 0 }
    const parsed = JSON.parse(raw) as Partial<EditorPosition>
    const start = Math.max(0, Math.min(Number(parsed.start) || 0, contentLength))
    const end = Math.max(0, Math.min(Number(parsed.end) || start, contentLength))
    return {
      start,
      end,
      top: Math.max(0, Number(parsed.top) || 0),
      left: Math.max(0, Number(parsed.left) || 0)
    }
  } catch {
    return { start: 0, end: 0, top: 0, left: 0 }
  }
}

function writeEditorPosition(filePath: string, position: EditorPosition) {
  if (!filePath) return
  try {
    window.localStorage.setItem(editorPositionStorageKey(filePath), JSON.stringify(position))
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function filterTree(items: NoteTreeItem[], query: string): NoteTreeItem[] {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return items
  return items.flatMap((item) => {
    const children = item.children ? filterTree(item.children, keyword) : []
    if (item.name.toLowerCase().includes(keyword) || children.length > 0) {
      return [{ ...item, children }]
    }
    return []
  })
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    const token = match[0]
    if (token.startsWith('`')) {
      nodes.push(<code key={`${match.index}-code`} className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[0.9em] text-stone-800">{token.slice(1, -1)}</code>)
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={`${match.index}-strong`} className="font-black text-stone-950">{token.slice(2, -2)}</strong>)
    } else {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      nodes.push(
        <a key={`${match.index}-link`} href={linkMatch?.[2] || '#'} className="font-bold text-blue-600 underline underline-offset-4">
          {linkMatch?.[1] || token}
        </a>
      )
    }
    lastIndex = match.index + token.length
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

function MarkdownPreview({ content }: { content: string }) {
  const nodes = useMemo(() => {
    const lines = content.split(/\r?\n/)
    const output: ReactNode[] = []
    let codeLines: string[] = []
    let inCode = false
    let listItems: ReactNode[] = []
    let orderedItems: ReactNode[] = []

    const flushList = () => {
      if (listItems.length) {
        output.push(<ul key={`ul-${output.length}`} className="my-4 list-disc space-y-1 pl-7 text-stone-800">{listItems}</ul>)
        listItems = []
      }
      if (orderedItems.length) {
        output.push(<ol key={`ol-${output.length}`} className="my-4 list-decimal space-y-1 pl-7 text-stone-800">{orderedItems}</ol>)
        orderedItems = []
      }
    }

    lines.forEach((line, index) => {
      if (line.trim().startsWith('```')) {
        if (inCode) {
          output.push(
            <pre key={`code-${index}`} className="my-5 overflow-auto rounded-2xl bg-stone-950 px-5 py-4 text-sm leading-6 text-stone-100">
              <code>{codeLines.join('\n')}</code>
            </pre>
          )
          codeLines = []
          inCode = false
        } else {
          flushList()
          inCode = true
        }
        return
      }
      if (inCode) {
        codeLines.push(line)
        return
      }

      const trimmed = line.trim()
      if (!trimmed) {
        flushList()
        output.push(<div key={`blank-${index}`} className="h-3" />)
        return
      }

      const heading = trimmed.match(/^(#{1,4})\s+(.+)$/)
      if (heading) {
        flushList()
        const level = heading[1].length
        const className = level === 1
          ? 'mt-2 mb-5 text-3xl font-black tracking-tight text-stone-950'
          : level === 2
            ? 'mt-8 mb-4 text-2xl font-black tracking-tight text-stone-950'
            : 'mt-6 mb-3 text-xl font-black text-stone-900'
        output.push(<div key={`h-${index}`} className={className}>{renderInline(heading[2])}</div>)
        return
      }

      const unordered = trimmed.match(/^[-*+]\s+(.+)$/)
      if (unordered) {
        orderedItems = []
        listItems.push(<li key={`li-${index}`}>{renderInline(unordered[1])}</li>)
        return
      }

      const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/)
      if (ordered) {
        listItems = []
        orderedItems.push(<li key={`oli-${index}`}>{renderInline(ordered[1])}</li>)
        return
      }

      flushList()
      if (trimmed.startsWith('>')) {
        output.push(<blockquote key={`q-${index}`} className="my-4 border-l-4 border-stone-300 pl-4 font-semibold text-stone-600">{renderInline(trimmed.replace(/^>\s?/, ''))}</blockquote>)
        return
      }
      output.push(<p key={`p-${index}`} className="my-3 text-[18px] leading-9 text-stone-800">{renderInline(line)}</p>)
    })

    flushList()
    if (inCode) {
      output.push(
        <pre key="code-tail" className="my-5 overflow-auto rounded-2xl bg-stone-950 px-5 py-4 text-sm leading-6 text-stone-100">
          <code>{codeLines.join('\n')}</code>
        </pre>
      )
    }
    return output
  }, [content])

  return <div className="notepad-preview h-full overflow-auto px-[7.5vw] py-14">{nodes}</div>
}

function FileTree({
  items,
  currentPath,
  selectedEntry,
  openDirs,
  onOpenFile,
  onToggleDir,
  onSelectEntry,
  onEntryContextMenu
}: {
  items: NoteTreeItem[]
  currentPath: string
  selectedEntry: SelectedEntry
  openDirs: Set<string>
  onOpenFile: (path: string) => void
  onToggleDir: (path: string) => void
  onSelectEntry: (entry: SelectedEntry) => void
  onEntryContextMenu: (entry: NonNullable<SelectedEntry>, event: MouseEvent) => void
}) {
  return (
    <div className="space-y-0.5">
      {items.map((item) => {
        const isCurrent = item.path === currentPath
        const isSelected = selectedEntry?.path === item.path
        if (item.type === 'directory') {
          const open = openDirs.has(item.path)
          return (
            <div key={item.path}>
              <button
                type="button"
                onClick={() => {
                  onSelectEntry({ path: item.path, type: item.type })
                  onToggleDir(item.path)
                }}
                onContextMenu={(event) => onEntryContextMenu({ path: item.path, type: item.type }, event)}
                className={`flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-sm font-bold transition ${
                  isSelected ? 'bg-stone-200 text-stone-950' : 'text-stone-600 hover:bg-stone-100 hover:text-stone-950'
                }`}
                title={item.path}
              >
                {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
                {open ? <FolderOpen className="h-4 w-4 shrink-0" /> : <Folder className="h-4 w-4 shrink-0" />}
                <span className="truncate">{item.name}</span>
              </button>
              {open && item.children && item.children.length > 0 && (
                <div className="ml-4 border-l border-stone-200 pl-2">
                  <FileTree
                    items={item.children}
                    currentPath={currentPath}
                    selectedEntry={selectedEntry}
                    openDirs={openDirs}
                    onOpenFile={onOpenFile}
                    onToggleDir={onToggleDir}
                    onSelectEntry={onSelectEntry}
                    onEntryContextMenu={onEntryContextMenu}
                  />
                </div>
              )}
            </div>
          )
        }
        return (
          <button
            key={item.path}
            type="button"
            onClick={() => {
              onSelectEntry({ path: item.path, type: item.type })
              onOpenFile(item.path)
            }}
            onContextMenu={(event) => onEntryContextMenu({ path: item.path, type: item.type }, event)}
            className={`flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-sm font-semibold transition ${
              isCurrent ? 'bg-stone-950 text-white' : isSelected ? 'bg-stone-200 text-stone-950' : 'text-stone-600 hover:bg-stone-100 hover:text-stone-950'
            }`}
            title={item.path}
          >
            <FileText className="h-4 w-4 shrink-0" />
            <span className="truncate">{item.name}</span>
          </button>
        )
      })}
    </div>
  )
}

function EntryContextMenu({
  state,
  onClose,
  onOpen,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
  onReveal
}: {
  state: ContextMenuState
  onClose: () => void
  onOpen: (entry: NonNullable<SelectedEntry>) => void
  onNewFile: (parentDir: string) => void
  onNewFolder: (parentDir: string) => void
  onRename: (entry: NonNullable<SelectedEntry>) => void
  onDelete: (entry: NonNullable<SelectedEntry>) => void
  onReveal: (entry: NonNullable<SelectedEntry>) => void
}) {
  if (!state) return null
  const entry = state.entry
  const parentDir = state.parentDir || (entry?.type === 'directory' ? entry.path : entry ? dirname(entry.path) : '')
  const menuWidth = 218
  const left = Math.min(state.x, Math.max(12, window.innerWidth - menuWidth - 12))
  const top = Math.min(state.y, Math.max(12, window.innerHeight - 300))
  const itemClass = 'flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold text-stone-700 hover:bg-stone-100'
  const dangerClass = 'flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold text-red-600 hover:bg-red-50'
  return (
    <div className="fixed inset-0 z-40" onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose() }}>
      <div
        className="fixed rounded-2xl border border-stone-200 bg-white/95 p-1.5 shadow-[0_18px_60px_rgba(41,37,36,0.22)] backdrop-blur"
        style={{ left, top, width: menuWidth }}
        onClick={(event) => event.stopPropagation()}
      >
        {entry && (
          <div className="border-b border-stone-100 px-3 py-2">
            <div className="truncate text-xs font-black text-stone-900">{basename(entry.path)}</div>
            <div className="mt-0.5 text-[10px] font-bold text-stone-400">{entry.type === 'directory' ? '文件夹' : 'Markdown 文档'}</div>
          </div>
        )}
        <div className="py-1">
          {entry && (
            <button type="button" className={itemClass} onClick={() => { onOpen(entry); onClose() }}>
              {entry.type === 'directory' ? <FolderOpen className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
              {entry.type === 'directory' ? '展开 / 收起' : '打开文档'}
            </button>
          )}
          {parentDir && (
            <>
              <button type="button" className={itemClass} onClick={() => { onNewFile(parentDir); onClose() }}>
                <FilePlus2 className="h-4 w-4" /> 新建文件
              </button>
              <button type="button" className={itemClass} onClick={() => { onNewFolder(parentDir); onClose() }}>
                <Plus className="h-4 w-4" /> 新建文件夹
              </button>
            </>
          )}
        </div>
        {entry && (
          <>
            <div className="border-t border-stone-100 py-1">
              <button type="button" className={itemClass} onClick={() => { onRename(entry); onClose() }}>
                <Pencil className="h-4 w-4" /> 重命名
              </button>
              <button type="button" className={dangerClass} onClick={() => { onDelete(entry); onClose() }}>
                <Trash2 className="h-4 w-4" /> 移到废纸篓
              </button>
            </div>
            <div className="border-t border-stone-100 pt-1">
              <button type="button" className={itemClass} onClick={() => { onReveal(entry); onClose() }}>
                <FolderOpen className="h-4 w-4" /> 在 Finder 中显示
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function highlightSnippet(text: string, query: string) {
  if (!query.trim()) return text
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))
  return parts.map((part, index) => (
    part.toLowerCase() === query.trim().toLowerCase()
      ? <mark key={index} className="rounded bg-amber-100 px-0.5 text-stone-950">{part}</mark>
      : part
  ))
}

function SearchResults({
  query,
  rootPath,
  results,
  onOpen
}: {
  query: string
  rootPath: string
  results: NoteSearchResult[]
  onOpen: (path: string) => void
}) {
  if (!query.trim()) return null
  return (
    <div className="space-y-1">
      <div className="px-2 pb-2 text-[11px] font-bold text-stone-400">
        在「{basename(rootPath)}」中找到 {results.reduce((sum, item) => sum + item.count, 0)} 处匹配
      </div>
      {results.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-200 px-4 py-8 text-center text-sm font-semibold text-stone-400">
          没有搜索结果
        </div>
      ) : results.map((result) => (
        <button
          key={result.path}
          type="button"
          onClick={() => onOpen(result.path)}
          className="group block w-full border-b border-stone-100 px-2 py-3 text-left transition hover:bg-stone-50"
          title={result.path}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex min-w-0 items-center text-sm">
                <ChevronDown className="mr-1 h-3.5 w-3.5 shrink-0 text-stone-400" />
                <span className="truncate text-[15px] font-black text-stone-900">{result.name.replace(/\.md$/i, '')}</span>
                <span className="text-[15px] font-bold text-stone-300">.md</span>
              </div>
              <div className="mt-1 truncate pl-5 text-xs font-semibold text-stone-400">
                {result.directory === '/' ? basename(rootPath) : result.directory} /
              </div>
            </div>
            <span className="shrink-0 rounded-md bg-stone-100 px-2 py-1 text-sm font-bold text-stone-600">{result.count}</span>
          </div>
          <div className="mt-2 space-y-1 pl-5 text-[13px] leading-6 text-stone-500">
            {result.snippets.map((snippet, index) => (
              <div key={index} className="line-clamp-2">{highlightSnippet(snippet, query)}</div>
            ))}
            {result.count > result.snippets.length && (
              <div className="font-semibold text-stone-400">show {result.count - result.snippets.length} more matches</div>
            )}
          </div>
        </button>
      ))}
    </div>
  )
}

function WorkspaceLogo() {
  return (
    <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-stone-200 bg-white shadow-[0_10px_28px_rgba(12,10,9,0.10)]">
      <div className="absolute inset-1 rounded-[14px] border border-stone-950/10" />
      <img src={appLogoUrl} alt="voiceNote logo" className="relative h-8 w-8 object-contain" draggable={false} />
    </div>
  )
}

function NameDialog({
  state,
  value,
  onChange,
  onCancel,
  onSubmit
}: {
  state: NameDialogState
  value: string
  onChange: (value: string) => void
  onCancel: () => void
  onSubmit: () => void
}) {
  if (!state) return null
  return (
    <div className="mt-3 rounded-3xl border border-stone-200 bg-white p-4 shadow-[0_20px_70px_rgba(41,37,36,0.16)]">
      <div className="text-sm font-black text-stone-950">{state.title}</div>
      <input
        autoFocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onSubmit()
          if (event.key === 'Escape') onCancel()
        }}
        placeholder={state.placeholder}
        className="mt-3 w-full rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm font-bold text-stone-900 outline-none focus:border-stone-400"
      />
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-black text-stone-600 hover:bg-stone-50">
          取消
        </button>
        <button type="button" onClick={onSubmit} className="rounded-xl bg-stone-950 px-3 py-2 text-xs font-black text-white hover:bg-stone-800">
          {state.confirmText}
        </button>
      </div>
    </div>
  )
}

export function Notepad() {
  const [content, setContent] = useState(starterContent)
  const [notePath, setNotePath] = useState('')
  const [workspacePath, setWorkspacePath] = useState('')
  const [tree, setTree] = useState<NoteTreeItem[]>([])
  const [query, setQuery] = useState('')
  const [selectedEntry, setSelectedEntry] = useState<SelectedEntry>(null)
  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set())
  const [viewMode, setViewMode] = useState<ViewMode>(() => window.localStorage.getItem('voiceNote.viewMode') === 'preview' ? 'preview' : 'edit')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [nameDialog, setNameDialog] = useState<NameDialogState>(null)
  const [nameInput, setNameInput] = useState('')
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null)
  const [searchRootPath, setSearchRootPath] = useState('')
  const [searchResults, setSearchResults] = useState<NoteSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number>()
  const [recording, setRecording] = useState(false)
  const [dictationBusy, setDictationBusy] = useState(false)
  const [dictationStatus, setDictationStatus] = useState('按住右 Option，或点击语音按钮听写')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const selectionRef = useRef({ start: 0, end: 0 })
  const editorScrollRef = useRef({ top: 0, left: 0 })
  const saveTimerRef = useRef<number | null>(null)
  const contentRef = useRef(content)
  const notePathRef = useRef(notePath)
  const loadedRef = useRef(false)
  const suppressNextSaveRef = useRef(false)
  const restoringEditorRef = useRef(false)

  const stats = useMemo(() => {
    const chars = wordCount(content)
    const lines = content.split(/\r?\n/).length
    return `${chars} 字 · ${lines} 行`
  }, [content])

  const filteredTree = useMemo(() => filterTree(tree, query), [tree, query])

  const selectedParentDir = useMemo(() => {
    if (selectedEntry?.type === 'directory') return selectedEntry.path
    if (selectedEntry?.type === 'file') return dirname(selectedEntry.path)
    if (notePath) return dirname(notePath)
    return workspacePath
  }, [notePath, selectedEntry, workspacePath])

  const currentSearchRoot = selectedParentDir || workspacePath

  const persistEditorPosition = (filePath = notePathRef.current) => {
    writeEditorPosition(filePath, {
      start: selectionRef.current.start,
      end: selectionRef.current.end,
      top: editorScrollRef.current.top,
      left: editorScrollRef.current.left
    })
  }

  const rememberSelectionFromElement = (el: HTMLTextAreaElement) => {
    if (restoringEditorRef.current) return
    selectionRef.current = { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
    editorScrollRef.current = { top: el.scrollTop, left: el.scrollLeft }
    persistEditorPosition()
  }

  const rememberSelection = () => {
    const el = textareaRef.current
    if (el) rememberSelectionFromElement(el)
    else persistEditorPosition()
  }

  const focusEditor = () => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }

  const restoreEditorPosition = () => {
    const position = {
      start: selectionRef.current.start,
      end: selectionRef.current.end,
      top: editorScrollRef.current.top,
      left: editorScrollRef.current.left
    }
    restoringEditorRef.current = true

    const apply = () => {
      const el = textareaRef.current
      if (!el) return
      const max = el.value.length
      const start = Math.min(position.start, max)
      const end = Math.min(position.end, max)
      el.focus({ preventScroll: true })
      el.setSelectionRange(start, end)
      el.scrollTop = position.top
      el.scrollLeft = position.left
    }

    requestAnimationFrame(() => {
      apply()
      requestAnimationFrame(apply)
      window.setTimeout(apply, 30)
      window.setTimeout(() => {
        apply()
        restoringEditorRef.current = false
      }, 90)
    })
  }

  const handleEditorChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setContent(event.target.value)
    rememberSelectionFromElement(event.target)
  }

  const applyLoadedNote = (note: NoteFilePayload) => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    suppressNextSaveRef.current = true
    contentRef.current = note.content ?? starterContent
    notePathRef.current = note.path
    loadedRef.current = true
    setContent(note.content ?? starterContent)
    setNotePath(note.path)
    setWorkspacePath(note.workspacePath)
    setTree(note.tree || [])
    setSavedAt(note.updatedAt || Date.now())
    setSelectedEntry({ path: note.path, type: 'file' })
    setOpenDirs((prev) => new Set(prev).add(dirname(note.path)))
    const position = readEditorPosition(note.path, (note.content ?? starterContent).length)
    selectionRef.current = { start: position.start, end: position.end }
    editorScrollRef.current = { top: position.top, left: position.left }
    setLoaded(true)
    if (viewMode === 'edit') restoreEditorPosition()
  }

  const saveNow = async () => {
    if (!loadedRef.current || !notePathRef.current) return
    setSaving(true)
    try {
      const result = await window.voiceIme.saveNote(contentRef.current, notePathRef.current)
      setNotePath(result.path)
      notePathRef.current = result.path
      setSavedAt(result.savedAt)
      setTree(result.tree || [])
    } finally {
      setSaving(false)
    }
  }

  const openNote = async (filePath: string) => {
    if (filePath === notePathRef.current) return
    rememberSelection()
    await saveNow()
    loadedRef.current = false
    setLoaded(false)
    const note = await window.voiceIme.loadNote(filePath)
    applyLoadedNote(note)
  }

  const chooseWorkspace = async () => {
    rememberSelection()
    await saveNow()
    const note = await window.voiceIme.chooseNoteWorkspace()
    if (note) applyLoadedNote(note)
  }

  const openCreateFileDialog = (parentDir?: string) => {
    setNameInput('未命名.md')
    setNameDialog({
      mode: 'file',
      title: '新建 Markdown 文档',
      confirmText: '创建文档',
      defaultValue: '未命名.md',
      placeholder: '例如：会议纪要.md',
      parentDir
    })
  }

  const openCreateFolderDialog = (parentDir?: string) => {
    setNameInput('新建文件夹')
    setNameDialog({
      mode: 'folder',
      title: '新建文件夹',
      confirmText: '创建文件夹',
      defaultValue: '新建文件夹',
      placeholder: '例如：工作笔记',
      parentDir
    })
  }

  const openRenameDialog = (entry = selectedEntry) => {
    if (!entry) return
    const currentName = basename(entry.path)
    setNameInput(currentName)
    setNameDialog({
      mode: 'rename',
      title: entry.type === 'directory' ? '重命名文件夹' : '重命名 Markdown 文档',
      confirmText: '保存名称',
      defaultValue: currentName,
      placeholder: currentName,
      target: entry
    })
  }

  const submitNameDialog = async () => {
    if (!nameDialog) return
    const name = nameInput.trim() || nameDialog.defaultValue
    setNameDialog(null)
    if (nameDialog.mode === 'file') {
      await saveNow()
      const note = await window.voiceIme.createNoteFile(nameDialog.parentDir || selectedParentDir, name)
      applyLoadedNote(note)
      return
    }
    if (nameDialog.mode === 'folder') {
      const result = await window.voiceIme.createNoteFolder(nameDialog.parentDir || selectedParentDir, name)
      setTree(result.tree || [])
      setSelectedEntry({ path: result.path, type: 'directory' })
      setOpenDirs((prev) => new Set(prev).add(result.path).add(dirname(result.path)))
      return
    }
    const target = nameDialog.target || selectedEntry
    if (!target) return
    await saveNow()
    const result = await window.voiceIme.renameNoteEntry(target.path, name)
    setTree(result.tree || [])
    setSelectedEntry({ path: result.path, type: target.type })
    if (result.currentNotePath && result.currentNotePath !== notePathRef.current) {
      setNotePath(result.currentNotePath)
      notePathRef.current = result.currentNotePath
    }
  }

  const deleteEntry = async (entry = selectedEntry) => {
    if (!entry) return
    const label = entry.type === 'directory' ? '文件夹' : '文件'
    if (!window.confirm(`确定移到废纸篓？\n${label}：${basename(entry.path)}`)) return
    const deletingCurrent = entry.path === notePathRef.current || notePathRef.current.startsWith(`${entry.path}/`)
    const result = await window.voiceIme.deleteNoteEntry(entry.path)
    setTree(result.tree || [])
    setSelectedEntry(null)
    if (deletingCurrent) {
      const note = await window.voiceIme.loadNote(result.currentNotePath)
      applyLoadedNote(note)
    }
  }

  const toggleDir = (dirPath: string) => {
    setOpenDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  const openContextMenu = (entry: NonNullable<SelectedEntry>, event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setSelectedEntry(entry)
    setContextMenu({ x: event.clientX, y: event.clientY, entry })
  }

  const openBlankContextMenu = (event: MouseEvent) => {
    event.preventDefault()
    setContextMenu({ x: event.clientX, y: event.clientY, parentDir: selectedParentDir || workspacePath })
  }

  const handleContextOpen = (entry: NonNullable<SelectedEntry>) => {
    if (entry.type === 'directory') toggleDir(entry.path)
    else void openNote(entry.path)
  }

  const togglePreview = () => {
    if (viewMode === 'edit') rememberSelection()
    setViewMode((mode) => {
      const next = mode === 'edit' ? 'preview' : 'edit'
      window.localStorage.setItem('voiceNote.viewMode', next)
      return next
    })
  }

  useEffect(() => {
    contentRef.current = content
  }, [content])

  useEffect(() => {
    notePathRef.current = notePath
  }, [notePath])

  useLayoutEffect(() => {
    if (viewMode === 'edit') restoreEditorPosition()
  }, [viewMode])

  useLayoutEffect(() => {
    if (loaded && viewMode === 'edit') restoreEditorPosition()
  }, [loaded, notePath, viewMode])

  useEffect(() => {
    const keyword = query.trim()
    if (!keyword) {
      setSearchResults([])
      setSearchRootPath(currentSearchRoot)
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(async () => {
      try {
        const result = await window.voiceIme.searchNotes(keyword, currentSearchRoot)
        if (cancelled) return
        setSearchResults(result.results || [])
        setSearchRootPath(result.rootPath)
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, currentSearchRoot])

  useEffect(() => {
    let disposed = false
    window.voiceIme.loadNote().then((note) => {
      if (disposed) return
      applyLoadedNote(note)
    }).catch(() => {
      if (disposed) return
      setLoaded(true)
      loadedRef.current = true
      focusEditor()
    })

    const offFinal = window.voiceIme.onNoteDictationFinal(({ text }) => {
      const clean = text.trim()
      if (!clean) return
      if (viewMode === 'preview') setViewMode('edit')
      const { start, end } = selectionRef.current
      const next = insertAtSelection(contentRef.current, clean, start, end)
      setContent(next.value)
      setDictationStatus(`已插入：${clean.length > 36 ? `…${clean.slice(-36)}` : clean}`)
      setRecording(false)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.selectionStart = next.cursor
        el.selectionEnd = next.cursor
        selectionRef.current = { start: next.cursor, end: next.cursor }
        editorScrollRef.current = { top: el.scrollTop, left: el.scrollLeft }
        persistEditorPosition()
      })
    })

    const offStatus = window.voiceIme.onNoteDictationStatus(({ message, tone }) => {
      setDictationStatus(message)
      if (tone === 'error' || message.includes('已取消') || message.includes('录音太短') || message.includes('没有识别')) {
        setRecording(false)
      }
    })

    return () => {
      rememberSelection()
      disposed = true
      offFinal()
      offStatus()
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (suppressNextSaveRef.current) {
      suppressNextSaveRef.current = false
      return
    }
    if (!loadedRef.current) return
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    setSaving(true)
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        const result = await window.voiceIme.saveNote(content, notePathRef.current)
        setNotePath(result.path)
        notePathRef.current = result.path
        setSavedAt(result.savedAt)
        setTree(result.tree || [])
      } finally {
        setSaving(false)
      }
    }, 450)
  }, [content])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault()
        rememberSelection()
        togglePreview()
      } else if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveNow()
    } else if (mod && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        openCreateFileDialog()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedParentDir, viewMode])

  const startDictation = async () => {
    if (viewMode === 'preview') setViewMode('edit')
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
    if (dictationBusy) return
    setDictationBusy(true)
    try {
      if (recording) await stopDictation()
      else await startDictation()
    } finally {
      setDictationBusy(false)
    }
  }

  const openSettings = () => {
    rememberSelection()
    window.location.hash = '#/settings'
  }

  const openHistory = () => {
    rememberSelection()
    window.location.hash = '#/history'
  }

  const openNoteFile = () => {
    rememberSelection()
    void window.voiceIme.revealNoteFile(notePath || workspacePath)
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#fbfaf7] text-stone-950">
      <div className="flex h-full">
        {sidebarOpen && (
          <aside className="flex h-full w-[286px] shrink-0 flex-col border-r border-stone-200 bg-white/90 xl:w-[310px]">
            <div className="border-b border-stone-200 bg-gradient-to-b from-white via-white to-stone-50/70 px-4 pb-3 pt-14">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <WorkspaceLogo />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <div className="truncate text-xl font-black tracking-tight text-stone-950">voiceNote</div>
                      <span className="rounded-full bg-stone-950 px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-[0.18em] text-white">md</span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px] font-bold text-stone-400">
                      <span className="text-emerald-500">●</span>
                      <span className="truncate">local markdown workspace</span>
                    </div>
                  </div>
                </div>
                <button type="button" onClick={() => setSidebarOpen(false)} className="rounded-full p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-900" title="隐藏侧栏">
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <NameDialog
                state={nameDialog}
                value={nameInput}
                onChange={setNameInput}
                onCancel={() => setNameDialog(null)}
                onSubmit={() => void submitNameDialog()}
              />

              <label className="mt-3 flex items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-500">
                <Search className="h-4 w-4 shrink-0" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-stone-700 outline-none placeholder:text-stone-400"
                  placeholder="搜索当前文件夹内容"
                />
                {searching && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-stone-400" />}
              </label>
            </div>

            <div className="min-h-0 flex-1 overflow-auto px-3 py-3" onContextMenu={openBlankContextMenu}>
              {query.trim() ? (
                <SearchResults
                  query={query}
                  rootPath={searchRootPath || currentSearchRoot}
                  results={searchResults}
                  onOpen={(path) => {
                    setQuery('')
                    void openNote(path)
                  }}
                />
              ) : filteredTree.length > 0 ? (
                <FileTree
                  items={filteredTree}
                  currentPath={notePath}
                  selectedEntry={selectedEntry}
                  openDirs={openDirs}
                  onOpenFile={(path) => void openNote(path)}
                  onToggleDir={toggleDir}
                  onSelectEntry={setSelectedEntry}
                  onEntryContextMenu={openContextMenu}
                />
              ) : (
                <div className="min-h-[280px] rounded-2xl border border-dashed border-stone-200 px-4 py-8 text-center text-sm font-semibold text-stone-400">
                  暂无 Markdown 文件
                  <div className="mt-2 text-xs font-bold text-stone-300">在空白处右键可新建文件或文件夹</div>
                </div>
              )}
            </div>

            <div className="border-t border-stone-200 bg-gradient-to-t from-white to-stone-50/70 px-4 py-3">
              <button
                type="button"
                onClick={chooseWorkspace}
                className="group w-full rounded-2xl border border-stone-200 bg-white px-3 py-2.5 text-left shadow-sm transition hover:border-stone-300 hover:shadow-md"
                title={workspacePath || '选择 Markdown 工作目录'}
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-stone-100 text-stone-600 group-hover:bg-stone-950 group-hover:text-white">
                    <FolderOpen className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase tracking-[0.18em] text-stone-400">当前目录</span>
                      <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-black text-stone-500 group-hover:bg-stone-950 group-hover:text-white">更换</span>
                    </div>
                    <div className="mt-0.5 truncate text-sm font-black text-stone-900">
                      {workspacePath ? basename(workspacePath) : '未选择工作目录'}
                    </div>
                    <div className="truncate font-mono text-[10px] font-semibold text-stone-400">
                      {workspacePath ? shortPath(workspacePath, 34) : 'choose markdown folder'}
                    </div>
                  </div>
                </div>
              </button>
            </div>
          </aside>
        )}

        <EntryContextMenu
          state={contextMenu}
          onClose={() => setContextMenu(null)}
          onOpen={handleContextOpen}
          onNewFile={(parentDir) => openCreateFileDialog(parentDir)}
          onNewFolder={(parentDir) => openCreateFolderDialog(parentDir)}
          onRename={openRenameDialog}
          onDelete={(entry) => void deleteEntry(entry)}
          onReveal={(entry) => void window.voiceIme.revealNoteFile(entry.path)}
        />

        <div className="flex min-w-0 flex-1 flex-col px-4 pb-4 pt-8 md:px-6 lg:px-8">
          <header className="grid h-14 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4">
            <div className="flex min-w-0 items-center gap-3 overflow-hidden">
              {!sidebarOpen && (
                <button type="button" onClick={() => setSidebarOpen(true)} className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-500 hover:bg-stone-50 hover:text-stone-900" title="显示侧栏">
                  <FolderOpen className="h-4 w-4" />
                </button>
              )}
              <div className="min-w-0 flex-1 overflow-hidden">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate text-lg font-black text-stone-950">{basename(notePath) || 'voiceNote'}</span>
                  {saving ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-500">
                      <Loader2 className="h-3 w-3 animate-spin" /> 保存中
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                      <Check className="h-3 w-3" /> 已保存{savedAt ? ` ${formatTime(savedAt)}` : ''}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={openNoteFile}
                  className="mt-1 block w-full truncate text-left text-xs text-stone-400 hover:text-stone-700"
                  title={notePath || '自动保存到本机 Markdown 文件'}
                >
                  {notePath ? shortPath(notePath) : '正在准备本机 Markdown 文件…'}
                </button>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onMouseDown={rememberSelection}
                onClick={togglePreview}
                className="inline-flex h-9 items-center gap-2 rounded-full border border-stone-200 bg-white px-3 text-sm font-bold text-stone-700 shadow-sm hover:bg-stone-50 lg:px-4"
                title="切换编辑/预览（⌘⇧P）"
              >
                {viewMode === 'preview' ? <Edit3 className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                <span className="hidden lg:inline">{viewMode === 'preview' ? '编辑' : '预览'}</span>
              </button>
              <button
                type="button"
                onClick={openHistory}
                className="inline-flex h-9 items-center gap-2 rounded-full border border-stone-200 bg-white px-3 text-sm font-bold text-stone-700 shadow-sm hover:bg-stone-50 lg:px-4"
                title="语音历史 / 训练数据"
              >
                <History className="h-4 w-4" />
                <span className="hidden lg:inline">历史</span>
              </button>
              <button
                type="button"
                onClick={toggleDictation}
                disabled={dictationBusy}
                className={`inline-flex h-9 items-center gap-2 rounded-full px-3 text-sm font-bold shadow-sm transition disabled:cursor-wait disabled:opacity-70 lg:px-4 ${
                  recording
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-stone-950 text-white hover:bg-stone-800'
                }`}
              >
                {dictationBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : recording ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-4 w-4" />}
                <span className="hidden lg:inline">{recording ? '结束' : '语音'}</span>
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

          <main className="min-h-0 flex-1 py-5">
            <div className="relative h-full rounded-[28px] border border-stone-200/80 bg-white shadow-[0_30px_90px_rgba(41,37,36,0.08)]">
              {!loaded && (
                <div className="absolute inset-0 z-10 flex items-center justify-center rounded-[28px] bg-white/80 text-sm font-semibold text-stone-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在打开笔记…
                </div>
              )}
              {viewMode === 'preview' ? (
                <MarkdownPreview content={content} />
              ) : (
                <textarea
                  ref={textareaRef}
                  value={content}
                  onChange={handleEditorChange}
                  onSelect={rememberSelection}
                  onKeyUp={rememberSelection}
                  onClick={rememberSelection}
                  onFocus={rememberSelection}
                  onBlur={rememberSelection}
                  onScroll={rememberSelection}
                  spellCheck={false}
                  placeholder="从这里开始记录。支持 Markdown：# 标题、- 列表、``` 代码块。"
                  className="notepad-editor h-full w-full resize-none rounded-[28px] bg-transparent px-[7.5vw] py-14 text-[19px] leading-[1.9] text-stone-900 outline-none placeholder:text-stone-300"
                />
              )}
            </div>
          </main>

          <footer className="flex h-8 shrink-0 items-center justify-between gap-4 text-xs text-stone-400">
            <div className="inline-flex min-w-0 items-center gap-2 truncate">
              <Volume2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{dictationStatus}</span>
              <span className="hidden shrink-0 rounded-full bg-stone-100 px-2 py-0.5 font-bold text-stone-500 md:inline">⌘⇧P 切换预览</span>
            </div>
            <div className="shrink-0">{stats}</div>
          </footer>
        </div>
      </div>
    </div>
  )
}
