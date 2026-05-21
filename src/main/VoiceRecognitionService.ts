import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

export type SenseVoiceLanguage = 'auto' | 'zh' | 'en' | 'ja' | 'ko' | 'yue'
export type RecognitionEngine = 'sherpa' | 'funasr-onnx' | 'qwen3-asr'

export interface AppConfig {
  engine: RecognitionEngine
  modelPath: string
  sherpaModelPath: string
  funasrModelPath: string
  qwenAsrModelPath: string
  workspacePath: string
  currentNotePath: string
  historyPath: string
  /**
   * Backward-compatible config flag. For the colleague FunASR engine we now
   * intentionally force the small quantized model (model_quant.onnx).
   */
  funasrQuantize: boolean
  hotwordsPath?: string
  language: SenseVoiceLanguage
  useInverseTextNormalization: boolean
  hotkeyLabel: string
}

export interface ModelCheckResult {
  ok: boolean
  modelPath: string
  modelFile?: string
  tokensFile?: string
  engine?: RecognitionEngine
  sizeText?: string
  message: string
}

interface RecognizerRuntimeConfig {
  engine?: RecognitionEngine
  modelPath: string
  language: SenseVoiceLanguage
  useInverseTextNormalization: boolean
  funasrQuantize?: boolean
  hotwordsPath?: string
}

