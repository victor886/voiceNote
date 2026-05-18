import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
  systemPreferences
} from 'electron'
import * as path from 'node:path'
import * as fs from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import log from 'electron-log/main'
import { AppConfig, ModelCheckResult, RecognitionEngine, VoiceRecognitionService } from './VoiceRecognitionService'

const isDev = process.env.NODE_ENV === 'development'
const appDisplayName = 'voiceNote'
const modelRepoName = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17'

// 语音悬浮窗是非焦点/后台窗口；关闭 Chromium 后台节流，保证录音回调和计时稳定。
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')

function getProjectModelPath(): string {
  const appPathModel = path.join(app.getAppPath(), 'models', 'sensevoice-small', modelRepoName)
  if (isDev) return appPathModel

  const candidates = [
    path.join(process.resourcesPath, 'models', 'sensevoice-small', modelRepoName),
    appPathModel,
    path.join(process.cwd(), 'models', 'sensevoice-small', modelRepoName),
    path.join(path.dirname(app.getAppPath()), 'models', 'sensevoice-small', modelRepoName)
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

function getProjectFunasrModelPath(): string {
  const appPathModel = path.join(app.getAppPath(), 'models', 'sensevoice-onnx-custom', 'v1.0.0')
  if (isDev) return appPathModel

  const candidates = [
    path.join(process.resourcesPath, 'models', 'sensevoice-onnx-custom', 'v1.0.0'),
    appPathModel,
    path.join(process.cwd(), 'models', 'sensevoice-onnx-custom', 'v1.0.0'),
    path.join(path.dirname(app.getAppPath()), 'models', 'sensevoice-onnx-custom', 'v1.0.0')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

function getAppIconPath(): string {
  const candidates = [
    path.join(app.getAppPath(), 'assets', 'logo.png'),
    path.join(process.resourcesPath || '', 'assets', 'logo.png'),
    path.join(process.cwd(), 'assets', 'logo.png')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

function getDefaultConfig(): AppConfig {
  const sherpaModelPath = getProjectModelPath()
  const funasrModelPath = getProjectFunasrModelPath()
  return {
    engine: 'funasr-onnx',
    modelPath: funasrModelPath,
    sherpaModelPath,
    funasrModelPath,
    funasrQuantize: true,
    hotwordsPath: '',
    language: 'zh',
    useInverseTextNormalization: true,
    hotkeyLabel: '右 Option（长按）'
  }
}

function isUsableSenseVoiceModelDir(modelPath: string): boolean {
  if (!modelPath) return false
  const modelFile = fs.existsSync(path.join(modelPath, 'model.int8.onnx'))
  const tokensFile = fs.existsSync(path.join(modelPath, 'tokens.txt'))
  return modelFile && tokensFile
}

function isUsableFunasrModelDir(modelPath: string): boolean {
  if (!modelPath) return false
  const modelFile = fs.existsSync(path.join(modelPath, 'model_quant.onnx'))
  const supportFiles = ['config.yaml', 'am.mvn', 'chn_jpn_yue_eng_ko_spectok.bpe.model', 'tokens.json']
    .every((name) => fs.existsSync(path.join(modelPath, name)))
  return modelFile && supportFiles
}

const asr = new VoiceRecognitionService()

interface ForegroundAppTarget {
  bundleId?: string
  processName?: string
}

let foregroundAppAtSessionStart: ForegroundAppTarget | null = null

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function runAppleScript(lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = lines.flatMap((line) => ['-e', line])
    execFile('osascript', args, { timeout: 5000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message))
        return
      }
      resolve(stdout.trim())
    })
  })
}

async function getForegroundAppTarget(): Promise<ForegroundAppTarget | null> {
  if (process.platform !== 'darwin') return null
  try {
    const output = await runAppleScript([
      'tell application "System Events"',
      'set frontApp to first application process whose frontmost is true',
      'set appName to name of frontApp',
      'try',
      'set appBundle to bundle identifier of frontApp',
      'on error',
      'set appBundle to ""',
      'end try',
      'return appBundle & "␟" & appName',
      'end tell'
    ])
    const [bundleIdRaw, processNameRaw] = output.split('␟')
    const target = {
      bundleId: bundleIdRaw?.trim() || undefined,
      processName: processNameRaw?.trim() || undefined
    }
    if (!target.bundleId && !target.processName) return null
    return target
  } catch (error) {
    log.warn('[focus] failed to capture foreground app', error)
    return null
  }
}

async function restoreForegroundAppTarget(target: ForegroundAppTarget | null): Promise<boolean> {
  if (process.platform !== 'darwin' || !target) return true
  const escapedName = (target.processName || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  try {
    if (target.bundleId && !target.bundleId.includes('electron')) {
      await runAppleScript([`tell application id "${target.bundleId}" to activate`])
      await delay(160)
      return true
    }
  } catch (error) {
    log.warn('[focus] activate by bundle id failed', target, error)
  }

  try {
    if (escapedName) {
      await runAppleScript([`tell application "System Events" to set frontmost of process "${escapedName}" to true`])
      await delay(160)
      return true
    }
  } catch (error) {
    log.warn('[focus] activate by process name failed', target, error)
  }
  return false
}

let mainWindow: BrowserWindow | null = null
let voiceWindow: BrowserWindow | null = null
let hookStarted = false
let hookModule: any = null
let isRecording = false
let isAwaitingAudioFinish = false
let isStartingVoiceSession = false
let sessionStartedAt = 0
let voiceSessionSeq = 0
let audioChunks: Int16Array[] = []
let audioSampleCount = 0
let lastPartialAt = 0
let partialDecodeBusy = false
let lastPartialText = ''
let voiceSessionMode: 'paste' | 'note' = 'paste'
let downloadProcess: ReturnType<typeof spawn> | null = null
let clipboardRestoreTimer: NodeJS.Timeout | null = null
let hookRetryTimer: NodeJS.Timeout | null = null
let preloadTimer: NodeJS.Timeout | null = null
let voiceWindowReady = false
let voiceWindowReadyPromise: Promise<void> | null = null
let rightOptionDown = false
let lastRightOptionUpAt = 0
let isQuitting = false
const gotSingleInstanceLock = app.requestSingleInstanceLock()

log.initialize()
log.transports.file.level = 'info'
// Dev terminal may be closed with Ctrl+C while async logs are still flushing.
// Disable electron-log's console transport to avoid uncaught stdout EPIPE dialogs.
log.transports.console.level = process.env.VOICENOTE_E2E === '1' ? 'info' : false

if (!gotSingleInstanceLock) {
  isQuitting = true
  app.quit()
} else {
  app.on('second-instance', () => {
    // 避免重复 npm run dev / 双击 App 后出现多个主窗口和多个全局热键监听。
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      return
    }
    if (app.isReady()) createMainWindow()
  })
}

function getConfigFilePath(): string {
  return path.join(app.getPath('userData'), 'config.json')
}

function getNoteFilePath(): string {
  return path.join(app.getPath('userData'), 'notes', 'voiceNote.md')
}

function getDefaultNoteContent(): string {
  const date = new Date().toLocaleDateString('zh-CN')
  return `# ${date} 语音笔记

把光标放在这里，按住右 Option 直接听写。

`
}

function loadNoteFile(): { content: string; path: string; updatedAt: number } {
  const file = getNoteFilePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, getDefaultNoteContent(), 'utf8')
  }
  const stat = fs.statSync(file)
  return {
    content: fs.readFileSync(file, 'utf8'),
    path: file,
    updatedAt: stat.mtimeMs
  }
}

