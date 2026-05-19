import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, Clock3, Download, FileText, FolderOpen, Loader2, Mic, Pause, Play, RefreshCw, RotateCcw, Save, Trash2, Volume2, X, Zap } from 'lucide-react'

type UsageStats = {
  count: number
  totalDurationMs: number
  totalChars: number
  charsPerMinute: number
}

type EditDraft = {
  text: string
  language: VoiceTrainingLanguage
  emotion: VoiceTrainingEmotion
}

const languageOptions: Array<{ value: VoiceTrainingLanguage; label: string; tag: string }> = [
  { value: 'zh', label: '中文', tag: '<|zh|>' },
  { value: 'en', label: 'English', tag: '<|en|>' },
  { value: 'yue', label: '粤语', tag: '<|yue|>' },
  { value: 'ja', label: '日本語', tag: '<|ja|>' },
  { value: 'ko', label: '한국어', tag: '<|ko|>' }
]

const emotionOptions: Array<{ value: VoiceTrainingEmotion; label: string; tag: string }> = [
  { value: 'NEUTRAL', label: '中立', tag: '<|NEUTRAL|>' },
  { value: 'HAPPY', label: '开心', tag: '<|HAPPY|>' },
  { value: 'SAD', label: '悲伤', tag: '<|SAD|>' },
  { value: 'ANGRY', label: '愤怒', tag: '<|ANGRY|>' },
  { value: 'FEARFUL', label: '恐惧', tag: '<|FEARFUL|>' },
  { value: 'DISGUSTED', label: '厌恶', tag: '<|DISGUSTED|>' },
  { value: 'SURPRISED', label: '惊讶', tag: '<|SURPRISED|>' }
]

function classNames(...items: Array<string | false | null | undefined>) {
  return items.filter(Boolean).join(' ')
}

function normalizeTrainingLanguage(value?: string): VoiceTrainingLanguage {
  return languageOptions.some((item) => item.value === value) ? value as VoiceTrainingLanguage : 'zh'
}

function normalizeTrainingEmotion(value?: string): VoiceTrainingEmotion {
  return emotionOptions.some((item) => item.value === value) ? value as VoiceTrainingEmotion : 'NEUTRAL'
}

function languageLabel(value?: string) {
  const normalized = normalizeTrainingLanguage(value)
  return languageOptions.find((item) => item.value === normalized)?.label || '中文'
}

function emotionLabel(value?: string) {
  const normalized = normalizeTrainingEmotion(value)
  return emotionOptions.find((item) => item.value === normalized)?.label || '中立'
}

function formatDateLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '未知日期'
  const today = new Date()
  const sameDay = date.toDateString() === today.toDateString()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (sameDay) return '今天'
  if (date.toDateString() === yesterday.toDateString()) return '昨天'
  return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
}

function formatTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '--:--'
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function formatDuration(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s'
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)}h`
  if (ms >= 60_000) {
    const minutes = Math.floor(ms / 60_000)
    const seconds = Math.round((ms % 60_000) / 1000)
    return seconds > 0 ? `${minutes}分${seconds}秒` : `${minutes}分`
  }
  return `${(ms / 1000).toFixed(1)}s`
}

function formatAudioTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00'
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const remain = total % 60
  return `${minutes}:${String(remain).padStart(2, '0')}`
}

function buildStats(items: VoiceHistoryRecord[]): UsageStats {
  const totalDurationMs = items.reduce((sum, item) => sum + (Number(item.durationMs) || 0), 0)
  const totalChars = items.reduce((sum, item) => sum + item.text.replace(/\s+/g, '').length, 0)
  const minutes = Math.max(totalDurationMs / 60_000, 1 / 60)
  return {
    count: items.length,
    totalDurationMs,
    totalChars,
    charsPerMinute: Math.round(totalChars / minutes)
  }
}

function isToday(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  return date.toDateString() === new Date().toDateString()
}

function shortPath(path: string, max = 90) {
  if (!path || path.length <= max) return path
  return `…${path.slice(-max)}`
}

function StatCard({
  label,
  value,
  hint,
  icon,
  tone = 'stone'
}: {
  label: string
  value: string | number
  hint: string
  icon: ReactNode
  tone?: 'stone' | 'blue' | 'emerald' | 'orange'
}) {
  const toneClass = {
    stone: 'bg-stone-100 text-stone-700',
    blue: 'bg-blue-50 text-blue-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    orange: 'bg-orange-50 text-orange-600'
  }[tone]

  return (
    <div className="min-w-0 rounded-[24px] border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="truncate text-xs font-black uppercase tracking-[0.18em] text-stone-400">{label}</div>
        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${toneClass}`}>{icon}</div>
      </div>
      <div className="mt-3 truncate text-2xl font-black tracking-tight text-stone-950">{value}</div>
      <div className="mt-1 truncate text-xs font-bold text-stone-400" title={hint}>{hint}</div>
    </div>
  )
}

