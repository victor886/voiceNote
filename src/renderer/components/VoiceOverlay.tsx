import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2, Mic, X } from 'lucide-react'

type Tone = 'info' | 'success' | 'error'

function floatToPcm16(value: number): number {
  const clipped = Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0))
  return clipped < 0 ? Math.round(clipped * 32768) : Math.round(clipped * 32767)
}

function downsampleTo16kPcm(input: Float32Array, inputRate: number): Int16Array {
  if (inputRate === 16000) {
    const output = new Int16Array(input.length)
    for (let i = 0; i < input.length; i += 1) output[i] = floatToPcm16(input[i])
    return output
  }
  const ratio = inputRate / 16000
  const outputLength = Math.max(1, Math.floor(input.length / ratio))
  const output = new Int16Array(outputLength)
  for (let i = 0; i < outputLength; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j += 1) {
      sum += input[j]
      count += 1
    }
    output[i] = floatToPcm16(count ? sum / count : input[start] || 0)
  }
  return output
}

function compactLatestText(text: string, maxChars = 96): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  // 不再做横向 DOM 滚动，避免卡顿；直接保留最新尾部内容，前面用省略号表示被挤掉。
  return `…${normalized.slice(-maxChars).replace(/^[，。！？、；：,.!?;:\s]+/, '')}`
}

