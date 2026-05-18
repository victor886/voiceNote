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

function compactLatestText(text: string, maxChars = 88): string {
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
  const [elapsedMs, setElapsedMs] = useState(0)

  const startedAtRef = useRef(0)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const sinkRef = useRef<GainNode | null>(null)
  const tickerRef = useRef<number | null>(null)
  const stoppingRef = useRef(false)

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
      }, 200)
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
      setPartial(text)
      setElapsedMs(elapsedMs)
      setStatus('正在流式识别…')
      setTone('success')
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
      void cleanupAudio()
    }
  }, [])

  const seconds = Math.max(0, elapsedMs / 1000).toFixed(1)
  const displayText = finalText || partial || (isRecording ? '请开始说话…' : isFinishing ? '正在整理文字…' : '按住右 Option 启动语音输入')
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
    <div className="w-screen h-screen bg-transparent flex items-center justify-center px-3">
      <div className={`relative overflow-hidden w-full h-[78px] rounded-[22px] shadow-xl ring-1 ring-black/5 backdrop-blur-xl flex items-center gap-2.5 px-3.5 transition-all duration-200 ${
        isError ? 'bg-rose-50/88' : 'bg-white/82'
      }`}>
        {isRecording && (
          <div className="absolute inset-0 opacity-35">
            <div className="h-full w-1/3 bg-emerald-100 blur-2xl animate-[shimmer_1.8s_linear_infinite]" />
          </div>
        )}

        <div className={`relative w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${iconClass}`}>
          {isRecording && <div className="absolute inset-0 rounded-2xl bg-emerald-200/45 animate-[voice-pulse_1.1s_ease-in-out_infinite]" />}
          {finalText ? <Check className="relative w-5 h-5" /> : tone === 'error' ? <X className="relative w-5 h-5" /> : isFinishing ? <Loader2 className="relative w-5 h-5 animate-spin" /> : <Mic className="relative w-5 h-5" />}
        </div>

        <div className="relative min-w-0 flex-1 text-slate-950">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-500 mb-1">
            <span className="truncate">{status}</span>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] tabular-nums text-slate-600">{seconds}s</span>
          </div>
          <div className="max-h-[44px] overflow-hidden whitespace-pre-wrap break-words text-[13px] leading-[17px] font-extrabold tracking-wide" title={displayText}>
            {compactText}
          </div>
        </div>

        <div className="relative hidden md:flex flex-col items-end gap-1 text-slate-500 shrink-0">
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-black text-slate-800">右 Option</span>
          <span className="text-[11px]">松开完成</span>
        </div>
      </div>
    </div>
  )
}