export function History() {
  const [records, setRecords] = useState<VoiceHistoryRecord[]>([])
  const [historyPath, setHistoryPath] = useState('')
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [drafts, setDrafts] = useState<Record<string, EditDraft>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [audioSources, setAudioSources] = useState<Record<string, string>>({})
  const [audioLoadingId, setAudioLoadingId] = useState<string | null>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [audioTimes, setAudioTimes] = useState<Record<string, { current: number; duration: number }>>({})
  const [message, setMessage] = useState('')
  const messageTimerRef = useRef<number | null>(null)
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({})

  const grouped = useMemo(() => {
    const items: Array<{ label: string; records: VoiceHistoryRecord[] }> = []
    for (const record of records) {
      const label = formatDateLabel(record.createdAt)
      const group = items.find((item) => item.label === label)
      if (group) group.records.push(record)
      else items.push({ label, records: [record] })
    }
    return items
  }, [records])

  const stats = useMemo(() => {
    const total = buildStats(records)
    const today = buildStats(records.filter((record) => isToday(record.createdAt)))
    const latest = records[0]
    const languages = Array.from(new Set(records.map((record) => normalizeTrainingLanguage(record.language)))).slice(0, 4)
    return { total, today, latest, languages }
  }, [records])

  const selectedRecords = useMemo(
    () => records.filter((record) => selectedIds.has(record.id)),
    [records, selectedIds]
  )
  const allSelected = records.length > 0 && selectedIds.size === records.length

  const showMessage = (text: string, autoHideMs = 0) => {
    if (messageTimerRef.current) {
      window.clearTimeout(messageTimerRef.current)
      messageTimerRef.current = null
    }
    setMessage(text)
    if (text && autoHideMs > 0) {
      messageTimerRef.current = window.setTimeout(() => {
        setMessage((current) => current === text ? '' : current)
        messageTimerRef.current = null
      }, autoHideMs)
    }
  }

  const makeDraft = (record: VoiceHistoryRecord): EditDraft => ({
    text: record.text,
    language: normalizeTrainingLanguage(record.language),
    emotion: normalizeTrainingEmotion(record.emotion)
  })

  const getDraft = (record: VoiceHistoryRecord): EditDraft => drafts[record.id] || makeDraft(record)

  const isDirty = (record: VoiceHistoryRecord, draft: EditDraft) => (
    draft.text !== record.text ||
    draft.language !== normalizeTrainingLanguage(record.language) ||
    draft.emotion !== normalizeTrainingEmotion(record.emotion)
  )

  const updateDraft = (record: VoiceHistoryRecord, patch: Partial<EditDraft>) => {
    setDrafts((current) => ({
      ...current,
      [record.id]: { ...(current[record.id] || makeDraft(record)), ...patch }
    }))
  }

  const resetDraft = (record: VoiceHistoryRecord) => {
    setDrafts((current) => {
      const next = { ...current }
      delete next[record.id]
      return next
    })
  }

  const updateAudioTime = (recordId: string, audio: HTMLAudioElement) => {
    setAudioTimes((current) => ({
      ...current,
      [recordId]: {
        current: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        duration: Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : current[recordId]?.duration || 0
      }
    }))
  }

  const refresh = async () => {
    setLoading(true)
    showMessage('')
    try {
      const [result, nextConfig] = await Promise.all([
        window.voiceIme.listVoiceHistory(),
        window.voiceIme.getConfig()
      ])
      setRecords(result.records || [])
      setHistoryPath(result.historyPath || nextConfig.historyPath)
      setConfig(nextConfig)
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }

  const chooseDir = async () => {
    const result = await window.voiceIme.chooseVoiceHistoryDirectory()
    if (!result) return
    setRecords(result.records || [])
    setHistoryPath(result.historyPath)
    setConfig((current) => current ? { ...current, historyPath: result.historyPath } : current)
    showMessage('历史目录已切换', 1800)
  }

  const clearHistory = async () => {
    if (!records.length) return
    const ok = window.confirm('确定清空全部语音历史吗？wav、txt、json 会移到废纸篓。')
    if (!ok) return
    setLoading(true)
    try {
      const result = await window.voiceIme.clearVoiceHistory()
      setRecords(result.records || [])
      setHistoryPath(result.historyPath)
      setSelectedIds(new Set())
      showMessage('历史记录已清空', 1800)
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }

  const toggleRecord = (recordId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(recordId)) next.delete(recordId)
      else next.add(recordId)
      return next
    })
  }

  const toggleAll = () => {
    if (allSelected) {
      setSelectedIds(new Set())
      return
    }
    setSelectedIds(new Set(records.map((record) => record.id)))
  }

  const saveDraft = async (record: VoiceHistoryRecord) => {
    const draft = getDraft(record)
    const text = draft.text.trim()
    if (!text) {
      showMessage('标注文本不能为空')
      return
    }
    setBusyId(record.id)
    try {
      const result = await window.voiceIme.updateVoiceHistoryRecord(record.id, {
        text,
        language: draft.language,
        emotion: draft.emotion
      })
      setRecords(result.records || [])
      setHistoryPath(result.historyPath)
      resetDraft(record)
      showMessage('已保存文本、语种和情绪标注', 1800)
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyId(null)
    }
  }

  const playAudio = async (record: VoiceHistoryRecord) => {
    setAudioLoadingId(record.id)
    try {
      let src = record.audioUrl || audioSources[record.id]
      if (!src) {
        const result = await window.voiceIme.getVoiceHistoryAudio(record.id)
        src = result.dataUrl
        setAudioSources((current) => ({ ...current, [record.id]: result.dataUrl }))
      }
      for (const [id, audio] of Object.entries(audioRefs.current)) {
        if (id !== record.id) audio?.pause()
      }
      const audio = audioRefs.current[record.id]
      if (audio) {
        if (audio.src !== src) {
          audio.src = src
          audio.load()
        }
        await audio.play()
        setPlayingId(record.id)
      }
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setAudioLoadingId(null)
    }
  }

  const deleteRecord = async (record: VoiceHistoryRecord) => {
    const ok = window.confirm(`删除这条历史记录吗？\n\n${record.text.slice(0, 80)}`)
    if (!ok) return
    setBusyId(record.id)
    try {
      const result = await window.voiceIme.deleteVoiceHistoryRecord(record.id)
      setRecords(result.records || [])
      setHistoryPath(result.historyPath)
      setSelectedIds((current) => {
        const next = new Set(current)
        next.delete(record.id)
        return next
      })
      resetDraft(record)
      setAudioSources((current) => {
        const next = { ...current }
        delete next[record.id]
        return next
      })
      setAudioTimes((current) => {
        const next = { ...current }
        delete next[record.id]
        return next
      })
      setPlayingId((current) => current === record.id ? null : current)
      showMessage('已删除单条历史记录', 1400)
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyId(null)
    }
  }

  const exportSelected = async () => {
    if (!selectedIds.size) return
    setExporting(true)
    showMessage('')
    try {
      const result = await window.voiceIme.exportVoiceHistoryTrainingPackage(Array.from(selectedIds))
      if (result) showMessage('导出成功', 1800)
      else showMessage('已取消导出', 1400)
    } catch (error) {
      showMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  useEffect(() => () => {
    if (messageTimerRef.current) window.clearTimeout(messageTimerRef.current)
  }, [])

  useEffect(() => {
    const existing = new Set(records.map((record) => record.id))
    setSelectedIds((current) => {
      const next = new Set(Array.from(current).filter((id) => existing.has(id)))
      return next.size === current.size ? current : next
    })
    setDrafts((current) => {
      const entries = Object.entries(current).filter(([id]) => existing.has(id))
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries)
    })
    setAudioSources((current) => {
      const entries = Object.entries(current).filter(([id]) => existing.has(id))
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries)
    })
    setAudioTimes((current) => {
      const entries = Object.entries(current).filter(([id]) => existing.has(id))
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries)
    })
    setPlayingId((current) => current && existing.has(current) ? current : null)
  }, [records])

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#fbfaf7] text-stone-950">
      <div className="mx-auto flex h-full max-w-[1120px] flex-col px-8 pb-6 pt-10">
        <header className="flex shrink-0 items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => { window.location.hash = '#/' }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
              title="返回笔记"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Mic className="h-5 w-5 text-stone-900" />
                <h1 className="text-2xl font-black tracking-tight">语音历史</h1>
              </div>
              <div className="mt-1 truncate font-mono text-xs font-semibold text-stone-400" title={historyPath}>
                {historyPath ? shortPath(historyPath) : '本地 wav / txt / json 训练数据目录'}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 shrink-0 items-center gap-2">
            <button onClick={chooseDir} className="inline-flex h-10 items-center gap-2 rounded-full border border-stone-200 bg-white px-3 text-sm font-black text-stone-700 hover:bg-stone-50 lg:px-4" title="更换语音历史目录">
              <FolderOpen className="h-4 w-4" /> <span className="hidden lg:inline">更换目录</span>
            </button>
            <button onClick={() => void window.voiceIme.openVoiceHistoryDirectory()} className="inline-flex h-10 items-center gap-2 rounded-full border border-stone-200 bg-white px-3 text-sm font-black text-stone-700 hover:bg-stone-50 lg:px-4" title="打开语音历史目录">
              <FolderOpen className="h-4 w-4" /> <span className="hidden lg:inline">打开目录</span>
            </button>
            <button
              onClick={() => void clearHistory()}
              disabled={!records.length || loading}
              className="inline-flex h-10 items-center gap-2 rounded-full border border-red-100 bg-white px-3 text-sm font-black text-red-500 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 lg:px-4"
              title="清空语音历史"
            >
              <Trash2 className="h-4 w-4" /> <span className="hidden lg:inline">清空</span>
            </button>
            <button onClick={() => void refresh()} className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 hover:bg-stone-50" title="刷新">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <section className="mt-5 grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label="今日使用"
            value={`${stats.today.count} 条`}
            hint={`${formatDuration(stats.today.totalDurationMs)} · ${stats.today.totalChars} 字`}
            icon={<Mic className="h-4 w-4" />}
            tone="stone"
          />
          <StatCard
            label="累计时长"
            value={formatDuration(stats.total.totalDurationMs)}
            hint={`${stats.total.count} 条 wav / txt / json`}
            icon={<Clock3 className="h-4 w-4" />}
            tone="blue"
          />
          <StatCard
            label="累计文本"
            value={`${stats.total.totalChars} 字`}
            hint={`平均 ${stats.total.charsPerMinute} 字/分钟`}
            icon={<FileText className="h-4 w-4" />}
            tone="emerald"
          />
          <StatCard
            label="当前语言"
            value={config?.language || languageLabel(stats.latest?.language)}
            hint={stats.latest ? `最近 ${formatTime(stats.latest.createdAt)} · 训练默认 ${languageLabel(stats.latest.language)}` : '等待第一次识别'}
            icon={<Zap className="h-4 w-4" />}
            tone="orange"
          />
          <div className="col-span-2 -mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[12px] font-bold text-stone-400 lg:col-span-4">
            <span className="text-stone-700">概览</span>
            <span>今日速度 {stats.today.count ? `${stats.today.charsPerMinute} 字/分` : '--'}</span>
            <span>训练语种 {stats.languages.length ? stats.languages.map(languageLabel).join(' / ') : '中文'}</span>
            <span>情绪默认 中立</span>
            <span>最近 {stats.latest ? formatDuration(stats.latest.durationMs) : '--'}</span>
          </div>
        </section>

        {!loading && records.length > 0 && (
          <section className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[22px] border border-stone-200 bg-white px-4 py-2 shadow-sm">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-full bg-stone-100 px-3 text-xs font-black text-stone-700 hover:bg-stone-200/70">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="h-3.5 w-3.5 accent-stone-950"
                />
                {allSelected ? '取消全选' : '全选'}
              </label>
              <div className="min-w-0 flex-1 truncate text-xs font-bold text-stone-400">
                <span className="font-black text-stone-700">已选 <span className="text-stone-950">{selectedIds.size}</span> / {records.length} 条</span>
                <span className="mx-2">·</span>
                <span className={message ? 'text-stone-600' : 'text-stone-400'}>
                  {message || (selectedRecords.length > 0 ? '将导出一个 zip，内含 wav + JSONL / list / manifest' : '可先编辑文本/语种/情绪，再导出训练 zip')}
                </span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                disabled={!selectedIds.size || exporting}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 text-xs font-black text-stone-600 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <X className="h-3.5 w-3.5" /> 取消
              </button>
              <button
                type="button"
                onClick={() => void exportSelected()}
                disabled={!selectedIds.size || exporting}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-stone-950 px-3 text-xs font-black text-white hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                导出 ZIP
              </button>
            </div>
          </section>
        )}

        <main className={classNames(
          !loading && records.length > 0 ? 'mt-3' : 'mt-5',
          'min-h-0 flex-1 overflow-auto rounded-[28px] border border-stone-200 bg-white p-6 shadow-[0_18px_60px_rgba(41,37,36,0.06)]'
        )}>
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm font-bold text-stone-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在读取历史记录…
            </div>
          ) : records.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-3xl bg-stone-100 text-stone-500"><Mic className="h-6 w-6" /></div>
              <div className="mt-4 text-lg font-black">暂无语音历史</div>
              <div className="mt-2 max-w-md text-sm leading-6 text-stone-400">完成一次语音识别后，会自动保存 wav、txt 和 json 元数据到本地目录。</div>
              {message && <div className="mt-4 rounded-2xl bg-stone-100 px-4 py-3 text-sm font-bold text-stone-500">{message}</div>}
            </div>
          ) : (
            <div className="space-y-7">
              {grouped.map((group) => (
                <section key={group.label}>
                  <div className="mb-3 text-sm font-black text-stone-500">{group.label}</div>
                  <div className="space-y-3">
                    {group.records.map((record) => {
                      const isSelected = selectedIds.has(record.id)
                      const recordBusy = busyId === record.id
                      const draft = getDraft(record)
                      const dirty = isDirty(record, draft)
                      const audioSrc = record.audioUrl || audioSources[record.id]
                      const audioReady = !!audioSrc
                      const audioLoading = audioLoadingId === record.id
                      const isPlaying = playingId === record.id
                      const audioTime = audioTimes[record.id] || { current: 0, duration: Math.max((record.durationMs || 0) / 1000, 0) }
                      const audioDuration = audioTime.duration || Math.max((record.durationMs || 0) / 1000, 0)
                      const progress = audioDuration > 0 ? Math.min(100, Math.max(0, (audioTime.current / audioDuration) * 100)) : 0
                      return (
                        <article
                          key={record.id}
                          className={classNames(
                            'rounded-3xl border px-4 py-3 transition-colors',
                            isSelected ? 'border-stone-950 bg-stone-50' : 'border-stone-200 bg-white hover:bg-stone-50/70'
                          )}
                        >
                          <div className="flex items-start gap-3">
                            <label className="mt-1 inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white hover:bg-stone-50" title="选择导出">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleRecord(record.id)}
                                className="h-4 w-4 accent-stone-950"
                              />
                              <span className="sr-only">选择这条历史</span>
                            </label>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs font-black text-stone-400">
                                  <span>{formatTime(record.createdAt)}</span>
                                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">{languageLabel(draft.language)}</span>
                                  <span className="rounded-full bg-blue-50 px-2 py-0.5 text-blue-700">{emotionLabel(draft.emotion)}</span>
                                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-stone-600">{record.engine}</span>
                                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-stone-600">{formatDuration(record.durationMs)}</span>
                                  {dirty && <span className="rounded-full bg-orange-50 px-2 py-0.5 text-orange-700">未保存</span>}
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  <audio
                                    ref={(node) => { audioRefs.current[record.id] = node }}
                                    src={audioSrc}
                                    preload="metadata"
                                    onLoadedMetadata={(event) => updateAudioTime(record.id, event.currentTarget)}
                                    onTimeUpdate={(event) => updateAudioTime(record.id, event.currentTarget)}
                                    onPlay={() => setPlayingId(record.id)}
                                    onPause={() => setPlayingId((current) => current === record.id ? null : current)}
                                    onEnded={(event) => {
                                      updateAudioTime(record.id, event.currentTarget)
                                      setPlayingId((current) => current === record.id ? null : current)
                                    }}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const audio = audioRefs.current[record.id]
                                      if (isPlaying && audio) {
                                        audio.pause()
                                        return
                                      }
                                      void playAudio(record)
                                    }}
                                    disabled={audioLoading}
                                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-stone-950 text-white shadow-sm hover:bg-stone-800 disabled:cursor-wait disabled:opacity-50"
                                    title="播放/暂停"
                                  >
                                    {audioLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
                                  </button>

                                  <div className="inline-flex h-9 items-center gap-2 rounded-full border border-stone-200 bg-stone-50 px-3">
                                    <Volume2 className="h-3.5 w-3.5 text-stone-500" />
                                    <span className="w-16 text-xs font-black tabular-nums text-stone-700">
                                      {audioTime.current > 0 ? formatAudioTime(audioTime.current) : formatAudioTime(audioDuration)}
                                    </span>
                                    <button
                                      type="button"
                                      className="h-2 w-24 rounded-full bg-stone-200 text-left"
                                      title="音频进度"
                                      onClick={(event) => {
                                        const audio = audioRefs.current[record.id]
                                        if (!audio || !audioReady || audioDuration <= 0) {
                                          void playAudio(record)
                                          return
                                        }
                                        const rect = event.currentTarget.getBoundingClientRect()
                                        const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
                                        audio.currentTime = ratio * audioDuration
                                        updateAudioTime(record.id, audio)
                                      }}
                                    >
                                      <span className="block h-2 rounded-full bg-stone-950" style={{ width: `${progress}%` }} />
                                    </button>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => void deleteRecord(record)}
                                    disabled={recordBusy || exporting}
                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-red-100 bg-white text-red-500 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                                    title="删除这条历史"
                                  >
                                    {recordBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                                    <span className="sr-only">删除这条历史</span>
                                  </button>
                                </div>
                              </div>

                              <textarea
                                value={draft.text}
                                onChange={(event) => updateDraft(record, { text: event.target.value })}
                                rows={1}
                                className="mt-3 h-14 w-full resize-none overflow-auto rounded-2xl border border-stone-200 bg-white px-4 py-2.5 text-[16px] font-bold leading-7 text-stone-950 outline-none focus:ring-2 focus:ring-stone-200"
                                placeholder="修正训练文本…"
                              />

                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <label className="inline-flex h-10 min-w-[250px] flex-1 items-center gap-2 rounded-2xl border border-stone-200 bg-white px-3">
                                  <span className="shrink-0 text-xs font-black text-stone-500">语种</span>
                                    <select
                                      value={draft.language}
                                      onChange={(event) => updateDraft(record, { language: event.target.value as VoiceTrainingLanguage })}
                                    className="min-w-0 flex-1 bg-transparent text-sm font-bold text-stone-700 outline-none"
                                    >
                                      {languageOptions.map((item) => <option key={item.value} value={item.value}>{item.label} {item.tag}</option>)}
                                    </select>
                                </label>
                                <label className="inline-flex h-10 min-w-[250px] flex-1 items-center gap-2 rounded-2xl border border-stone-200 bg-white px-3">
                                  <span className="shrink-0 text-xs font-black text-stone-500">情绪</span>
                                    <select
                                      value={draft.emotion}
                                      onChange={(event) => updateDraft(record, { emotion: event.target.value as VoiceTrainingEmotion })}
                                    className="min-w-0 flex-1 bg-transparent text-sm font-bold text-stone-700 outline-none"
                                    >
                                      {emotionOptions.map((item) => <option key={item.value} value={item.value}>{item.label} {item.tag}</option>)}
                                    </select>
                                </label>

                                  <button
                                    type="button"
                                    onClick={() => void saveDraft(record)}
                                    disabled={!dirty || recordBusy}
                                  className="inline-flex h-10 shrink-0 items-center gap-2 rounded-2xl bg-stone-950 px-4 text-sm font-black text-white hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    {recordBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                                    保存
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => resetDraft(record)}
                                    disabled={!dirty || recordBusy}
                                  className="inline-flex h-10 shrink-0 items-center gap-2 rounded-2xl border border-stone-200 bg-white px-4 text-sm font-black text-stone-600 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    <RotateCcw className="h-4 w-4" /> 还原
                                  </button>
                              </div>
                            </div>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