export function VoiceOverlay() {
  const [status, setStatus] = useState('按住右 Option 开始说话')
  const [tone, setTone] = useState<Tone>('info')
  const [partial, setPartial] = useState('')
  const [finalText, setFinalText] = useState('')
  const [isRecording, setIsRecording] = useState(false)
  const [isFinishing, setIsFinishing] = useState(false)
  const [hasSession, setHasSession] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)

  const startedAtRef = useRef(0)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const sinkRef = useRef<GainNode | null>(null)
  const tickerRef = useRef<number | null>(null)
  const stoppingRef = useRef(false)
  const partialFrameRef = useRef<number | null>(null)

  useEffect(() => {
    // 语音悬浮窗是透明 BrowserWindow。这里把 html/body/root 也改成透明，
    // 避免窗口边缘出现一圈浅色/白色背景。
    const nodes = [document.documentElement, document.body, document.getElementById('root')].filter(Boolean) as HTMLElement[]
    nodes.forEach((node) => {
      node.style.background = 'transparent'
      node.style.overflow = 'hidden'
    })
  }, [])

  const cleanupAudio = async () => {
    stoppingRef.current = true
    const processor = processorRef.current
    if (processor) {
      processor.onaudioprocess = null
      try { processor.disconnect() } catch { /* noop */ }
    }
    processorRef.current = null

    const source = sourceRef.current
    if (source) {
      try { source.disconnect() } catch { /* noop */ }
    }
    sourceRef.current = null

    const sink = sinkRef.current
    if (sink) {
      try { sink.disconnect() } catch { /* noop */ }
    }
    sinkRef.current = null

    const stream = mediaStreamRef.current
    if (stream) {
      stream.getTracks().forEach((track) => track.stop())
    }
    mediaStreamRef.current = null

    const ctx = audioContextRef.current
    if (ctx && ctx.state !== 'closed') {
      try { await ctx.close() } catch { /* noop */ }
    }
    audioContextRef.current = null

    window.voiceIme.audioCaptureFinished()
  }

  const startCapture = async () => {
    stoppingRef.current = false
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          sampleSize: 16,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      })
      mediaStreamRef.current = stream
      const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext
      let ctx: AudioContext
      try {
        ctx = new AudioContextCtor({ sampleRate: 16000 })
      } catch {
        ctx = new AudioContextCtor()
      }
      audioContextRef.current = ctx
      const source = ctx.createMediaStreamSource(stream)
      sourceRef.current = source
      const processor = ctx.createScriptProcessor(2048, 1, 1)
      processorRef.current = processor
      processor.onaudioprocess = (event) => {
        if (stoppingRef.current) return
        const channel = event.inputBuffer.getChannelData(0)
        const samples = downsampleTo16kPcm(channel, ctx.sampleRate)
        window.voiceIme.sendAudioChunk(samples, 16000)
      }
      const sink = ctx.createGain()
      sink.gain.value = 0
      sinkRef.current = sink
      source.connect(processor)
      processor.connect(sink)
      sink.connect(ctx.destination)
      if (ctx.state === 'suspended') await ctx.resume()
      window.voiceIme.audioCaptureReady()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStatus(`麦克风启动失败：${message}`)
      setTone('error')
      window.voiceIme.audioCaptureFailed(message)
    }
  }

  useEffect(() => {
    const offBegin = window.voiceIme.onVoiceBegin(async ({ startedAt }) => {
      setHasSession(true)
      startedAtRef.current = startedAt
      setElapsedMs(0)
      setPartial('')
      setFinalText('')
      setIsRecording(true)
      setIsFinishing(false)
      setTone('info')
      setStatus('正在准备麦克风…')
      if (tickerRef.current) window.clearInterval(tickerRef.current)
      tickerRef.current = window.setInterval(() => {
        setElapsedMs(Date.now() - startedAtRef.current)
      }, 250)
      await startCapture()
    })

    const offEnd = window.voiceIme.onVoiceEndRequest(() => {
      setIsRecording(false)
      setIsFinishing(true)
      setTone('info')
      setStatus('松开右 Option，正在识别并上屏…')
      if (tickerRef.current) {
        window.clearInterval(tickerRef.current)
        tickerRef.current = null
      }
      void cleanupAudio()
    })

    const offCancel = window.voiceIme.onVoiceCancel(() => {
      setHasSession(true)
      setIsRecording(false)
      setIsFinishing(false)
      setPartial('')
      setFinalText('')
      setStatus('已取消')
      setTone('info')
      if (tickerRef.current) window.clearInterval(tickerRef.current)
      void cleanupAudio()
    })

    const offStatus = window.voiceIme.onVoiceStatus(({ message, tone }) => {
      setStatus(message)
      if (tone) setTone(tone)
    })

    const offPartial = window.voiceIme.onVoicePartial(({ text, elapsedMs }) => {
      if (partialFrameRef.current) window.cancelAnimationFrame(partialFrameRef.current)
      partialFrameRef.current = window.requestAnimationFrame(() => {
        setPartial(text)
        setElapsedMs(elapsedMs)
        setStatus((prev) => prev === '正在流式识别…' ? prev : '正在流式识别…')
        setTone('success')
        partialFrameRef.current = null
      })
    })

    const offFinal = window.voiceIme.onVoiceFinal(({ text, elapsedMs, inserted }) => {
      setFinalText(text)
      setPartial(text)
      setElapsedMs(elapsedMs)
      setIsRecording(false)
      setIsFinishing(false)
      setTone(inserted ? 'success' : 'info')
      setStatus(inserted ? '已完成并上屏' : '已完成')
    })

    return () => {
      offBegin(); offEnd(); offCancel(); offStatus(); offPartial(); offFinal()
      if (tickerRef.current) window.clearInterval(tickerRef.current)
      if (partialFrameRef.current) window.cancelAnimationFrame(partialFrameRef.current)
      void cleanupAudio()
    }
  }, [])

  const seconds = Math.max(0, elapsedMs / 1000).toFixed(1)
  const displayText = finalText || partial || (isRecording ? '请开始说话…' : isFinishing ? '正在整理文字…' : '')
  const compactText = useMemo(() => compactLatestText(displayText), [displayText])
  const isError = tone === 'error'
  const iconClass = finalText
    ? 'bg-emerald-100 text-emerald-600'
    : isError
      ? 'bg-rose-100 text-rose-600'
      : isFinishing
        ? 'bg-blue-100 text-blue-600'
        : 'bg-emerald-100 text-emerald-600'

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-transparent px-2">
      {!hasSession ? null : <div className={`relative flex h-[72px] w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-[22px] px-3 shadow-lg ring-1 ring-black/10 ${
        isError ? 'bg-rose-50' : 'bg-white'
      }`}>
        <div className={`relative w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${iconClass}`}>
          {finalText ? <Check className="relative w-4 h-4" /> : tone === 'error' ? <X className="relative w-4 h-4" /> : isFinishing ? <Loader2 className="relative w-4 h-4 animate-spin" /> : <Mic className="relative w-4 h-4" />}
        </div>

        <div className="relative min-w-0 flex-1 text-slate-950">
          <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[10px] font-bold text-slate-600">
            <span className="min-w-0 flex-1 truncate">{status}</span>
            <span className="shrink-0 rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] tabular-nums text-slate-700">{seconds}s</span>
          </div>
          <div className="max-h-[42px] overflow-hidden whitespace-pre-wrap break-words text-[12px] leading-[14px] font-black tracking-wide" title={displayText}>
            {compactText}
          </div>
        </div>
      </div>}
    </div>
  )
}