function saveNoteFile(content: string): { ok: boolean; path: string; savedAt: number } {
  const file = getNoteFilePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, file)
  return { ok: true, path: file, savedAt: Date.now() }
}

function readConfigPatch(): Partial<AppConfig> {
  try {
    const file = getConfigFilePath()
    if (!fs.existsSync(file)) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (error) {
    log.warn('[config] failed to read config, fallback to defaults', error)
    return {}
  }
}

function getConfig(): AppConfig {
  const patch = readConfigPatch()
  const defaults = getDefaultConfig()
  const config = { ...defaults, ...patch }
  config.engine = config.engine || defaults.engine
  config.sherpaModelPath = config.sherpaModelPath || defaults.sherpaModelPath
  config.funasrModelPath = config.funasrModelPath || defaults.funasrModelPath
  if (config.engine === 'funasr-onnx') config.funasrQuantize = true

  if (config.engine === 'funasr-onnx') {
    if (!isUsableFunasrModelDir(config.modelPath)) {
      const fallback = config.funasrModelPath || getProjectFunasrModelPath()
      if (fallback !== config.modelPath && isUsableFunasrModelDir(fallback)) {
        return { ...config, modelPath: fallback }
      }
    }
  } else if (!isUsableSenseVoiceModelDir(config.modelPath)) {
    const fallback = config.sherpaModelPath || getProjectModelPath()
    if (fallback !== config.modelPath && isUsableSenseVoiceModelDir(fallback)) {
      return { ...config, modelPath: fallback }
    }
  }
  return config
}

function saveConfig(patch: Partial<AppConfig>): AppConfig {
  const next = { ...getConfig(), ...patch }
  if (patch.engine && !patch.modelPath) {
    next.modelPath = patch.engine === 'funasr-onnx' ? next.funasrModelPath : next.sherpaModelPath
  }
  if (patch.modelPath) {
    if (next.engine === 'funasr-onnx') next.funasrModelPath = patch.modelPath
    else next.sherpaModelPath = patch.modelPath
  }
  if (next.engine === 'funasr-onnx') next.funasrQuantize = true
  const file = getConfigFilePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  asr.unload()
  scheduleRecognizerPreload('config-save', 500)
  return next
}

function rendererUrl(hash = ''): string {
  return `http://localhost:54321${hash}`
}

function loadRenderer(win: BrowserWindow, hash = ''): void {
  if (isDev) {
    win.loadURL(rendererUrl(hash))
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'), hash ? { hash: hash.replace(/^#/, '') } : undefined)
  }
}

function createMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    return
  }

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 920,
    minHeight: 640,
    title: appDisplayName,
    icon: getAppIconPath(),
    backgroundColor: '#fbfaf7',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })

  loadRenderer(mainWindow)
  if (process.env.VOICENOTE_E2E === '1') {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const info = await mainWindow?.webContents.executeJavaScript(`({
            text: document.body.innerText,
            innerHeight: window.innerHeight,
            bodyScrollHeight: document.body.scrollHeight,
            docScrollHeight: document.documentElement.scrollHeight,
            bodyOverflow: getComputedStyle(document.body).overflow,
            rootOverflow: getComputedStyle(document.documentElement).overflow
          })`)
          log.info('[e2e] main-window-text', String(info?.text || '').slice(0, 800).replace(/\s+/g, ' '))
          log.info('[e2e] main-window-layout', JSON.stringify({
            innerHeight: info?.innerHeight,
            bodyScrollHeight: info?.bodyScrollHeight,
            docScrollHeight: info?.docScrollHeight,
            bodyOverflow: info?.bodyOverflow,
            rootOverflow: info?.rootOverflow
          }))
        } catch (error) {
          log.error('[e2e] failed to inspect main window', error)
        }
      }, 1500)
    })
  }
  if (isDev && process.env.VOICENOTE_OPEN_DEVTOOLS === '1') {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }

  // macOS 习惯：点红色关闭按钮只隐藏设置页，App 继续留在 Dock，
  // 右 Option 全局语音输入仍可用；点击 Dock 图标可重新打开设置页。
  mainWindow.on('close', (event) => {
    if (process.platform === 'darwin' && !isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function positionVoiceWindow(): void {
  if (!voiceWindow) return
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay()
  const { x, y, width, height } = display.workArea
  const winWidth = Math.min(680, Math.max(420, Math.floor(width * 0.36)))
  const winHeight = 96
  voiceWindow.setBounds({
    width: winWidth,
    height: winHeight,
    x: Math.floor(x + (width - winWidth) / 2),
    y: Math.floor(y + height - winHeight - 8)
  })
}

function createVoiceWindow(): void {
  voiceWindowReady = false
  voiceWindowReadyPromise = null
  voiceWindow = new BrowserWindow({
    width: 640,
    height: 96,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  voiceWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  voiceWindow.setAlwaysOnTop(true, 'floating')
  voiceWindow.setFocusable(false)
  voiceWindow.setIgnoreMouseEvents(true)
  voiceWindow.on('focus', () => {
    // 理论上 focusable=false + showInactive() 已经不会抢焦点；
    // 这里再兜底一次，避免语音窗影响用户原 App 的光标。
    log.warn('[focus] voice overlay received focus unexpectedly; blurring')
    voiceWindow?.blur()
    voiceWindow?.setFocusable(false)
  })
  positionVoiceWindow()
  voiceWindowReadyPromise = new Promise((resolve) => {
    const finish = () => {
      voiceWindowReady = true
      resolve()
    }
    voiceWindow?.webContents.once('did-finish-load', finish)
    voiceWindow?.webContents.once('did-fail-load', (_event, _code, description) => {
      log.warn('[voice-window] failed to load overlay', description)
      finish()
    })
  })
  loadRenderer(voiceWindow, '#/voice')

  voiceWindow.on('closed', () => {
    voiceWindow = null
    voiceWindowReady = false
    voiceWindowReadyPromise = null
  })
}

async function ensureVoiceWindowReady(): Promise<void> {
  if (!voiceWindow || voiceWindow.isDestroyed()) createVoiceWindow()
  if (voiceWindowReady) return
  if (voiceWindowReadyPromise) {
    await Promise.race([voiceWindowReadyPromise, delay(1800)])
  }
}

function sendVoice(channel: string, payload?: unknown): void {
  if (voiceWindow && !voiceWindow.isDestroyed()) {
    voiceWindow.webContents.send(channel, payload)
  }
}

function sendMain(channel: string, payload?: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function sendNoteStatus(message: string, tone: 'info' | 'success' | 'error' = 'info'): void {
  sendMain('note:dictation-status', { message, tone })
}

function showVoiceWindow(): void {
  if (!voiceWindow || voiceWindow.isDestroyed()) createVoiceWindow()
  positionVoiceWindow()
  if (!voiceWindow || voiceWindow.isDestroyed()) return
  // 既要用户能看见底部识别条，又不能抢原 App 的文本光标：
  // macOS 下使用 floating 置顶层级 + focusable=false + showInactive()。
  voiceWindow.setAlwaysOnTop(true, 'floating')
  voiceWindow.setFocusable(false)
  voiceWindow.setIgnoreMouseEvents(true)
  voiceWindow.showInactive()
  voiceWindow.blur()
}

function hideVoiceWindow(): void {
  if (voiceWindow && !voiceWindow.isDestroyed()) voiceWindow.hide()
}

function getPermissionStatus() {
  const microphone = process.platform === 'darwin'
    ? systemPreferences.getMediaAccessStatus('microphone')
    : 'unknown'
  const accessibility = process.platform === 'darwin'
    ? systemPreferences.isTrustedAccessibilityClient(false)
    : true
  return { microphone, accessibility }
}

function getRecognizerRuntimeConfig(config = getConfig()) {
  return {
    engine: config.engine,
    modelPath: config.modelPath,
    language: config.language,
    useInverseTextNormalization: config.useInverseTextNormalization,
    // 微调模型包有大模型 model.onnx 和小模型 model_quant.onnx；
    // 演示版本固定走小模型，避免误加载 894MB 大模型。
    funasrQuantize: config.engine === 'funasr-onnx' ? true : config.funasrQuantize,
    hotwordsPath: config.hotwordsPath
  }
}

async function ensureRecognizerLoaded(): Promise<void> {
  const config = getConfig()
  const loadingMessage = config.engine === 'funasr-onnx' ? '正在加载 FunASR 量化小模型…' : '正在加载 SenseVoice int8 模型…'
  sendVoice('voice:status', { message: loadingMessage, tone: 'info' })
  if (voiceSessionMode === 'note') sendNoteStatus(loadingMessage, 'info')
  await asr.load(getRecognizerRuntimeConfig(config))
  sendVoice('voice:status', { message: '模型就绪，正在听写…', tone: 'success' })
  if (voiceSessionMode === 'note') sendNoteStatus('模型就绪，正在听写…', 'success')
}

async function preloadRecognizer(reason: string): Promise<void> {
  const config = getConfig()
  const checked = checkModel(config.modelPath, config.engine)
  if (!checked.ok) {
    log.warn('[asr] skip preload: model not ready', { reason, message: checked.message })
    return
  }
  const started = Date.now()
  log.info('[asr] preload started', { reason, engine: config.engine, modelPath: config.modelPath })
  try {
    await asr.load(getRecognizerRuntimeConfig(config))
    log.info('[asr] preload ready', { reason, engine: config.engine, elapsedMs: Date.now() - started })
  } catch (error) {
    log.warn('[asr] preload failed', { reason, error: error instanceof Error ? error.message : String(error) })
  }
}

function scheduleRecognizerPreload(reason: string, delayMs = 1200): void {
  if (process.env.VOICENOTE_E2E === '1' || process.env.VOICENOTE_SKIP_PRELOAD === '1') return
  if (preloadTimer) clearTimeout(preloadTimer)
  preloadTimer = setTimeout(() => {
    preloadTimer = null
    void preloadRecognizer(reason)
  }, delayMs)
}

function getStartupPreloadDelayMs(): number {
  const config = getConfig()
  // 演示默认模型是 FunASR 量化版：启动后尽早把 Python worker + ONNX Runtime 预热好。
  // 这样用户第一次按右 Option 时不需要临时加载 230MB 模型。
  return config.engine === 'funasr-onnx' ? 250 : 800
}

async function startVoiceSession(mode: 'paste' | 'note' = 'paste'): Promise<void> {
  if (isRecording || isAwaitingAudioFinish || isStartingVoiceSession) return
  const sessionId = voiceSessionSeq + 1
  voiceSessionSeq = sessionId
  isStartingVoiceSession = true
  voiceSessionMode = mode
  isRecording = true
  isAwaitingAudioFinish = false
  sessionStartedAt = Date.now()
  resetAudioBuffer()
  lastPartialAt = 0
  partialDecodeBusy = false
  lastPartialText = ''
  foregroundAppAtSessionStart = mode === 'paste' ? await getForegroundAppTarget() : null
  if (mode === 'paste') log.info('[focus] captured foreground app', foregroundAppAtSessionStart)
  else sendNoteStatus('正在听写…松开或点击“结束”后插入笔记', 'success')

  await ensureVoiceWindowReady()
  if (!isRecording || voiceSessionSeq !== sessionId) {
    isStartingVoiceSession = false
    return
  }
  showVoiceWindow()
  sendVoice('voice:begin', { startedAt: sessionStartedAt })
  isStartingVoiceSession = false
  log.info('[voice] session started')

  ensureRecognizerLoaded().catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    log.error('[asr] load failed', message)
    sendVoice('voice:status', { message, tone: 'error' })
  })
}

function getHotkeySessionMode(): 'paste' | 'note' {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused()) return 'paste'
  const url = mainWindow.webContents.getURL()
  if (url.includes('#/settings') || url.includes('#settings') || url.includes('#/voice') || url.includes('#voice')) {
    return 'paste'
  }
  return 'note'
}

async function stopVoiceSession(): Promise<void> {
  if (!isRecording) return
  if (isStartingVoiceSession) {
    isRecording = false
    isStartingVoiceSession = false
    isAwaitingAudioFinish = false
    voiceSessionSeq += 1
    resetAudioBuffer()
    foregroundAppAtSessionStart = null
    return
  }
  isRecording = false
  isAwaitingAudioFinish = true
  sendVoice('voice:end-request')
  sendVoice('voice:status', { message: '正在完成识别…', tone: 'info' })
  if (voiceSessionMode === 'note') sendNoteStatus('正在完成识别…', 'info')
  log.info('[voice] stop requested')
}

async function cancelVoiceSession(): Promise<boolean> {
  isRecording = false
  isStartingVoiceSession = false
  isAwaitingAudioFinish = false
  voiceSessionSeq += 1
  resetAudioBuffer()
  foregroundAppAtSessionStart = null
  if (voiceSessionMode === 'note') sendNoteStatus('已取消听写', 'info')
  voiceSessionMode = 'paste'
  sendVoice('voice:cancelled')
  setTimeout(hideVoiceWindow, 180)
  return true
}

function resetAudioBuffer(): void {
  audioChunks = []
  audioSampleCount = 0
}

function floatToPcm16(value: number): number {
  const clipped = Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0))
  return clipped < 0 ? Math.round(clipped * 32768) : Math.round(clipped * 32767)
}

function appendAudioSamples(samples: ArrayLike<number>): void {
  // 不再 audioSamples.push(...samples)：长时间讲话时大数组扩容和 spread 都会卡。
  // Renderer 直接传 16-bit PCM，主进程按 Int16Array chunk 保存，最终一次性合并。
  let chunk: Int16Array
  if (samples instanceof Int16Array) {
    chunk = samples
  } else {
    chunk = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i += 1) {
      const value = samples[i]
      chunk[i] = Math.abs(value) <= 1 ? floatToPcm16(value) : Math.max(-32768, Math.min(32767, Math.round(value || 0)))
    }
  }
  audioChunks.push(chunk)
  audioSampleCount += samples.length
}

