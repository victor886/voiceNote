import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2, Mic, X } from 'lucide-react'

type Tone = 'info' | 'success' | 'error'
// 松开 Option 后短暂保温麦克风，避免连续说话冷启动；
// 但不要保留太久，否则 macOS 会显示还在使用麦克风。
const micWarmReleaseDelayMs = 700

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
  const captureActiveRef = useRef(false)
  const captureStartTokenRef = useRef(0)
  const audioOpenPromiseRef = useRef<Promise<void> | null>(null)
  const audioResourceGenerationRef = useRef(0)
  const partialFrameRef = useRef<number | null>(null)
  const micReleaseTimerRef = useRef<number | null>(null)

  useEffect(() => {
    // 语音悬浮窗是透明 BrowserWindow。这里把 html/body/root 也改成透明，
    // 避免窗口边缘出现一圈浅色/白色背景。
    const nodes = [document.documentElement, document.body, document.getElementById('root')].filter(Boolean) as HTMLElement[]
    nodes.forEach((node) => {
      node.style.background = 'transparent'
      node.style.overflow = 'hidden'
    })
  }, [])

  const clearMicReleaseTimer = () => {
    if (micReleaseTimerRef.current) {
      window.clearTimeout(micReleaseTimerRef.current)
      micReleaseTimerRef.current = null
    }
  }

  const releaseAudioResources = async (markStopping = true) => {
    audioResourceGenerationRef.current += 1
    clearMicReleaseTimer()
    if (markStopping) stoppingRef.current = true
    captureActiveRef.current = false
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
  }

  const stopUnclaimedResources = async (stream: MediaStream, ctx?: AudioContext) => {
    stream.getTracks().forEach((track) => track.stop())
    if (ctx && ctx.state !== 'closed') {
      try { await ctx.close() } catch { /* noop */ }
    }
  }

  const scheduleMicRelease = () => {
    clearMicReleaseTimer()
    micReleaseTimerRef.current = window.setTimeout(() => {
      micReleaseTimerRef.current = null
      void releaseAudioResources()
    }, micWarmReleaseDelayMs)
  }

  const isWarmAudioReady = () => {
    const stream = mediaStreamRef.current
    const ctx = audioContextRef.current
    return !!stream &&
      stream.getTracks().some((track) => track.readyState === 'live') &&
      !!ctx &&
      ctx.state !== 'closed' &&
      !!processorRef.current &&
      !!sourceRef.current
  }

  const ensureAudioResources = async () => {
    clearMicReleaseTimer()
    if (isWarmAudioReady()) {
      const ctx = audioContextRef.current
      if (ctx?.state === 'suspended') await ctx.resume()
      return
    }

    if (audioOpenPromiseRef.current) {
      await audioOpenPromiseRef.current
      const ctx = audioContextRef.current
      if (ctx?.state === 'suspended') await ctx.resume()
      if (!isWarmAudioReady()) throw new Error('麦克风未就绪')
      return
    }

    await releaseAudioResources(false)
    const generation = audioResourceGenerationRef.current
    audioOpenPromiseRef.current = (async () => {
      let stream: MediaStream | null = null
      let ctx: AudioContext | null = null
      try {
        stream = await navigator.mediaDevices.getUserMedia({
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
        const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext
        try {
          ctx = new AudioContextCtor({ sampleRate: 16000 })
        } catch {
          ctx = new AudioContextCtor()
        }
        const source = ctx.createMediaStreamSource(stream)
        const processor = ctx.createScriptProcessor(2048, 1, 1)
        const sink = ctx.createGain()
        sink.gain.value = 0
        processor.onaudioprocess = (event) => {
          if (stoppingRef.current || !captureActiveRef.current) return
          const channel = event.inputBuffer.getChannelData(0)
          const samples = downsampleTo16kPcm(channel, ctx?.sampleRate || 16000)
          window.voiceIme.sendAudioChunk(samples, 16000)
        }
        source.connect(processor)
        processor.connect(sink)
        sink.connect(ctx.destination)
        if (ctx.state === 'suspended') await ctx.resume()

        if (audioResourceGenerationRef.current !== generation) {
          processor.onaudioprocess = null
          try { processor.disconnect() } catch { /* noop */ }
          try { source.disconnect() } catch { /* noop */ }
          try { sink.disconnect() } catch { /* noop */ }
          await stopUnclaimedResources(stream, ctx)
          return
        }

        mediaStreamRef.current = stream
        audioContextRef.current = ctx
        sourceRef.current = source
        processorRef.current = processor
        sinkRef.current = sink
        stream = null
        ctx = null
      } finally {
        if (stream) await stopUnclaimedResources(stream, ctx || undefined)
      }
    })()

    try {
      await audioOpenPromiseRef.current
    } finally {
      audioOpenPromiseRef.current = null
    }

    if (!isWarmAudioReady()) throw new Error('麦克风未就绪')
  }

  const prewarmMic = async () => {
    if (captureActiveRef.current) return
    try {
      await ensureAudioResources()
      if (!captureActiveRef.current) scheduleMicRelease()
    } catch {
      // 预热失败不打扰用户；真正按住录音时再展示错误。
    }
  }

  const finishCaptureForRecognition = (keepWarm = true) => {
    captureStartTokenRef.current += 1
    stoppingRef.current = true
    captureActiveRef.current = false
    window.voiceIme.audioCaptureFinished()
    if (keepWarm) scheduleMicRelease()
    else void releaseAudioResources()
  }

  const startCapture = async () => {
    const token = captureStartTokenRef.current + 1
    captureStartTokenRef.current = token
    clearMicReleaseTimer()
    stoppingRef.current = false
    captureActiveRef.current = false
    try {
      await ensureAudioResources()
      if (captureStartTokenRef.current !== token || stoppingRef.current) return
      stoppingRef.current = false
      captureActiveRef.current = true
      window.voiceIme.audioCaptureReady()
    } catch (error) {
      if (captureStartTokenRef.current !== token || stoppingRef.current) return
      const message = error instanceof Error ? error.message : String(error)
      captureActiveRef.current = false
      stoppingRef.current = true
      setStatus(`麦克风启动失败：${message}`)
      setTone('error')
      window.voiceIme.audioCaptureFailed(message)
    }
  }

  useEffect(() => {
    const offPrewarm = window.voiceIme.onVoiceMicPrewarm(() => {
      void prewarmMic()
    })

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
      finishCaptureForRecognition(true)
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
      finishCaptureForRecognition(true)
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
      offPrewarm(); offBegin(); offEnd(); offCancel(); offStatus(); offPartial(); offFinal()
      if (tickerRef.current) window.clearInterval(tickerRef.current)
      if (partialFrameRef.current) window.cancelAnimationFrame(partialFrameRef.current)
      void releaseAudioResources()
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