function fileExists(file: string): boolean {
  try {
    return fs.existsSync(file) && fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function dirExists(dir: string): boolean {
  try {
    return fs.existsSync(dir) && fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function findFirstFile(dir: string, predicate: (name: string) => boolean): string | undefined {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    const file = entries.find((entry) => entry.isFile() && predicate(entry.name))
    return file ? path.join(dir, file.name) : undefined
  } catch {
    return undefined
  }
}

function findPythonExecutable(): string {
  if (process.env.VOICENOTE_PYTHON) return process.env.VOICENOTE_PYTHON
  const candidates = [
    path.join(os.homedir(), 'miniconda3', 'envs', 'voicenote', 'bin', 'python'),
    path.join(os.homedir(), 'anaconda3', 'envs', 'voicenote', 'bin', 'python'),
    path.join(os.homedir(), 'opt', 'miniconda3', 'envs', 'voicenote', 'bin', 'python'),
    process.env.CONDA_PREFIX ? path.join(process.env.CONDA_PREFIX, 'bin', 'python') : '',
    path.resolve(process.cwd(), '.venv', 'bin', 'python'),
    path.resolve(__dirname, '..', '..', '.venv', 'bin', 'python')
  ].filter(Boolean)
  const projectVenv = candidates.find(fileExists)
  if (projectVenv) return projectVenv
  return 'python3'
}

function findProjectFile(...relativeParts: string[]): string {
  const resourcesPath = typeof (process as any).resourcesPath === 'string' ? (process as any).resourcesPath : ''
  const roots = [
    process.cwd(),
    path.resolve(__dirname, '..', '..'),
    resourcesPath,
    resourcesPath ? path.join(resourcesPath, 'app') : '',
    resourcesPath ? path.join(resourcesPath, 'app.asar') : ''
  ].filter(Boolean)

  for (const root of roots) {
    const candidate = path.join(root, ...relativeParts)
    if (fileExists(candidate)) return candidate
  }
  return path.join(process.cwd(), ...relativeParts)
}

function writeWavHeader(buffer: Buffer, dataSize: number, sampleRate: number): void {
  const channels = 1
  const bitsPerSample = 16
  const blockAlign = channels * bitsPerSample / 8
  const byteRate = sampleRate * blockAlign
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(byteRate, 28)
  buffer.writeUInt16LE(blockAlign, 32)
  buffer.writeUInt16LE(bitsPerSample, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
}

function writeWav16k(file: string, samples: Float32Array, sampleRate: number): void {
  const dataSize = samples.length * 2
  const buffer = Buffer.allocUnsafe(44 + dataSize)
  writeWavHeader(buffer, dataSize, sampleRate)
  for (let i = 0; i < samples.length; i += 1) {
    const clipped = Math.max(-1, Math.min(1, Number.isFinite(samples[i]) ? samples[i] : 0))
    const value = clipped < 0 ? Math.round(clipped * 32768) : Math.round(clipped * 32767)
    buffer.writeInt16LE(value, 44 + i * 2)
  }
  fs.writeFileSync(file, buffer)
}

function writeWavPcm16(file: string, samples: Int16Array, sampleRate: number): void {
  const dataSize = samples.length * 2
  const buffer = Buffer.allocUnsafe(44 + dataSize)
  writeWavHeader(buffer, dataSize, sampleRate)
  for (let i = 0; i < samples.length; i += 1) buffer.writeInt16LE(samples[i], 44 + i * 2)
  fs.writeFileSync(file, buffer)
}

function pcm16ToFloat32(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] / (samples[i] < 0 ? 32768 : 32767)
  return out
}

interface WorkerRequest {
  resolve: (text: string) => void
  reject: (error: Error) => void
  audioPath?: string
}

export class VoiceRecognitionService {
  private recognizer: any = null
  private loadedKey = ''
  private loadingPromise: Promise<void> | null = null
  private engine: RecognitionEngine = 'sherpa'
  private funasrWorker: ChildProcessWithoutNullStreams | null = null
  private funasrWorkerReady = false
  private funasrRequests = new Map<string, WorkerRequest>()
  private funasrStdoutBuffer = ''
  private funasrStderrBuffer = ''
  private qwenWorker: ChildProcessWithoutNullStreams | null = null
  private qwenWorkerReady = false
  private qwenRequests = new Map<string, WorkerRequest>()
  private qwenStdoutBuffer = ''
  private qwenStderrBuffer = ''
  private requestSeq = 0
  private runtimeLanguage: SenseVoiceLanguage = 'auto'
  private runtimeUseItN = true

  checkModel(modelPath: string, engine: RecognitionEngine = 'sherpa', options: { funasrQuantize?: boolean } = {}): ModelCheckResult {
    const normalized = path.resolve(modelPath || '')
    if (!modelPath || !dirExists(normalized)) {
      return {
        ok: false,
        modelPath: normalized,
        engine,
        message: engine === 'funasr-onnx'
          ? '未找到 FunASR ONNX 模型目录。请下载微调模型，或选择包含小模型 model_quant.onnx 的目录。'
          : engine === 'qwen3-asr'
            ? '未找到 Qwen3-ASR 模型目录。请选择或下载 Qwen3-ASR-0.6B 本地目录。'
            : '未找到模型目录。请点击“下载模型”或选择 sherpa-onnx SenseVoice Small 模型目录。'
      }
    }

    if (engine === 'funasr-onnx') {
      return this.checkFunasrModel(normalized)
    }
    if (engine === 'qwen3-asr') {
      return this.checkQwenAsrModel(normalized)
    }

    const modelFile = path.join(normalized, 'model.int8.onnx')
    const tokensFile = path.join(normalized, 'tokens.txt')
    const legacyTokensJson = path.join(normalized, 'tokens.json')

    if (!fileExists(modelFile)) {
      return {
        ok: false,
        modelPath: normalized,
        engine,
        message: '目录存在，但缺少量化模型 model.int8.onnx。演示版不加载非量化大模型。'
      }
    }

    if (!fileExists(tokensFile)) {
      const msg = fileExists(legacyTokensJson)
        ? '检测到 tokens.json，但 sherpa-onnx Node 需要 tokens.txt；这个目录大概率是其他客户端模型，不能直接使用。请下载 sherpa-onnx 版 SenseVoice Small。'
        : '目录存在，但缺少 tokens.txt。请使用 sherpa-onnx 官方导出的 SenseVoice Small 模型。'
      return {
        ok: false,
        modelPath: normalized,
        engine,
        modelFile,
        message: msg
      }
    }

    const stat = fs.statSync(modelFile)
    return {
      ok: true,
      modelPath: normalized,
      engine,
      modelFile,
      tokensFile,
      sizeText: formatBytes(stat.size),
      message: `模型可用：${path.basename(modelFile)} · ${formatBytes(stat.size)}`
    }
  }

  private checkFunasrModel(modelPath: string): ModelCheckResult {
    const int8 = path.join(modelPath, 'model_quant.onnx')
    const modelFile = fileExists(int8) ? int8 : undefined

    if (!modelFile) {
      return {
        ok: false,
        modelPath,
        engine: 'funasr-onnx',
        message: '目录存在，但缺少小模型 model_quant.onnx。voiceNote 现在固定加载微调版的小模型。'
      }
    }

    const required = ['config.yaml', 'am.mvn', 'chn_jpn_yue_eng_ko_spectok.bpe.model', 'tokens.json']
    const missing = required.filter((name) => !fileExists(path.join(modelPath, name)))
    if (missing.length) {
      return {
        ok: false,
        modelPath,
        engine: 'funasr-onnx',
        modelFile,
        message: `FunASR ONNX 目录缺少：${missing.join(', ')}`
      }
    }

    const stat = fs.statSync(modelFile)
    return {
      ok: true,
      modelPath,
      engine: 'funasr-onnx',
      modelFile,
      tokensFile: path.join(modelPath, 'tokens.json'),
      sizeText: formatBytes(stat.size),
      message: `FunASR ONNX 小模型可用：${path.basename(modelFile)} · ${formatBytes(stat.size)}`
    }
  }

  private checkQwenAsrModel(modelPath: string): ModelCheckResult {
    const configFile = path.join(modelPath, 'config.json')
    const weightFile = findFirstFile(modelPath, (name) => (
      name.endsWith('.safetensors') ||
      name === 'pytorch_model.bin' ||
      /^pytorch_model-\d+-of-\d+\.bin$/.test(name)
    ))

    if (!fileExists(configFile)) {
      return {
        ok: false,
        modelPath,
        engine: 'qwen3-asr',
        message: 'Qwen3-ASR 目录缺少 config.json，请选择 Qwen/Qwen3-ASR-0.6B 的本地模型目录。'
      }
    }

    if (!weightFile) {
      return {
        ok: false,
        modelPath,
        engine: 'qwen3-asr',
        modelFile: configFile,
        message: 'Qwen3-ASR 目录缺少模型权重（*.safetensors 或 pytorch_model.bin）。'
      }
    }

    const stat = fs.statSync(weightFile)
    return {
      ok: true,
      modelPath,
      engine: 'qwen3-asr',
      modelFile: configFile,
      sizeText: formatBytes(stat.size),
      message: `Qwen3-ASR 模型可用：${path.basename(modelPath)} · 权重 ${formatBytes(stat.size)}`
    }
  }

  async load(config: RecognizerRuntimeConfig): Promise<void> {
    const engine = config.engine || 'sherpa'
    const checked = this.checkModel(config.modelPath, engine, { funasrQuantize: config.funasrQuantize })
    if (!checked.ok || !checked.modelFile || (engine !== 'qwen3-asr' && !checked.tokensFile)) {
      throw new Error(checked.message)
    }

    const actualFunasrQuantize = engine === 'funasr-onnx' ? true : !!config.funasrQuantize

    const key = JSON.stringify({
      engine,
      modelFile: checked.modelFile,
      tokensFile: checked.tokensFile || '',
      language: config.language,
      itn: config.useInverseTextNormalization,
      quantize: actualFunasrQuantize,
      hotwords: config.hotwordsPath || ''
    })

    if ((this.recognizer || this.funasrWorkerReady || this.qwenWorkerReady) && this.loadedKey === key) return
    if (this.loadingPromise) return this.loadingPromise
    this.runtimeLanguage = config.language
    this.runtimeUseItN = config.useInverseTextNormalization

    if (engine === 'funasr-onnx') {
      this.loadingPromise = this.loadFunasr({ ...config, funasrQuantize: actualFunasrQuantize }, key)
      return this.loadingPromise
    }

    if (engine === 'qwen3-asr') {
      this.loadingPromise = this.loadQwenAsr(config, key)
      return this.loadingPromise
    }

    this.loadingPromise = new Promise<void>((resolve, reject) => {
      try {
        this.unloadFunasrWorker()
        this.unloadQwenWorker()
        // Native addon is intentionally required at runtime so Vite does not try to bundle it.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sherpa = require('sherpa-onnx-node')
        const recognizerConfig = {
          featConfig: {
            sampleRate: 16000,
            featureDim: 80
          },
          modelConfig: {
            senseVoice: {
              model: checked.modelFile,
              language: config.language === 'auto' ? 'auto' : config.language,
              useInverseTextNormalization: config.useInverseTextNormalization ? 1 : 0
            },
            tokens: checked.tokensFile,
            numThreads: Math.max(2, Math.min(6, require('node:os').cpus().length || 4)),
            debug: 0,
            provider: 'cpu'
          }
        }

        this.recognizer = new sherpa.OfflineRecognizer(recognizerConfig)
        this.loadedKey = key
        this.engine = 'sherpa'
        resolve()
      } catch (error) {
        this.recognizer = null
        this.loadedKey = ''
        reject(error instanceof Error ? error : new Error(String(error)))
      } finally {
        this.loadingPromise = null
      }
    })

    return this.loadingPromise
  }

  private loadFunasr(config: RecognizerRuntimeConfig, key: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.recognizer = null
      this.unloadFunasrWorker()
      this.unloadQwenWorker()
      let startupSettled = false
      const script = findProjectFile('scripts', 'funasr_onnx_worker.py')
      if (!fileExists(script)) {
        this.loadingPromise = null
        reject(new Error(`FunASR worker 不存在：${script}`))
        return
      }

      const args = [
        script,
        '--model-dir', path.resolve(config.modelPath),
        '--quantize', config.funasrQuantize ? '1' : '0'
      ]
      if (config.hotwordsPath) args.push('--hotwords-file', path.resolve(config.hotwordsPath))
      const python = findPythonExecutable()
      const threadCount = String(Math.max(2, Math.min(4, os.cpus().length || 4)))
      const child = spawn(python, args, {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          TOKENIZERS_PARALLELISM: process.env.TOKENIZERS_PARALLELISM || 'false',
          OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || threadCount,
          MKL_NUM_THREADS: process.env.MKL_NUM_THREADS || threadCount,
          NUMEXPR_NUM_THREADS: process.env.NUMEXPR_NUM_THREADS || threadCount
        }
      })
      this.funasrWorker = child
      this.funasrWorkerReady = false
      this.funasrStdoutBuffer = ''
      this.funasrStderrBuffer = ''

      let startupTimer: NodeJS.Timeout | undefined
      const cleanup = () => {
        if (startupTimer) clearTimeout(startupTimer)
        this.loadingPromise = null
      }

      const resolveStartup = () => {
        if (startupSettled) return
        startupSettled = true
        cleanup()
        resolve()
      }

      const rejectStartup = (error: Error) => {
        if (startupSettled) return
        startupSettled = true
        cleanup()
        reject(error)
      }

      startupTimer = setTimeout(() => {
        const stderr = this.funasrStderrBuffer.trim()
        this.unloadFunasrWorker()
        rejectStartup(new Error(`FunASR ONNX 模型加载超时。${stderr || '可先运行 npm run setup-funasr-runtime 安装 Python 依赖。'}`))
      }, 45000)

      const onStdout = (buf: Buffer) => {
        this.funasrStdoutBuffer += buf.toString('utf8')
        const lines = this.funasrStdoutBuffer.split(/\r?\n/)
        this.funasrStdoutBuffer = lines.pop() || ''
        for (const line of lines) this.handleFunasrLine(line, { resolve: resolveStartup, reject: rejectStartup, cleanup, key })
      }

      const onStderr = (buf: Buffer) => {
        this.funasrStderrBuffer += buf.toString('utf8')
      }

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        const stderr = this.funasrStderrBuffer.trim()
        this.funasrWorker = null
        this.funasrWorkerReady = false
        this.loadedKey = ''
        for (const request of this.funasrRequests.values()) {
          if (request.audioPath) {
            try { fs.unlinkSync(request.audioPath) } catch { /* noop */ }
          }
          request.reject(new Error(`FunASR worker 已退出：code=${code} signal=${signal}`))
        }
        this.funasrRequests.clear()
        rejectStartup(new Error(`FunASR ONNX worker 启动失败：code=${code} signal=${signal}${stderr ? `\n${stderr}` : ''}\n可运行 npm run setup-funasr-runtime 安装 Python 依赖。`))
      }

      const onError = (error: Error) => {
        this.funasrWorker = null
        this.funasrWorkerReady = false
        this.loadedKey = ''
        rejectStartup(new Error(`无法启动 Python/FunASR worker：${error.message}\n可运行 npm run setup-funasr-runtime 安装 Python 依赖，或设置 VOICENOTE_PYTHON。`))
      }

      child.stdout.on('data', onStdout)
      child.stderr.on('data', onStderr)
      child.on('exit', onExit)
      child.on('error', onError)
    })
  }

  private loadQwenAsr(config: RecognizerRuntimeConfig, key: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.recognizer = null
      this.unloadFunasrWorker()
      this.unloadQwenWorker()
      let startupSettled = false
      const script = findProjectFile('scripts', 'qwen3_asr_worker.py')
      if (!fileExists(script)) {
        this.loadingPromise = null
        reject(new Error(`Qwen3-ASR worker 不存在：${script}`))
        return
      }

      const args = [
        script,
        '--model-dir', path.resolve(config.modelPath)
      ]
      const hotwordsFile = config.hotwordsPath || findProjectFile('scripts', 'qwen3_hotwords.txt')
      if (hotwordsFile && fileExists(hotwordsFile)) args.push('--hotwords-file', path.resolve(hotwordsFile))

      const python = findPythonExecutable()
      const threadCount = String(Math.max(2, Math.min(4, os.cpus().length || 4)))
      const child = spawn(python, args, {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          TOKENIZERS_PARALLELISM: process.env.TOKENIZERS_PARALLELISM || 'false',
          OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || threadCount,
          MKL_NUM_THREADS: process.env.MKL_NUM_THREADS || threadCount,
          NUMEXPR_NUM_THREADS: process.env.NUMEXPR_NUM_THREADS || threadCount
        }
      })
      this.qwenWorker = child
      this.qwenWorkerReady = false
      this.qwenStdoutBuffer = ''
      this.qwenStderrBuffer = ''

      let startupTimer: NodeJS.Timeout | undefined
      const cleanup = () => {
        if (startupTimer) clearTimeout(startupTimer)
        this.loadingPromise = null
      }

      const resolveStartup = () => {
        if (startupSettled) return
        startupSettled = true
        cleanup()
        resolve()
      }

      const rejectStartup = (error: Error) => {
        if (startupSettled) return
        startupSettled = true
        cleanup()
        reject(error)
      }

      startupTimer = setTimeout(() => {
        const stderr = this.qwenStderrBuffer.trim()
        this.unloadQwenWorker()
        rejectStartup(new Error(`Qwen3-ASR 模型加载超时。${stderr || '可先运行 npm run setup-qwen-runtime 安装 Python 依赖。'}`))
      }, 120000)

      const onStdout = (buf: Buffer) => {
        this.qwenStdoutBuffer += buf.toString('utf8')
        const lines = this.qwenStdoutBuffer.split(/\r?\n/)
        this.qwenStdoutBuffer = lines.pop() || ''
        for (const line of lines) this.handleQwenLine(line, { resolve: resolveStartup, reject: rejectStartup, cleanup, key })
      }

      const onStderr = (buf: Buffer) => {
        this.qwenStderrBuffer += buf.toString('utf8')
      }

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        const stderr = this.qwenStderrBuffer.trim()
        this.qwenWorker = null
        this.qwenWorkerReady = false
        this.loadedKey = ''
        for (const request of this.qwenRequests.values()) {
          if (request.audioPath) {
            try { fs.unlinkSync(request.audioPath) } catch { /* noop */ }
          }
          request.reject(new Error(`Qwen3-ASR worker 已退出：code=${code} signal=${signal}`))
        }
        this.qwenRequests.clear()
        rejectStartup(new Error(`Qwen3-ASR worker 启动失败：code=${code} signal=${signal}${stderr ? `\n${stderr}` : ''}\n可运行 npm run setup-qwen-runtime 安装 Python 依赖，或设置 VOICENOTE_PYTHON 指向 voicenote conda 环境。`))
      }

      const onError = (error: Error) => {
        this.qwenWorker = null
        this.qwenWorkerReady = false
        this.loadedKey = ''
        rejectStartup(new Error(`无法启动 Python/Qwen3-ASR worker：${error.message}\n可运行 npm run setup-qwen-runtime 安装 Python 依赖，或设置 VOICENOTE_PYTHON。`))
      }

      child.stdout.on('data', onStdout)
      child.stderr.on('data', onStderr)
      child.on('exit', onExit)
      child.on('error', onError)
    })
  }

  private handleFunasrLine(line: string, startup?: { resolve: () => void; reject: (error: Error) => void; cleanup: () => void; key: string }): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let payload: any
    try {
      payload = JSON.parse(trimmed)
    } catch {
      return
    }

    if (payload.event === 'ready' && startup && !this.funasrWorkerReady) {
      this.funasrWorkerReady = true
      this.loadedKey = startup.key
      this.engine = 'funasr-onnx'
      startup.cleanup()
      startup.resolve()
      return
    }

    if (payload.event === 'result' && payload.id) {
      const request = this.funasrRequests.get(payload.id)
      if (!request) return
      this.funasrRequests.delete(payload.id)
      if (request.audioPath) {
        try { fs.unlinkSync(request.audioPath) } catch { /* noop */ }
      }
      if (payload.ok) request.resolve(this.cleanupText(String(payload.text || '')))
      else request.reject(new Error(String(payload.error || 'FunASR ONNX 识别失败')))
    }
  }

  private handleQwenLine(line: string, startup?: { resolve: () => void; reject: (error: Error) => void; cleanup: () => void; key: string }): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let payload: any
    try {
      payload = JSON.parse(trimmed)
    } catch {
      return
    }

    if (payload.event === 'ready' && startup && !this.qwenWorkerReady) {
      this.qwenWorkerReady = true
      this.loadedKey = startup.key
      this.engine = 'qwen3-asr'
      startup.cleanup()
      startup.resolve()
      return
    }

    if (payload.event === 'result' && payload.id) {
      const request = this.qwenRequests.get(payload.id)
      if (!request) return
      this.qwenRequests.delete(payload.id)
      if (request.audioPath) {
        try { fs.unlinkSync(request.audioPath) } catch { /* noop */ }
      }
      if (payload.ok) request.resolve(this.cleanupText(String(payload.text || '')))
      else request.reject(new Error(String(payload.error || 'Qwen3-ASR 识别失败')))
    }
  }

  unload(): void {
    this.recognizer = null
    this.loadedKey = ''
    this.loadingPromise = null
    this.unloadFunasrWorker()
    this.unloadQwenWorker()
  }

  async recognize(samples: Float32Array, sampleRate = 16000): Promise<string> {
    if (!samples.length) return ''
    if (this.engine === 'funasr-onnx') return this.recognizeWithFunasr(samples, sampleRate)
    if (this.engine === 'qwen3-asr') return this.recognizeWithQwen(samples, sampleRate)
    if (!this.recognizer) throw new Error('识别器未初始化')

    const stream = this.recognizer.createStream()
    stream.acceptWaveform({ samples, sampleRate })
    const result = await this.recognizer.decodeAsync(stream)
    const text = typeof result?.text === 'string' ? result.text : ''
    return this.cleanupText(text)
  }

  async recognizePcm16(samples: Int16Array, sampleRate = 16000): Promise<string> {
    if (!samples.length) return ''
    if (this.engine === 'funasr-onnx') return this.recognizePcm16WithFunasr(samples, sampleRate)
    if (this.engine === 'qwen3-asr') return this.recognizePcm16WithQwen(samples, sampleRate)
    return this.recognize(pcm16ToFloat32(samples), sampleRate)
  }

  private recognizeWithFunasr(samples: Float32Array, sampleRate = 16000): Promise<string> {
    if (!this.funasrWorker || !this.funasrWorkerReady) throw new Error('FunASR ONNX 识别器未初始化')
    const id = `req_${Date.now()}_${this.requestSeq += 1}`
    const dir = path.join(os.tmpdir(), 'voicenote-funasr')
    fs.mkdirSync(dir, { recursive: true })
    const audioPath = path.join(dir, `${id}.wav`)
    writeWav16k(audioPath, samples, sampleRate)

    return this.sendFunasrRequest(id, audioPath, sampleRate)
  }

  private recognizePcm16WithFunasr(samples: Int16Array, sampleRate = 16000): Promise<string> {
    if (!this.funasrWorker || !this.funasrWorkerReady) throw new Error('FunASR ONNX 识别器未初始化')
    const id = `req_${Date.now()}_${this.requestSeq += 1}`
    const dir = path.join(os.tmpdir(), 'voicenote-funasr')
    fs.mkdirSync(dir, { recursive: true })
    const audioPath = path.join(dir, `${id}.wav`)
    writeWavPcm16(audioPath, samples, sampleRate)

    return this.sendFunasrRequest(id, audioPath, sampleRate)
  }

  private sendFunasrRequest(id: string, audioPath: string, sampleRate: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const request = this.funasrRequests.get(id)
        if (!request) return
        this.funasrRequests.delete(id)
        try { fs.unlinkSync(audioPath) } catch { /* noop */ }
        reject(new Error('FunASR ONNX 识别超时'))
      }, 60000)

      this.funasrRequests.set(id, {
        audioPath,
        resolve: (text) => {
          clearTimeout(timeout)
          resolve(text)
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        }
      })

      try {
        this.funasrWorker?.stdin.write(JSON.stringify({
          id,
          audioPath,
          sampleRate,
          language: this.runtimeLanguage,
          useItn: this.runtimeUseItN
        }) + '\n')
      } catch (error) {
        this.funasrRequests.delete(id)
        try { fs.unlinkSync(audioPath) } catch { /* noop */ }
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private recognizeWithQwen(samples: Float32Array, sampleRate = 16000): Promise<string> {
    if (!this.qwenWorker || !this.qwenWorkerReady) throw new Error('Qwen3-ASR 识别器未初始化')
    const id = `qwen_${Date.now()}_${this.requestSeq += 1}`
    const dir = path.join(os.tmpdir(), 'voicenote-qwen3-asr')
    fs.mkdirSync(dir, { recursive: true })
    const audioPath = path.join(dir, `${id}.wav`)
    writeWav16k(audioPath, samples, sampleRate)

    return this.sendQwenRequest(id, { audioPath, sampleRate })
  }

  private recognizePcm16WithQwen(samples: Int16Array, sampleRate = 16000): Promise<string> {
    if (!this.qwenWorker || !this.qwenWorkerReady) throw new Error('Qwen3-ASR 识别器未初始化')
    const id = `qwen_${Date.now()}_${this.requestSeq += 1}`
    const pcm16Base64 = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64')
    return this.sendQwenRequest(id, { pcm16Base64, sampleRate })
  }

  private sendQwenRequest(id: string, payload: { audioPath?: string; pcm16Base64?: string; sampleRate: number }): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const request = this.qwenRequests.get(id)
        if (!request) return
        this.qwenRequests.delete(id)
        if (payload.audioPath) {
          try { fs.unlinkSync(payload.audioPath) } catch { /* noop */ }
        }
        reject(new Error('Qwen3-ASR 识别超时'))
      }, 180000)

      this.qwenRequests.set(id, {
        audioPath: payload.audioPath,
        resolve: (text) => {
          clearTimeout(timeout)
          resolve(text)
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        }
      })

      try {
        this.qwenWorker?.stdin.write(JSON.stringify({
          id,
          ...payload,
          language: this.runtimeLanguage,
          useItn: this.runtimeUseItN
        }) + '\n')
      } catch (error) {
        this.qwenRequests.delete(id)
        if (payload.audioPath) {
          try { fs.unlinkSync(payload.audioPath) } catch { /* noop */ }
        }
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private unloadFunasrWorker(): void {
    if (this.funasrWorker) {
      try { this.funasrWorker.kill() } catch { /* noop */ }
    }
    this.funasrWorker = null
    this.funasrWorkerReady = false
    for (const request of this.funasrRequests.values()) {
      if (request.audioPath) {
        try { fs.unlinkSync(request.audioPath) } catch { /* noop */ }
      }
      request.reject(new Error('FunASR worker 已关闭'))
    }
    this.funasrRequests.clear()
  }

  private unloadQwenWorker(): void {
    if (this.qwenWorker) {
      try { this.qwenWorker.kill() } catch { /* noop */ }
    }
    this.qwenWorker = null
    this.qwenWorkerReady = false
    for (const request of this.qwenRequests.values()) {
      if (request.audioPath) {
        try { fs.unlinkSync(request.audioPath) } catch { /* noop */ }
      }
      request.reject(new Error('Qwen3-ASR worker 已关闭'))
    }
    this.qwenRequests.clear()
  }

  cleanupText(raw: string): string {
    return raw
      .replace(/<\|[^>]+\|>/g, '')
      .replace(/\[[^\]]*SPEAKER[^\]]*\]/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([，。！？、；：,.!?;:])/g, '$1')
      .replace(/([（“‘])\s+/g, '$1')
      .replace(/\s+([）”’])/g, '$1')
      .trim()
  }
}