function readWavPcm16(file: string): { samples: Int16Array; sampleRate: number } {
  const buffer = fs.readFileSync(file)
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`不是有效 WAV 文件：${file}`)
  }
  let offset = 12
  let channels = 1
  let sampleRate = 16000
  let bitsPerSample = 16
  let dataStart = -1
  let dataSize = 0
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    offset += 8
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(offset + 2)
      sampleRate = buffer.readUInt32LE(offset + 4)
      bitsPerSample = buffer.readUInt16LE(offset + 14)
    } else if (id === 'data') {
      dataStart = offset
      dataSize = size
      break
    }
    offset += size + (size % 2)
  }
  if (dataStart < 0 || bitsPerSample !== 16) throw new Error(`只支持 16-bit PCM WAV：${file}`)
  const raw = new Int16Array(dataSize / 2)
  for (let i = 0; i < raw.length; i += 1) raw[i] = buffer.readInt16LE(dataStart + i * 2)
  if (channels <= 1) return { samples: raw, sampleRate }
  const mono = new Int16Array(Math.floor(raw.length / channels))
  for (let i = 0; i < mono.length; i += 1) {
    let sum = 0
    for (let ch = 0; ch < channels; ch += 1) sum += raw[i * channels + ch] || 0
    mono[i] = Math.max(-32768, Math.min(32767, Math.round(sum / channels)))
  }
  return { samples: mono, sampleRate }
}

function samplesToPcm16FromChunks(applyGain = false): Int16Array {
  const out = new Int16Array(audioSampleCount)
  let offset = 0
  let peak = 0
  for (const chunk of audioChunks) {
    out.set(chunk, offset)
    if (applyGain) {
      for (let i = 0; i < chunk.length; i += 1) {
        const abs = Math.abs(chunk[i])
        if (abs > peak) peak = abs
      }
    }
    offset += chunk.length
  }
  if (applyGain && peak > 0 && peak < 22000) {
    const gain = Math.min(16, 26213 / peak)
    if (gain > 1.05) {
      for (let i = 0; i < out.length; i += 1) {
        const amplified = Math.round(out[i] * gain)
        out[i] = Math.max(-32768, Math.min(32767, amplified))
      }
      log.info('[audio] gain applied', { peak, gain: Number(gain.toFixed(2)), samples: out.length })
    }
  }
  return out
}

function pcm16ToFloat32(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] / (samples[i] < 0 ? 32768 : 32767)
  return out
}

async function decodePartial(): Promise<void> {
  if (!isRecording || partialDecodeBusy || audioSampleCount < 16000 * 0.6) return
  // 微调版 FunASR ONNX 是离线 Python 推理，加载后最终识别即可；
  // 录音过程不做累计音频反复推理，避免卡顿。
  if (getConfig().engine === 'funasr-onnx') return
  const now = Date.now()
  if (now - lastPartialAt < 1300) return
  lastPartialAt = now
  partialDecodeBusy = true
  const snapshot = pcm16ToFloat32(samplesToPcm16FromChunks(false))
  try {
    await ensureRecognizerLoaded()
    const text = await asr.recognize(snapshot, 16000)
    if (text && text !== lastPartialText) {
      lastPartialText = text
      sendVoice('voice:partial', { text, elapsedMs: Date.now() - sessionStartedAt })
    }
  } catch (error) {
    sendVoice('voice:status', { message: error instanceof Error ? error.message : String(error), tone: 'error' })
  } finally {
    partialDecodeBusy = false
  }
}

async function finishRecognitionAndInsert(): Promise<void> {
  isAwaitingAudioFinish = false
  const elapsedMs = Date.now() - sessionStartedAt
  const sampleCount = audioSampleCount
  let text = ''
  let inserted = false
  let shouldHoldOverlay = false

  try {
    if (sampleCount < 16000 * 0.18) {
      sendVoice('voice:status', { message: '录音太短，已取消', tone: 'info' })
      if (voiceSessionMode === 'note') sendNoteStatus('录音太短，已取消', 'info')
    } else {
      await ensureRecognizerLoaded()
      text = await asr.recognizePcm16(samplesToPcm16FromChunks(true), 16000)
      if (!text) text = lastPartialText
      if (text) {
        sendVoice('voice:final', { text, elapsedMs, inserted: false })
        if (voiceSessionMode === 'note') {
          sendMain('note:dictation-final', { text, elapsedMs })
          sendNoteStatus('已插入语音内容', 'success')
          inserted = true
        } else {
          inserted = await insertTextAtCursor(text)
        }
      } else {
        sendVoice('voice:status', { message: '没有识别到有效语音', tone: 'info' })
        if (voiceSessionMode === 'note') sendNoteStatus('没有识别到有效语音', 'info')
        shouldHoldOverlay = true
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.error('[asr] final failed', message)
    sendVoice('voice:status', { message, tone: 'error' })
    if (voiceSessionMode === 'note') sendNoteStatus(message, 'error')
    shouldHoldOverlay = true
  } finally {
    if (text) sendVoice('voice:final', { text, elapsedMs, inserted })
    voiceSessionMode = 'paste'
    setTimeout(() => {
      hideVoiceWindow()
      resetAudioBuffer()
    }, text ? 980 : shouldHoldOverlay ? 5200 : 2200)
  }
}

async function insertTextAtCursor(text: string): Promise<boolean> {
  if (!text.trim()) return false
  const previousText = clipboard.readText()
  const target = foregroundAppAtSessionStart
  try {
    if (clipboardRestoreTimer) clearTimeout(clipboardRestoreTimer)

    // 最稳的上屏路径：粘贴前先隐藏语音浮窗，确保没有本 App 窗口参与焦点/层级竞争。
    // 浮窗本身也配置为 alwaysOnTop=false、focusable=false、showInactive()，这里是最后一道保险。
    hideVoiceWindow()

    // 关键：先把焦点切回右 Option 按下瞬间的前台 App，再粘贴。
    // 这样即使 Electron 设置页/悬浮层短暂抢过焦点，也尽量回到用户原始光标所在应用。
    await restoreForegroundAppTarget(target)
    await delay(80)

    clipboard.writeText(text)
    await delay(30)

    // Prefer System Events on macOS after explicit app activation. It is more deterministic
    // for "paste into the original cursor" than sending a low-level key event immediately.
    if (process.platform === 'darwin') {
      await runAppleScript(['tell application "System Events" to keystroke "v" using command down'])
    } else if (hookModule?.uIOhook && hookModule?.UiohookKey) {
      hookModule.uIOhook.keyTap(hookModule.UiohookKey.V, [hookModule.UiohookKey.Meta])
    }

    clipboardRestoreTimer = setTimeout(() => {
      try { clipboard.writeText(previousText) } catch { /* noop */ }
    }, 1200)
    foregroundAppAtSessionStart = null
    return true
  } catch (error) {
    log.error('[insert] failed', { error, target })
    // Fallback: if AppleScript paste failed but uiohook is available, try once more.
    try {
      clipboard.writeText(text)
      await delay(80)
      if (hookModule?.uIOhook && hookModule?.UiohookKey) {
        hookModule.uIOhook.keyTap(hookModule.UiohookKey.V, [hookModule.UiohookKey.Meta])
        foregroundAppAtSessionStart = null
        return true
      }
    } catch (fallbackError) {
      log.error('[insert] fallback failed', fallbackError)
    }
    return false
  }
}

function scheduleHookRetry(): void {
  if (hookRetryTimer) return
  hookRetryTimer = setInterval(() => {
    if (hookStarted) {
      if (hookRetryTimer) clearInterval(hookRetryTimer)
      hookRetryTimer = null
      return
    }
    if (process.platform !== 'darwin' || systemPreferences.isTrustedAccessibilityClient(false)) {
      log.info('[hotkey] retrying uiohook registration')
      registerRightOptionHook(false)
    }
  }, 5000)
}

function registerRightOptionHook(showPrompt = true): void {
  if (hookStarted) return
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    hookModule = require('uiohook-napi')
    const { uIOhook, UiohookKey } = hookModule
    const rightOption = UiohookKey.AltRight

    uIOhook.removeAllListeners?.('keydown')
    uIOhook.removeAllListeners?.('keyup')
    uIOhook.on('keydown', (event: { keycode: number }) => {
      if (event.keycode !== rightOption) return
      if (rightOptionDown) return
      if (Date.now() - lastRightOptionUpAt < 180) return
      rightOptionDown = true
      startVoiceSession(getHotkeySessionMode()).catch((err) => log.error(err))
    })
    uIOhook.on('keyup', (event: { keycode: number }) => {
      if (event.keycode !== rightOption) return
      if (!rightOptionDown && !isRecording) return
      rightOptionDown = false
      lastRightOptionUpAt = Date.now()
      stopVoiceSession().catch((err) => log.error(err))
    })
    uIOhook.start()
    hookStarted = true
    if (hookRetryTimer) {
      clearInterval(hookRetryTimer)
      hookRetryTimer = null
    }
    log.info('[hotkey] uiohook started: Right Option')
  } catch (error) {
    hookStarted = false
    rightOptionDown = false
    log.error('[hotkey] uiohook failed', error)
    if (process.platform === 'darwin' && showPrompt) {
      systemPreferences.isTrustedAccessibilityClient(true)
    }
    scheduleHookRetry()
    if (showPrompt) {
      dialog.showMessageBox({
        type: 'warning',
        title: '右 Option 快捷键待授权',
        message: 'voiceNote 已启动，但全局右 Option 监听需要 macOS“辅助功能”权限。请在系统设置中给 Electron / voiceNote 勾选权限，然后重启应用或等待自动重试。',
        detail: error instanceof Error ? error.message : String(error)
      }).catch(() => undefined)
    }
  }
}

function checkModel(modelPath?: string, engine?: RecognitionEngine): ModelCheckResult {
  const config = getConfig()
  const selectedEngine = engine || config.engine
  return asr.checkModel(modelPath || config.modelPath, selectedEngine, { funasrQuantize: selectedEngine === 'funasr-onnx' ? true : config.funasrQuantize })
}

function startModelDownload(): { ok: boolean; message: string } {
  if (downloadProcess) return { ok: false, message: '模型下载已在进行中' }
  const config = getConfig()
  const isFunasr = config.engine === 'funasr-onnx'
  const script = path.join(app.getAppPath(), 'scripts', isFunasr ? 'download-funasr-onnx-model.sh' : 'download-sensevoice-small.sh')
  if (!fs.existsSync(script)) return { ok: false, message: `下载脚本不存在：${script}` }

  sendMain('model:download-log', { line: isFunasr ? '开始下载微调 FunASR ONNX 模型…' : '开始下载 sherpa-onnx SenseVoice Small 模型…' })
  downloadProcess = spawn('bash', [script], {
    cwd: app.getAppPath(),
    env: {
      ...process.env,
      VOICENOTE_MODEL_DIR: path.join(app.getAppPath(), 'models', 'sensevoice-small', modelRepoName),
      VOICENOTE_FUNASR_MODEL_DIR: path.join(app.getAppPath(), 'models', 'sensevoice-onnx-custom', 'v1.0.0')
    }
  })

  const push = (buf: Buffer) => {
    for (const line of buf.toString('utf8').split(/\r?\n/).filter(Boolean)) {
      sendMain('model:download-log', { line })
    }
  }
  downloadProcess.stdout?.on('data', push)
  downloadProcess.stderr?.on('data', push)
  downloadProcess.on('close', (code) => {
    const ok = code === 0
    downloadProcess = null
      const defaultPath = isFunasr
      ? path.join(app.getAppPath(), 'models', 'sensevoice-onnx-custom', 'v1.0.0')
      : path.join(app.getAppPath(), 'models', 'sensevoice-small', modelRepoName)
    if (ok) saveConfig(isFunasr
      ? { engine: 'funasr-onnx', modelPath: defaultPath, funasrModelPath: defaultPath, funasrQuantize: true }
      : { engine: 'sherpa', modelPath: defaultPath, sherpaModelPath: defaultPath, funasrQuantize: true })
    sendMain('model:download-log', {
      line: ok ? '模型下载完成，可以开始使用。' : `模型下载失败，退出码：${code}`,
      done: true,
      ok
    })
  })
  return { ok: true, message: '已启动下载任务' }
}

ipcMain.handle('config:get', () => getConfig())
ipcMain.handle('config:save', (_event, config: Partial<AppConfig>) => saveConfig(config))
ipcMain.handle('model:check', (_event, modelPath?: string, engine?: RecognitionEngine) => checkModel(modelPath, engine))
ipcMain.handle('model:choose-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined as any, {
    title: '选择 SenseVoice Small 模型目录',
    properties: ['openDirectory']
  })
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
})
ipcMain.handle('model:open-directory', async (_event, modelPath?: string) => {
  const dir = modelPath || getConfig().modelPath
  if (!dir) return false
  await shell.openPath(dir)
  return true
})
ipcMain.handle('model:download', () => startModelDownload())
ipcMain.handle('note:load', () => loadNoteFile())
ipcMain.handle('note:save', (_event, content: string) => saveNoteFile(typeof content === 'string' ? content : ''))
ipcMain.handle('note:reveal', async () => {
  const file = getNoteFilePath()
  if (!fs.existsSync(file)) saveNoteFile(getDefaultNoteContent())
  shell.showItemInFolder(file)
  return true
})
ipcMain.handle('asr:reload', async () => {
  try {
    asr.unload()
    await ensureRecognizerLoaded()
    return { ok: true, message: '模型已加载' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
})
ipcMain.handle('asr:self-test', async () => {
  const started = Date.now()
  try {
    const config = getConfig()
    await asr.load(getRecognizerRuntimeConfig(config))
    const wavCandidates = [
      path.join(config.modelPath, 'test_wavs', 'zh.wav'),
      path.join(config.modelPath, 'test_wavs', '0.wav'),
      path.join(getProjectModelPath(), 'test_wavs', 'zh.wav')
    ]
    const wav = wavCandidates.find((item) => fs.existsSync(item))
    if (!wav) return { ok: true, text: '', elapsedMs: Date.now() - started, message: '模型已加载；未找到自检音频，可直接按右 Option 实测麦克风。' }
    const wave = readWavPcm16(wav)
    const text = await asr.recognizePcm16(wave.samples, wave.sampleRate)
    return { ok: true, text, elapsedMs: Date.now() - started, message: '自检完成' }
  } catch (error) {
    return { ok: false, text: '', elapsedMs: Date.now() - started, message: error instanceof Error ? error.message : String(error) }
  }
})
ipcMain.handle('permissions:status', () => getPermissionStatus())
ipcMain.handle('permissions:request-accessibility', () => {
  if (process.platform !== 'darwin') return true
  return systemPreferences.isTrustedAccessibilityClient(true)
})
ipcMain.handle('voice:demo', async () => {
  showVoiceWindow()
  sendVoice('voice:begin', { startedAt: Date.now() })
  sendVoice('voice:partial', { text: '按住右 Option 开始语音输入，松开后自动上屏。', elapsedMs: 0 })
  setTimeout(() => sendVoice('voice:final', { text: '已完成', elapsedMs: 900, inserted: false }), 900)
  setTimeout(hideVoiceWindow, 1900)
  return true
})
ipcMain.handle('voice:start-note', async () => {
  if (isRecording || isAwaitingAudioFinish) {
    return { ok: false, message: isAwaitingAudioFinish ? '上一段语音还在识别，请稍等' : '正在听写' }
  }
  try {
    await startVoiceSession('note')
    return { ok: true, message: '正在听写' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    sendNoteStatus(message, 'error')
    return { ok: false, message }
  }
})
ipcMain.handle('voice:stop-note', async () => {
  try {
    await stopVoiceSession()
    return { ok: true, message: '正在识别' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    sendNoteStatus(message, 'error')
    return { ok: false, message }
  }
})
ipcMain.handle('voice:cancel', () => cancelVoiceSession())
ipcMain.handle('voice:hide', () => {
  hideVoiceWindow()
  return true
})

ipcMain.on('voice:capture-ready', () => sendVoice('voice:status', { message: '麦克风已开启，正在听写…', tone: 'success' }))
ipcMain.on('voice:capture-failed', (_event, message: string) => {
  log.error('[voice] capture failed', message)
  sendVoice('voice:status', { message, tone: 'error' })
})
ipcMain.on('voice:audio-chunk', (_event, payload: { samples?: ArrayLike<number>; sampleRate?: number }) => {
  if (!isRecording || !payload?.samples?.length) return
  // Renderer already resamples to 16 kHz. Keep sampleRate in payload for future extension.
  appendAudioSamples(payload.samples)
  void decodePartial()
})
ipcMain.on('voice:audio-finished', () => {
  if (!isAwaitingAudioFinish) return
  void finishRecognitionAndInsert()
})

if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    app.setName(appDisplayName)

    if (process.platform === 'darwin') {
      const icon = nativeImage.createFromPath(getAppIconPath())
      if (!icon.isEmpty()) app.dock?.setIcon(icon)
      app.dock?.show()
    }

    createMainWindow()
    createVoiceWindow()
    registerRightOptionHook()
    scheduleRecognizerPreload('startup', getStartupPreloadDelayMs())

    if (process.platform === 'darwin') {
      systemPreferences.askForMediaAccess('microphone').catch(() => false)
    }

    app.on('activate', () => {
      createMainWindow()
      if (!voiceWindow || voiceWindow.isDestroyed()) createVoiceWindow()
    })
  })
}

app.on('before-quit', () => {
  isQuitting = true
  try {
    if (hookModule?.uIOhook) hookModule.uIOhook.stop()
  } catch { /* noop */ }
  if (hookRetryTimer) clearInterval(hookRetryTimer)
  if (preloadTimer) clearTimeout(preloadTimer)
  if (downloadProcess) downloadProcess.kill()
  asr.unload()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
