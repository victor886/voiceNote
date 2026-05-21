import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  protocol,
  screen,
  shell,
  systemPreferences
} from 'electron'
import * as path from 'node:path'
import * as fs from 'node:fs'
import * as zlib from 'node:zlib'
import { execFile, spawn } from 'node:child_process'
import log from 'electron-log/main'
import { AppConfig, ModelCheckResult, RecognitionEngine, VoiceRecognitionService } from './VoiceRecognitionService'

const isDev = process.env.NODE_ENV === 'development'
const appDisplayName = 'voiceNote'
const modelRepoName = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17'

// 语音悬浮窗是非焦点/后台窗口；关闭 Chromium 后台节流，保证录音回调和计时稳定。
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
protocol.registerSchemesAsPrivileged([{
  scheme: 'voicenote-history',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
}])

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

function getProjectQwenAsrModelPath(): string {
  const appPathModel = path.join(app.getAppPath(), 'models', 'qwen3-asr', 'Qwen3-ASR-0.6B')
  if (isDev) return appPathModel

  const candidates = [
    path.join(process.resourcesPath, 'models', 'qwen3-asr', 'Qwen3-ASR-0.6B'),
    appPathModel,
    path.join(process.cwd(), 'models', 'qwen3-asr', 'Qwen3-ASR-0.6B'),
    path.join(path.dirname(app.getAppPath()), 'models', 'qwen3-asr', 'Qwen3-ASR-0.6B')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

function getAppIconCandidates(): string[] {
  return [
    path.join(app.getAppPath(), 'assets', 'app-icon.png'),
    path.join(app.getAppPath(), 'assets', 'logo.png'),
    path.join(process.resourcesPath || '', 'assets', 'app-icon.png'),
    path.join(process.resourcesPath || '', 'assets', 'logo.png'),
    path.join(process.cwd(), 'assets', 'app-icon.png'),
    path.join(process.cwd(), 'assets', 'logo.png'),
    path.join(app.getAppPath(), 'assets', 'icon.icns'),
    path.join(process.resourcesPath || '', 'assets', 'icon.icns'),
    path.join(process.cwd(), 'assets', 'icon.icns')
  ]
}

function getAppIconPath(): string {
  const candidates = getAppIconCandidates()
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

let cachedAppIcon: Electron.NativeImage | null = null
let cachedAppIconPath = ''
let lastAppIconApplyAt = 0

function getCachedAppIcon(): { icon: Electron.NativeImage; iconPath: string } | null {
  if (cachedAppIcon && !cachedAppIcon.isEmpty()) {
    return { icon: cachedAppIcon, iconPath: cachedAppIconPath }
  }

  let iconPath = ''
  let icon: Electron.NativeImage = nativeImage.createEmpty()
  for (const candidate of getAppIconCandidates()) {
    if (!fs.existsSync(candidate)) continue
    const loaded = nativeImage.createFromPath(candidate)
    if (loaded.isEmpty()) {
      log.warn('[app-icon] failed to load candidate', candidate)
      continue
    }
    iconPath = candidate
    icon = loaded
    break
  }
  if (icon.isEmpty()) return null
  cachedAppIcon = icon
  cachedAppIconPath = iconPath
  return { icon, iconPath }
}

function applyAppIcon(force = false): void {
  const now = Date.now()
  // app.dock.show()/setIcon 在 macOS 上偶尔会触发 Dock/窗口层级重算；
  // 按 Option 显示浮层时不要反复调用，启动阶段需要时再强制应用。
  if (!force && now - lastAppIconApplyAt < 3000) return
  const loaded = getCachedAppIcon()
  if (!loaded) return
  const { icon, iconPath } = loaded
  if (process.platform === 'darwin') {
    // 保持应用为普通 Dock 应用，避免语音浮层创建/显示时 Dock 图标被系统隐藏。
    app.setActivationPolicy('regular')
    void app.dock?.show().catch((error) => log.warn('[app-icon] failed to show dock icon', error))
    app.dock?.setIcon(icon)
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setIcon(icon)
  }
  lastAppIconApplyAt = now
  // 语音识别窗口只是无焦点透明浮层，不应拥有/覆盖窗口图标；
  // 只给 Dock 和主笔记窗口设置 app 图标，避免按右 Option 时 Dock 图标变化。
  log.info('[app-icon] applied', iconPath)
}

function getDefaultConfig(): AppConfig {
  const sherpaModelPath = getProjectModelPath()
  const funasrModelPath = getProjectFunasrModelPath()
  const qwenAsrModelPath = getProjectQwenAsrModelPath()
  const workspacePath = getDefaultWorkspacePath()
  const historyPath = getDefaultHistoryPath()
  return {
    engine: 'qwen3-asr',
    modelPath: qwenAsrModelPath,
    sherpaModelPath,
    funasrModelPath,
    qwenAsrModelPath,
    workspacePath,
    currentNotePath: getDefaultNoteFilePath(workspacePath),
    historyPath,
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

function isUsableQwenAsrModelDir(modelPath: string): boolean {
  if (!modelPath) return false
  try {
    const hasConfig = fs.existsSync(path.join(modelPath, 'config.json'))
    const hasWeights = fs.readdirSync(modelPath).some((name) => (
      name.endsWith('.safetensors') ||
      name === 'pytorch_model.bin' ||
      /^pytorch_model-\d+-of-\d+\.bin$/.test(name)
    ))
    return hasConfig && hasWeights
  } catch {
    return false
  }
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
let voiceWindowDisplayArmed = false
let voiceWindowShownForSession = false
let voiceWindowBoundsKey = ''
let rightOptionDown = false
let lastRightOptionUpAt = 0
let hotkeyStartTimer: NodeJS.Timeout | null = null
let hotkeyStopTimer: NodeJS.Timeout | null = null
let hotkeyReadyAt = 0
let micPrewarmInFlight = false
let isQuitting = false
let voiceHistoryAudioProtocolRegistered = false
const gotSingleInstanceLock = app.requestSingleInstanceLock()
// 右 Option 长按启动：保留一点防误触，但尽量短，手感更跟手。
const hotkeyHoldDelayMs = 160
const hotkeyStartupGraceMs = 700
const hotkeyRetriggerGuardMs = 220
const hotkeyStopDebounceMs = 140
const voiceWindowMinSamplesBeforeShow = 1600
const voiceWindowOffscreenBounds = { width: 1, height: 1, x: -10000, y: -10000 }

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

type NoteTreeItemType = 'file' | 'directory'

interface NoteTreeItem {
  name: string
  path: string
  type: NoteTreeItemType
  updatedAt?: number
  children?: NoteTreeItem[]
}

interface NoteFilePayload {
  content: string
  path: string
  updatedAt: number
  workspacePath: string
  tree: NoteTreeItem[]
}

interface VoiceHistoryRecord {
  id: string
  createdAt: string
  language: string
  emotion?: string
  event?: string
  engine: RecognitionEngine
  text: string
  wavPath: string
  textPath: string
  metaPath: string
  sampleRate: number
  durationMs: number
  elapsedMs: number
  mode: 'paste' | 'note'
  inserted: boolean
  notePath?: string
  updatedAt?: string
  audioUrl?: string
}

interface VoiceHistoryRecordPatch {
  text?: string
  language?: string
  emotion?: string
}

interface VoiceHistoryExportResult {
  ok: boolean
  packagePath: string
  zipPath?: string
  count: number
  files: string[]
  message: string
}

interface VoiceHistoryAudioResult {
  id: string
  mime: string
  dataUrl: string
}

interface NoteSearchResult {
  path: string
  name: string
  directory: string
  count: number
  snippets: string[]
}

function getDefaultWorkspacePath(): string {
  return path.join(app.getPath('userData'), 'notes')
}

function getDefaultHistoryPath(): string {
  return path.join(app.getPath('userData'), 'voice-history')
}

function resolveSafePath(target: string): string {
  return path.resolve(target).normalize()
}

function isPathInside(parent: string, target: string): boolean {
  const root = resolveSafePath(parent)
  const resolved = resolveSafePath(target)
  const relative = path.relative(root, resolved)
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative))
}

function ensureMarkdownFileName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, '').trim() || '未命名.md'
  return cleaned.toLowerCase().endsWith('.md') ? cleaned : `${cleaned}.md`
}

function ensureDirectoryName(name: string): string {
  return name.replace(/[\\/]/g, '').trim() || '新建文件夹'
}

function uniquePath(parentDir: string, preferredName: string): string {
  const parsed = path.parse(preferredName)
  let candidate = path.join(parentDir, preferredName)
  let index = 2
  while (fs.existsSync(candidate)) {
    candidate = path.join(parentDir, `${parsed.name} ${index}${parsed.ext}`)
    index += 1
  }
  return candidate
}

function ensureWorkspaceDir(workspacePath?: string): string {
  const workspace = resolveSafePath(workspacePath || getDefaultWorkspacePath())
  fs.mkdirSync(workspace, { recursive: true })
  return workspace
}

function ensureHistoryDir(historyPath?: string): string {
  const dir = resolveSafePath(historyPath || getDefaultHistoryPath())
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function getDefaultNoteFilePath(workspacePath?: string): string {
  return path.join(ensureWorkspaceDir(workspacePath), 'voiceNote.md')
}

function getNoteFilePath(config = getConfig()): string {
  const workspace = ensureWorkspaceDir(config.workspacePath)
  const configuredPath = config.currentNotePath ? resolveSafePath(config.currentNotePath) : ''
  if (configuredPath && isPathInside(workspace, configuredPath) && configuredPath.toLowerCase().endsWith('.md')) {
    return configuredPath
  }
  return getDefaultNoteFilePath(workspace)
}

function getDefaultNoteContent(): string {
  const date = new Date().toLocaleDateString('zh-CN')
  return `# ${date} 语音笔记\n\n`
}

function buildNoteTree(rootDir: string, depth = 0, state = { count: 0 }): NoteTreeItem[] {
  if (depth > 6 || state.count > 600) return []
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return []
  }

  return entries
    .filter((entry) => {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') return false
      return entry.isDirectory() || (entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    })
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name, 'zh-CN')
    })
    .map((entry) => {
      state.count += 1
      const itemPath = path.join(rootDir, entry.name)
      if (entry.isDirectory()) {
        return {
          name: entry.name,
          path: itemPath,
          type: 'directory' as const,
          children: buildNoteTree(itemPath, depth + 1, state)
        }
      }
      const stat = fs.statSync(itemPath)
      return {
        name: entry.name,
        path: itemPath,
        type: 'file' as const,
        updatedAt: stat.mtimeMs
      }
    })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function searchNoteFiles(query: string, rootPath?: string): { query: string; rootPath: string; results: NoteSearchResult[] } {
  const keyword = query.trim()
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const requestedRoot = rootPath ? resolveSafePath(rootPath) : workspacePath
  const searchRoot = isPathInside(workspacePath, requestedRoot) && fs.existsSync(requestedRoot)
    ? (fs.statSync(requestedRoot).isDirectory() ? requestedRoot : path.dirname(requestedRoot))
    : workspacePath

  if (!keyword) return { query: keyword, rootPath: searchRoot, results: [] }

  const results: NoteSearchResult[] = []
  const matcher = new RegExp(escapeRegExp(keyword), 'gi')
  const maxFiles = 500
  let visited = 0

  const visit = (dir: string) => {
    if (visited > maxFiles) return
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited > maxFiles) return
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const itemPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(itemPath)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
      visited += 1
      let content = ''
      try {
        const stat = fs.statSync(itemPath)
        if (stat.size > 2 * 1024 * 1024) continue
        content = fs.readFileSync(itemPath, 'utf8')
      } catch {
        continue
      }
      matcher.lastIndex = 0
      const matches = Array.from(content.matchAll(matcher))
      if (!matches.length) continue
      const snippets = matches.slice(0, 3).map((match) => {
        const index = match.index ?? 0
        const start = Math.max(0, index - 34)
        const end = Math.min(content.length, index + keyword.length + 58)
        return `${start > 0 ? '…' : ''}${content.slice(start, end).replace(/\s+/g, ' ').trim()}${end < content.length ? '…' : ''}`
      })
      results.push({
        path: itemPath,
        name: entry.name,
        directory: path.relative(workspacePath, path.dirname(itemPath)) || '/',
        count: matches.length,
        snippets
      })
    }
  }

  visit(searchRoot)
  results.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
  return { query: keyword, rootPath: searchRoot, results }
}

function getNoteWorkspacePayload(config = getConfig()): { workspacePath: string; currentNotePath: string; tree: NoteTreeItem[] } {
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const currentNotePath = getNoteFilePath(config)
  return {
    workspacePath,
    currentNotePath,
    tree: buildNoteTree(workspacePath)
  }
}

function loadNoteFile(filePath?: string): NoteFilePayload {
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const requested = filePath ? resolveSafePath(filePath) : getNoteFilePath(config)
  if (!isPathInside(workspacePath, requested) || !requested.toLowerCase().endsWith('.md')) {
    throw new Error('只能打开当前工作目录内的 Markdown 文件')
  }
  const file = requested
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, getDefaultNoteContent(), 'utf8')
  }
  persistConfigPatch({ currentNotePath: file }, false)
  const stat = fs.statSync(file)
  return {
    content: fs.readFileSync(file, 'utf8'),
    path: file,
    updatedAt: stat.mtimeMs,
    workspacePath,
    tree: buildNoteTree(workspacePath)
  }
}

function saveNoteFile(content: string, filePath?: string): { ok: boolean; path: string; savedAt: number; tree: NoteTreeItem[] } {
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const requested = filePath ? resolveSafePath(filePath) : getNoteFilePath(config)
  if (!isPathInside(workspacePath, requested) || !requested.toLowerCase().endsWith('.md')) {
    throw new Error('只能保存当前工作目录内的 Markdown 文件')
  }
  const file = requested
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, file)
  persistConfigPatch({ currentNotePath: file }, false)
  return { ok: true, path: file, savedAt: Date.now(), tree: buildNoteTree(workspacePath) }
}

function createNoteFile(parentDir: string | undefined, name: string): NoteFilePayload {
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const parent = parentDir && isPathInside(workspacePath, parentDir) ? resolveSafePath(parentDir) : workspacePath
  const stat = fs.existsSync(parent) ? fs.statSync(parent) : null
  const baseDir = stat?.isDirectory() ? parent : path.dirname(parent)
  if (!isPathInside(workspacePath, baseDir)) throw new Error('只能在当前工作目录内新建文件')
  fs.mkdirSync(baseDir, { recursive: true })
  const file = uniquePath(baseDir, ensureMarkdownFileName(name))
  fs.writeFileSync(file, getDefaultNoteContent(), 'utf8')
  persistConfigPatch({ currentNotePath: file }, false)
  return loadNoteFile(file)
}

function createNoteDirectory(parentDir: string | undefined, name: string): { ok: boolean; path: string; tree: NoteTreeItem[] } {
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const parent = parentDir && isPathInside(workspacePath, parentDir) ? resolveSafePath(parentDir) : workspacePath
  const stat = fs.existsSync(parent) ? fs.statSync(parent) : null
  const baseDir = stat?.isDirectory() ? parent : path.dirname(parent)
  if (!isPathInside(workspacePath, baseDir)) throw new Error('只能在当前工作目录内新建目录')
  const dir = uniquePath(baseDir, ensureDirectoryName(name))
  fs.mkdirSync(dir, { recursive: true })
  return { ok: true, path: dir, tree: buildNoteTree(workspacePath) }
}

function renameNoteEntry(targetPath: string, nextName: string): { ok: boolean; path: string; tree: NoteTreeItem[]; currentNotePath: string } {
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const target = resolveSafePath(targetPath)
  if (!isPathInside(workspacePath, target) || target === workspacePath || !fs.existsSync(target)) {
    throw new Error('只能重命名当前工作目录内的文件或目录')
  }
  const stat = fs.statSync(target)
  const safeName = stat.isDirectory() ? ensureDirectoryName(nextName) : ensureMarkdownFileName(nextName)
  const nextPath = uniquePath(path.dirname(target), safeName)
  fs.renameSync(target, nextPath)
  const currentNotePath = resolveSafePath(config.currentNotePath || '')
  const nextCurrent = currentNotePath === target
    ? nextPath
    : isPathInside(target, currentNotePath)
      ? path.join(nextPath, path.relative(target, currentNotePath))
      : currentNotePath
  if (nextCurrent) persistConfigPatch({ currentNotePath: nextCurrent }, false)
  return { ok: true, path: nextPath, currentNotePath: nextCurrent, tree: buildNoteTree(workspacePath) }
}

async function deleteNoteEntry(targetPath: string): Promise<{ ok: boolean; tree: NoteTreeItem[]; currentNotePath: string }> {
  const config = getConfig()
  const workspacePath = ensureWorkspaceDir(config.workspacePath)
  const target = resolveSafePath(targetPath)
  if (!isPathInside(workspacePath, target) || target === workspacePath || !fs.existsSync(target)) {
    throw new Error('只能删除当前工作目录内的文件或目录')
  }
  await shell.trashItem(target)
  let currentNotePath = resolveSafePath(config.currentNotePath || '')
  if (currentNotePath === target || isPathInside(target, currentNotePath) || !fs.existsSync(currentNotePath)) {
    currentNotePath = getDefaultNoteFilePath(workspacePath)
    if (!fs.existsSync(currentNotePath)) fs.writeFileSync(currentNotePath, getDefaultNoteContent(), 'utf8')
    persistConfigPatch({ currentNotePath }, false)
  }
  return { ok: true, currentNotePath, tree: buildNoteTree(workspacePath) }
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
  config.qwenAsrModelPath = config.qwenAsrModelPath || defaults.qwenAsrModelPath
  config.workspacePath = config.workspacePath || defaults.workspacePath
  config.currentNotePath = config.currentNotePath || defaults.currentNotePath
  config.historyPath = config.historyPath || defaults.historyPath
  if (config.engine === 'funasr-onnx') config.funasrQuantize = true

  if (config.engine === 'funasr-onnx') {
    if (!isUsableFunasrModelDir(config.modelPath)) {
      const fallback = config.funasrModelPath || getProjectFunasrModelPath()
      if (fallback !== config.modelPath && isUsableFunasrModelDir(fallback)) {
        return { ...config, modelPath: fallback }
      }
    }
  } else if (config.engine === 'qwen3-asr') {
    if (!isUsableQwenAsrModelDir(config.modelPath)) {
      const fallback = config.qwenAsrModelPath || getProjectQwenAsrModelPath()
      if (fallback !== config.modelPath && isUsableQwenAsrModelDir(fallback)) {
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

function persistConfig(next: AppConfig, reloadRecognizer = true): AppConfig {
  const file = getConfigFilePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  if (reloadRecognizer) {
    asr.unload()
    scheduleRecognizerPreload('config-save', 500)
  }
  return next
}

function persistConfigPatch(patch: Partial<AppConfig>, reloadRecognizer = true): AppConfig {
  return persistConfig({ ...getConfig(), ...patch }, reloadRecognizer)
}

function saveConfig(patch: Partial<AppConfig>): AppConfig {
  const next = { ...getConfig(), ...patch }
  if (patch.engine && !patch.modelPath) {
    next.modelPath = patch.engine === 'funasr-onnx'
      ? next.funasrModelPath
      : patch.engine === 'qwen3-asr'
        ? next.qwenAsrModelPath
        : next.sherpaModelPath
  }
  if (patch.modelPath) {
    if (next.engine === 'funasr-onnx') next.funasrModelPath = patch.modelPath
    else if (next.engine === 'qwen3-asr') next.qwenAsrModelPath = patch.modelPath
    else next.sherpaModelPath = patch.modelPath
  }
  if (next.engine === 'funasr-onnx') next.funasrQuantize = true
  return persistConfig(next, true)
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
  applyAppIcon()

  loadRenderer(mainWindow)
  if (process.env.VOICENOTE_E2E === '1') {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const inspectRoute = async (label: string, hash?: string) => {
            if (!mainWindow || mainWindow.isDestroyed()) return
            if (hash) {
              await mainWindow.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(hash)}`)
              await delay(650)
            }
            const info = await mainWindow.webContents.executeJavaScript(`(() => {
              const isVisible = (node) => {
                const rect = node.getBoundingClientRect()
                const style = getComputedStyle(node)
                return rect.width > 1 && rect.height > 1 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0.01
              }
              const controls = Array.from(document.querySelectorAll('button, input, select, textarea, a[href]')).filter(isVisible)
              const overlaps = []
              for (let i = 0; i < controls.length; i += 1) {
                const a = controls[i]
                const ar = a.getBoundingClientRect()
                for (let j = i + 1; j < controls.length; j += 1) {
                  const b = controls[j]
                  if (a.contains(b) || b.contains(a)) continue
                  const br = b.getBoundingClientRect()
                  const x = Math.max(0, Math.min(ar.right, br.right) - Math.max(ar.left, br.left))
                  const y = Math.max(0, Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top))
                  if (x > 2 && y > 2) {
                    overlaps.push({
                      a: (a.innerText || a.getAttribute('title') || a.getAttribute('placeholder') || a.tagName).trim().slice(0, 40),
                      b: (b.innerText || b.getAttribute('title') || b.getAttribute('placeholder') || b.tagName).trim().slice(0, 40),
                      area: Math.round(x * y)
                    })
                  }
                }
              }
              return {
                route: window.location.hash || '#/',
                text: document.body.innerText,
                innerHeight: window.innerHeight,
                bodyScrollHeight: document.body.scrollHeight,
                docScrollHeight: document.documentElement.scrollHeight,
                bodyOverflow: getComputedStyle(document.body).overflow,
                rootOverflow: getComputedStyle(document.documentElement).overflow,
                overlapCount: overlaps.length,
                overlaps: overlaps.slice(0, 8)
              }
            })()`)
            log.info(`[e2e] ${label}-text`, String(info?.text || '').slice(0, 800).replace(/\s+/g, ' '))
            log.info(`[e2e] ${label}-layout`, JSON.stringify({
              route: info?.route,
              innerHeight: info?.innerHeight,
              bodyScrollHeight: info?.bodyScrollHeight,
              docScrollHeight: info?.docScrollHeight,
              bodyOverflow: info?.bodyOverflow,
              rootOverflow: info?.rootOverflow,
              overlapCount: info?.overlapCount,
              overlaps: info?.overlaps
            }))
          }
          await inspectRoute('main-window')
          await inspectRoute('settings-window', '#/settings')
          await inspectRoute('history-window', '#/history')
          await inspectRoute('main-window-return', '#/')
        } catch (error) {
          log.error('[e2e] failed to inspect main window', error)
        }
      }, 1200)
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
  const winWidth = Math.min(520, Math.max(360, Math.floor(width * 0.28)))
  const winHeight = 88
  const bounds = {
    width: winWidth,
    height: winHeight,
    x: Math.floor(x + (width - winWidth) / 2),
    y: Math.floor(y + height - winHeight - 10)
  }
  const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`
  if (voiceWindowBoundsKey === key) return
  voiceWindow.setBounds(bounds)
  voiceWindowBoundsKey = key
}

function parkVoiceWindowOffscreen(): void {
  if (!voiceWindow || voiceWindow.isDestroyed()) return
  const key = `${voiceWindowOffscreenBounds.x},${voiceWindowOffscreenBounds.y},${voiceWindowOffscreenBounds.width},${voiceWindowOffscreenBounds.height}`
  if (voiceWindowBoundsKey === key) return
  voiceWindow.setBounds(voiceWindowOffscreenBounds)
  voiceWindowBoundsKey = key
}

function createVoiceWindow(): void {
  voiceWindowDisplayArmed = false
  voiceWindowShownForSession = false
  voiceWindowReady = false
  voiceWindowReadyPromise = null
  voiceWindowBoundsKey = ''
  voiceWindow = new BrowserWindow({
    width: 1,
    height: 1,
    x: -10000,
    y: -10000,
    frame: false,
    transparent: true,
    opacity: 0,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hiddenInMissionControl: true,
    title: '',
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
  // 浮层本身不设置 icon；Dock 图标只在启动/主窗口创建时处理，避免按 Option 时层级闪动。
  voiceWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  voiceWindow.setAlwaysOnTop(true, 'floating')
  voiceWindow.setFocusable(false)
  voiceWindow.setIgnoreMouseEvents(true)
  voiceWindow.setOpacity(0)
  parkVoiceWindowOffscreen()
  voiceWindow.on('focus', () => {
    // 理论上 focusable=false + showInactive() 已经不会抢焦点；
    // 这里再兜底一次，避免语音窗影响用户原 App 的光标。
    log.warn('[focus] voice overlay received focus unexpectedly; blurring')
    voiceWindow?.blur()
    voiceWindow?.setFocusable(false)
  })
  voiceWindowReadyPromise = new Promise((resolve) => {
    const finish = () => {
      // 预先把透明浮层 show 到屏外，让系统提前创建合成层。
      // 后续按 Option 只需要移动 + 调透明度，不再经历首帧 showInactive 的闪烁。
      if (voiceWindow && !voiceWindow.isDestroyed()) {
        try { voiceWindow.setOpacity(0) } catch { /* noop */ }
        try { parkVoiceWindowOffscreen() } catch { /* noop */ }
        try { voiceWindow.showInactive() } catch { /* noop */ }
        try { voiceWindow.blur() } catch { /* noop */ }
      }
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
    voiceWindowDisplayArmed = false
    voiceWindowShownForSession = false
    voiceWindowReady = false
    voiceWindowReadyPromise = null
    voiceWindowBoundsKey = ''
  })
}

async function ensureVoiceWindowReady(): Promise<void> {
  if (!voiceWindow || voiceWindow.isDestroyed()) createVoiceWindow()
  if (voiceWindowReady) return
  if (voiceWindowReadyPromise) {
    await Promise.race([voiceWindowReadyPromise, delay(1800)])
  }
}

function disarmVoiceWindow(): void {
  voiceWindowDisplayArmed = false
  voiceWindowShownForSession = false
  if (voiceWindow && !voiceWindow.isDestroyed()) {
    try { voiceWindow.setOpacity(0) } catch { /* noop */ }
    try { parkVoiceWindowOffscreen() } catch { /* noop */ }
  }
}

function armVoiceWindow(): void {
  voiceWindowDisplayArmed = true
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
  if (!voiceWindowDisplayArmed) {
    log.info('[voice-window] show blocked: not armed', { seq: voiceSessionSeq, isRecording, audioSampleCount })
    return
  }
  if (!voiceWindow || voiceWindow.isDestroyed()) createVoiceWindow()
  positionVoiceWindow()
  if (!voiceWindow || voiceWindow.isDestroyed()) return
  // 既要用户能看见底部识别条，又不能抢原 App 的文本光标：
  // macOS 下使用 floating 置顶层级 + focusable=false + showInactive()。
  voiceWindow.setAlwaysOnTop(true, 'floating')
  voiceWindow.setFocusable(false)
  voiceWindow.setIgnoreMouseEvents(true)
  voiceWindow.setOpacity(1)
  if (!voiceWindow.isVisible()) voiceWindow.showInactive()
  voiceWindow.blur()
  log.info('[voice-window] shown', { seq: voiceSessionSeq, audioSampleCount, bounds: voiceWindow.getBounds() })
}

function showVoiceWindowAfterAudioStarted(): void {
  if (voiceWindowShownForSession) return
  const minSamplesBeforeShow = getConfig().engine === 'qwen3-asr'
    ? Math.max(voiceWindowMinSamplesBeforeShow, 4800)
    : voiceWindowMinSamplesBeforeShow
  if (!isRecording || audioSampleCount < minSamplesBeforeShow) return
  voiceWindowShownForSession = true
  armVoiceWindow()
  log.info('[voice-window] arm after audio', { seq: voiceSessionSeq, audioSampleCount })
  showVoiceWindow()
  sendVoice('voice:status', { message: '正在听写…', tone: 'success' })
}

function hideVoiceWindow(): void {
  log.info('[voice-window] hide', { seq: voiceSessionSeq, isRecording, isAwaitingAudioFinish, audioSampleCount })
  disarmVoiceWindow()
  // 不真正 hide：保持透明浮层常驻屏外，下一次 Option 只移动/调 opacity，避免首帧屏闪。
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
  const loadingMessage = config.engine === 'funasr-onnx'
    ? '正在加载 FunASR 量化小模型…'
    : config.engine === 'qwen3-asr'
      ? '正在加载 Qwen3-ASR 模型…'
      : '正在加载 SenseVoice int8 模型…'
  let loadingStatusShown = false
  const loadingStatusTimer = setTimeout(() => {
    loadingStatusShown = true
    sendVoice('voice:status', { message: loadingMessage, tone: 'info' })
    if (voiceSessionMode === 'note') sendNoteStatus(loadingMessage, 'info')
  }, 220)
  try {
    await asr.load(getRecognizerRuntimeConfig(config))
  } finally {
    clearTimeout(loadingStatusTimer)
  }
  if (loadingStatusShown) {
    sendVoice('voice:status', { message: '模型就绪，正在听写…', tone: 'success' })
    if (voiceSessionMode === 'note') sendNoteStatus('模型就绪，正在听写…', 'success')
  }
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
  // FunASR/Qwen 都是常驻 Python worker：启动后尽早预热好。
  // Qwen3-ASR 约 1.7GB：稍等主界面/透明浮层首帧稳定后再后台加载，避免刚启动 UI 卡顿。
  return config.engine === 'funasr-onnx' ? 250 : config.engine === 'qwen3-asr' ? 800 : 800
}

async function startVoiceSession(mode: 'paste' | 'note' = 'paste'): Promise<void> {
  if (isRecording || isAwaitingAudioFinish || isStartingVoiceSession) return
  const sessionId = voiceSessionSeq + 1
  voiceSessionSeq = sessionId
  isStartingVoiceSession = true
  voiceSessionMode = mode
  isRecording = true
  isAwaitingAudioFinish = false
  disarmVoiceWindow()
  voiceWindowShownForSession = false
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
  sendVoice('voice:begin', { startedAt: sessionStartedAt })
  isStartingVoiceSession = false
  log.info('[voice] session started', { seq: voiceSessionSeq, mode })

  ensureRecognizerLoaded().catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    log.error('[asr] load failed', message)
    sendVoice('voice:status', { message, tone: 'error' })
  })
}

function clearPendingHotkeyStart(): void {
  if (!hotkeyStartTimer) return
  clearTimeout(hotkeyStartTimer)
  hotkeyStartTimer = null
}

function clearPendingHotkeyStop(): void {
  if (!hotkeyStopTimer) return
  clearTimeout(hotkeyStopTimer)
  hotkeyStopTimer = null
}

function scheduleHotkeyStart(): void {
  clearPendingHotkeyStart()
  const mode = getHotkeySessionMode()
  hotkeyStartTimer = setTimeout(() => {
    hotkeyStartTimer = null
    if (!rightOptionDown || isRecording || isAwaitingAudioFinish || isStartingVoiceSession) return
    startVoiceSession(mode).catch((err) => log.error(err))
  }, hotkeyHoldDelayMs)
}

function requestMicPrewarm(): void {
  if (micPrewarmInFlight || isRecording || isStartingVoiceSession) return
  micPrewarmInFlight = true
  ensureVoiceWindowReady()
    .then(() => sendVoice('voice:mic-prewarm'))
    .catch((error) => log.warn('[voice] mic prewarm failed', error))
    .finally(() => {
      micPrewarmInFlight = false
    })
}

function scheduleHotkeyStop(): void {
  clearPendingHotkeyStart()
  clearPendingHotkeyStop()
  hotkeyStopTimer = setTimeout(() => {
    hotkeyStopTimer = null
    if (rightOptionDown) return
    stopVoiceSession().catch((err) => log.error(err))
  }, hotkeyStopDebounceMs)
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
  clearPendingHotkeyStart()
  if (!isRecording) return
  if (isStartingVoiceSession) {
    isRecording = false
    isStartingVoiceSession = false
    isAwaitingAudioFinish = false
    voiceSessionSeq += 1
    resetAudioBuffer()
    foregroundAppAtSessionStart = null
    hideVoiceWindow()
    return
  }
  isRecording = false
  isAwaitingAudioFinish = true
  sendVoice('voice:end-request')
  sendVoice('voice:status', { message: '正在识别…', tone: 'info' })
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
  setTimeout(hideVoiceWindow, 80)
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

function writePcm16Wav(file: string, samples: Int16Array, sampleRate = 16000): void {
  const dataSize = samples.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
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
  for (let i = 0; i < samples.length; i += 1) {
    buffer.writeInt16LE(samples[i], 44 + i * 2)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buffer)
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

function trimSilencePcm16(samples: Int16Array, sampleRate = 16000): Int16Array {
  if (samples.length < sampleRate * 0.45) return samples

  const frameSize = Math.max(160, Math.round(sampleRate * 0.02))
  const padding = Math.round(sampleRate * 0.18)
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i])
    if (abs > peak) peak = abs
  }
  if (peak < 160) return samples

  const avgThreshold = Math.max(120, Math.min(900, Math.round(peak * 0.026)))
  const peakThreshold = Math.max(420, Math.min(2600, Math.round(peak * 0.075)))
  let firstFrame = -1
  let lastFrame = -1

  for (let start = 0, frameIndex = 0; start < samples.length; start += frameSize, frameIndex += 1) {
    const end = Math.min(samples.length, start + frameSize)
    let sumAbs = 0
    let framePeak = 0
    for (let i = start; i < end; i += 1) {
      const abs = Math.abs(samples[i])
      sumAbs += abs
      if (abs > framePeak) framePeak = abs
    }
    const avgAbs = sumAbs / Math.max(1, end - start)
    const voiced = avgAbs >= avgThreshold || framePeak >= peakThreshold
    if (!voiced) continue
    if (firstFrame < 0) firstFrame = frameIndex
    lastFrame = frameIndex
  }

  if (firstFrame < 0 || lastFrame < 0) return samples
  const start = Math.max(0, firstFrame * frameSize - padding)
  const end = Math.min(samples.length, (lastFrame + 1) * frameSize + padding)
  if (end <= start) return samples

  const removed = samples.length - (end - start)
  if (removed < sampleRate * 0.12) return samples

  log.info('[audio] silence trimmed', {
    beforeMs: Math.round(samples.length / sampleRate * 1000),
    afterMs: Math.round((end - start) / sampleRate * 1000),
    removedMs: Math.round(removed / sampleRate * 1000),
    peak,
    avgThreshold,
    peakThreshold
  })
  return samples.slice(start, end)
}

function pcm16ToFloat32(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] / (samples[i] < 0 ? 32768 : 32767)
  return out
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function localDateParts(date = new Date()): { day: string; stamp: string } {
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  const stamp = `${day}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  return { day, stamp }
}

function sanitizeFilePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'voice'
}

function sanitizeRecognitionText(value: string): string {
  const text = (value || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  // 静音/底噪时 SenseVoice/FunASR 偶尔会只吐一个标点，例如 “。”、“.”、“，”
  // 这种不能当成有效识别结果，否则会插入笔记、保存历史。
  return /[\p{L}\p{N}]/u.test(text) ? text : ''
}

const trainingLanguages = ['zh', 'en', 'yue', 'ja', 'ko'] as const
const trainingEmotions = ['HAPPY', 'SAD', 'ANGRY', 'NEUTRAL', 'FEARFUL', 'DISGUSTED', 'SURPRISED'] as const
type TrainingLanguage = typeof trainingLanguages[number]
type TrainingEmotion = typeof trainingEmotions[number]

function normalizeTrainingLanguage(value: unknown): TrainingLanguage {
  return trainingLanguages.includes(value as TrainingLanguage) ? value as TrainingLanguage : 'zh'
}

function normalizeTrainingEmotion(value: unknown): TrainingEmotion {
  return trainingEmotions.includes(value as TrainingEmotion) ? value as TrainingEmotion : 'NEUTRAL'
}

function normalizeTrainingEvent(value: unknown): string {
  const event = typeof value === 'string' ? value.trim().replace(/^<\||\|>$/g, '') : ''
  const allowed = ['Speech', 'BGM', 'Applause', 'Laughter', 'Cry', 'Sneeze', 'Breath', 'Cough']
  return allowed.includes(event) ? event : 'Speech'
}

function trainingTag(value: string): string {
  const bare = value.trim().replace(/^<\||\|>$/g, '')
  return `<|${bare}|>`
}

function getVoiceHistoryAudioUrl(recordId: string): string {
  return `voicenote-history://audio/${encodeURIComponent(recordId)}`
}

function normalizeVoiceHistoryRecord(raw: VoiceHistoryRecord, metaPath?: string): VoiceHistoryRecord {
  const historyPath = ensureHistoryDir(getConfig().historyPath)
  const wavPath = typeof raw.wavPath === 'string' ? resolveSafePath(raw.wavPath) : ''
  const audioUrl = wavPath && isPathInside(historyPath, wavPath) && fs.existsSync(wavPath)
    ? getVoiceHistoryAudioUrl(raw.id)
    : undefined
  return {
    ...raw,
    language: normalizeTrainingLanguage(raw.language),
    emotion: normalizeTrainingEmotion(raw.emotion),
    event: normalizeTrainingEvent(raw.event),
    metaPath: raw.metaPath || metaPath || '',
    audioUrl
  }
}

function registerVoiceHistoryAudioProtocol(): void {
  if (voiceHistoryAudioProtocolRegistered) return
  voiceHistoryAudioProtocolRegistered = true
  protocol.registerFileProtocol('voicenote-history', (request, callback) => {
    try {
      const url = new URL(request.url)
      const id = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
      const record = findVoiceHistoryRecord(id)
      const wavPath = safeHistoryRecordPath(record.wavPath, '音频文件')
      if (!fs.existsSync(wavPath)) {
        callback({ error: -6 })
        return
      }
      callback({ path: wavPath })
    } catch (error) {
      log.warn('[history] failed to serve audio protocol', { url: request.url, error })
      callback({ error: -6 })
    }
  })
}

function saveVoiceHistoryRecord(params: {
  samples: Int16Array
  text: string
  elapsedMs: number
  mode: 'paste' | 'note'
  inserted: boolean
}): VoiceHistoryRecord | null {
  const text = params.text.trim()
  if (!text || params.samples.length <= 0) return null
  try {
    const config = getConfig()
    const root = ensureHistoryDir(config.historyPath)
    const now = new Date()
    const { day, stamp } = localDateParts(now)
    const id = `${stamp}-${sanitizeFilePart(config.language)}-${Math.random().toString(36).slice(2, 8)}`
    const dir = path.join(root, day)
    const wavPath = path.join(dir, `${id}.wav`)
    const textPath = path.join(dir, `${id}.txt`)
    const metaPath = path.join(dir, `${id}.json`)
    writePcm16Wav(wavPath, params.samples, 16000)
    fs.writeFileSync(textPath, `${text}\n`, 'utf8')
    const record: VoiceHistoryRecord = {
      id,
      createdAt: now.toISOString(),
      language: normalizeTrainingLanguage(config.language),
      emotion: 'NEUTRAL',
      event: 'Speech',
      engine: config.engine,
      text,
      wavPath,
      textPath,
      metaPath,
      sampleRate: 16000,
      durationMs: Math.round(params.samples.length / 16),
      elapsedMs: params.elapsedMs,
      mode: params.mode,
      inserted: params.inserted,
      notePath: config.currentNotePath
    }
    fs.writeFileSync(metaPath, JSON.stringify(record, null, 2), 'utf8')
    log.info('[history] saved voice record', { id, language: record.language, durationMs: record.durationMs })
    return record
  } catch (error) {
    log.warn('[history] failed to save voice record', error)
    return null
  }
}

function listVoiceHistory(limit = 300): { historyPath: string; records: VoiceHistoryRecord[] } {
  const historyPath = ensureHistoryDir(getConfig().historyPath)
  const records: VoiceHistoryRecord[] = []
  const visit = (dir: string, depth = 0) => {
    if (depth > 3 || records.length > limit * 2) return
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const item = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(item, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        try {
          const parsed = JSON.parse(fs.readFileSync(item, 'utf8')) as VoiceHistoryRecord
          if (parsed?.text && parsed?.wavPath) records.push(normalizeVoiceHistoryRecord(parsed, item))
        } catch {
          // ignore broken metadata
        }
      }
    }
  }
  visit(historyPath)
  records.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  return { historyPath, records: records.slice(0, limit) }
}

function findVoiceHistoryRecord(id: string): VoiceHistoryRecord {
  const trimmedId = id.trim()
  if (!trimmedId) throw new Error('历史记录 ID 不能为空')
  const record = listVoiceHistory(1000).records.find((item) => item.id === trimmedId)
  if (!record) throw new Error('未找到这条历史记录，可能已被移动或删除')
  return record
}

function safeHistoryRecordPath(filePath: string, label: string): string {
  const historyPath = ensureHistoryDir(getConfig().historyPath)
  const target = resolveSafePath(filePath)
  if (!isPathInside(historyPath, target)) {
    throw new Error(`${label} 不在当前语音历史目录内，已拒绝操作`)
  }
  return target
}

function oneLineTrainingText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function containsTrainingPunctuation(value: string): boolean {
  return /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~，。、；：？！“”‘’（）【】《》〈〉「」『』〔〕［］｛｝～·…—–]/u.test(value)
}

function getTrainingTargetLen(value: string): number {
  const text = oneLineTrainingText(value)
  if (!text) return 0
  return text.includes(' ') ? text.split(/\s+/).filter(Boolean).length : Array.from(text).length
}

function getTrainingSourceLen(record: VoiceHistoryRecord): number {
  const durationMs = Number(record.durationMs) || 0
  return Math.max(1, Math.round(durationMs / 10))
}

function updateVoiceHistoryRecord(id: string, patch: VoiceHistoryRecordPatch): { historyPath: string; records: VoiceHistoryRecord[] } {
  const record = findVoiceHistoryRecord(id)
  const metaPath = safeHistoryRecordPath(record.metaPath, '元数据文件')
  const textPath = record.textPath
    ? safeHistoryRecordPath(record.textPath, '文本文件')
    : path.join(path.dirname(metaPath), `${sanitizeFilePart(record.id)}.txt`)

  const text = typeof patch.text === 'string' ? patch.text.trim() : record.text
  if (!text) throw new Error('标注文本不能为空')

  const next = normalizeVoiceHistoryRecord({
    ...record,
    text,
    language: normalizeTrainingLanguage(patch.language ?? record.language),
    emotion: normalizeTrainingEmotion(patch.emotion ?? record.emotion),
    event: normalizeTrainingEvent(record.event),
    textPath,
    metaPath,
    updatedAt: new Date().toISOString()
  })

  fs.writeFileSync(textPath, `${text}\n`, 'utf8')
  fs.writeFileSync(metaPath, JSON.stringify(next, null, 2), 'utf8')
  log.info('[history] updated voice record', { id: record.id, language: next.language, emotion: next.emotion })
  return listVoiceHistory()
}

function getVoiceHistoryAudio(id: string): VoiceHistoryAudioResult {
  const record = findVoiceHistoryRecord(id)
  const wavPath = safeHistoryRecordPath(record.wavPath, '音频文件')
  if (!fs.existsSync(wavPath)) throw new Error(`找不到音频文件：${wavPath}`)
  const stat = fs.statSync(wavPath)
  if (stat.size > 80 * 1024 * 1024) throw new Error('音频文件过大，无法在历史页直接播放')
  const data = fs.readFileSync(wavPath).toString('base64')
  return {
    id: record.id,
    mime: 'audio/wav',
    dataUrl: `data:audio/wav;base64,${data}`
  }
}

async function trashOrRemove(target: string): Promise<void> {
  if (!fs.existsSync(target)) return
  try {
    await shell.trashItem(target)
  } catch (error) {
    log.warn('[history] trash failed, removing directly', { target, error })
    fs.rmSync(target, { recursive: true, force: true })
  }
}

async function deleteVoiceHistoryRecord(id: string): Promise<{ historyPath: string; records: VoiceHistoryRecord[] }> {
  const record = findVoiceHistoryRecord(id)
  const candidatePaths = [record.wavPath, record.textPath, record.metaPath]
    .filter((item): item is string => typeof item === 'string' && item.length > 0)
    .map((item) => safeHistoryRecordPath(item, '历史记录文件'))
  const uniquePaths = Array.from(new Set(candidatePaths))
  for (const target of uniquePaths) {
    await trashOrRemove(target)
  }

  const parentDirs = Array.from(new Set(uniquePaths.map((item) => path.dirname(item))))
  const historyPath = ensureHistoryDir(getConfig().historyPath)
  for (const dir of parentDirs) {
    try {
      if (dir !== historyPath && isPathInside(historyPath, dir) && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir)
      }
    } catch {
      // empty-folder cleanup is best-effort
    }
  }

  log.info('[history] deleted voice record', { id: record.id })
  return listVoiceHistory()
}

function uniqueTrainingKey(baseValue: string, used: Set<string>): string {
  const base = sanitizeFilePart(baseValue).replace(/\.[^.]+$/, '') || 'voice'
  let key = base
  let index = 2
  while (used.has(key)) {
    key = `${base}-${index}`
    index += 1
  }
  used.add(key)
  return key
}

function ensureZipPath(filePath: string): string {
  const resolved = resolveSafePath(filePath)
  return resolved.toLowerCase().endsWith('.zip') ? resolved : `${resolved}.zip`
}

const zipCrcTable = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let value = i
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
    }
    table[i] = value >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc = zipCrcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function getZipDateTime(date = new Date()): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  return {
    time: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  }
}

function collectZipFiles(rootDir: string): Array<{ absolutePath: string; relativePath: string; stat: fs.Stats }> {
  const root = resolveSafePath(rootDir)
  const rootName = path.basename(root)
  const files: Array<{ absolutePath: string; relativePath: string; stat: fs.Stats }> = []
  const visit = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const absolutePath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(absolutePath)
      } else if (entry.isFile()) {
        const relativeInsideRoot = path.relative(root, absolutePath).split(path.sep).join(path.posix.sep)
        files.push({
          absolutePath,
          relativePath: path.posix.join(rootName, relativeInsideRoot),
          stat: fs.statSync(absolutePath)
        })
      }
    }
  }
  visit(root)
  return files
}

function writeBufferToFd(fd: number, buffer: Buffer, offset: number): number {
  fs.writeSync(fd, buffer, 0, buffer.length, offset)
  return offset + buffer.length
}

function assertZipSize(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`${label} 超过普通 zip 支持范围，请减少导出数量后重试`)
  }
}

function createZipFromDirectory(sourceDir: string, zipPath: string): string[] {
  const files = collectZipFiles(sourceDir)
  if (!files.length) throw new Error('训练包为空，无法生成 zip')

  fs.mkdirSync(path.dirname(zipPath), { recursive: true })
  const tempZipPath = uniquePath(path.dirname(zipPath), `.${path.basename(zipPath)}.${process.pid}.${Date.now()}.tmp`)
  const centralEntries: Array<{
    nameBuffer: Buffer
    crc: number
    compressedSize: number
    uncompressedSize: number
    offset: number
    method: 0 | 8
    zipTime: number
    zipDate: number
    externalAttributes: number
  }> = []

  let fd: number | null = null
  let offset = 0
  try {
    fd = fs.openSync(tempZipPath, 'w')
    for (const file of files) {
      const data = fs.readFileSync(file.absolutePath)
      const deflated = zlib.deflateRawSync(data, { level: 6 })
      const useDeflated = deflated.length < data.length
      const body = useDeflated ? deflated : data
      const method: 0 | 8 = useDeflated ? 8 : 0
      const nameBuffer = Buffer.from(file.relativePath, 'utf8')
      const { time: zipTime, date: zipDate } = getZipDateTime(file.stat.mtime)
      const checksum = crc32(data)
      assertZipSize(data.length, `${file.relativePath} 原始大小`)
      assertZipSize(body.length, `${file.relativePath} 压缩大小`)
      assertZipSize(offset, `${file.relativePath} zip 偏移`)

      const localHeader = Buffer.alloc(30)
      localHeader.writeUInt32LE(0x04034b50, 0)
      localHeader.writeUInt16LE(20, 4)
      localHeader.writeUInt16LE(0x0800, 6)
      localHeader.writeUInt16LE(method, 8)
      localHeader.writeUInt16LE(zipTime, 10)
      localHeader.writeUInt16LE(zipDate, 12)
      localHeader.writeUInt32LE(checksum, 14)
      localHeader.writeUInt32LE(body.length, 18)
      localHeader.writeUInt32LE(data.length, 22)
      localHeader.writeUInt16LE(nameBuffer.length, 26)
      localHeader.writeUInt16LE(0, 28)

      const entryOffset = offset
      offset = writeBufferToFd(fd, localHeader, offset)
      offset = writeBufferToFd(fd, nameBuffer, offset)
      offset = writeBufferToFd(fd, body, offset)
      centralEntries.push({
        nameBuffer,
        crc: checksum,
        compressedSize: body.length,
        uncompressedSize: data.length,
        offset: entryOffset,
        method,
        zipTime,
        zipDate,
        externalAttributes: ((file.stat.mode & 0xffff) << 16) >>> 0
      })
    }

    const centralDirectoryOffset = offset
    for (const entry of centralEntries) {
      const centralHeader = Buffer.alloc(46)
      centralHeader.writeUInt32LE(0x02014b50, 0)
      centralHeader.writeUInt16LE(0x0314, 4)
      centralHeader.writeUInt16LE(20, 6)
      centralHeader.writeUInt16LE(0x0800, 8)
      centralHeader.writeUInt16LE(entry.method, 10)
      centralHeader.writeUInt16LE(entry.zipTime, 12)
      centralHeader.writeUInt16LE(entry.zipDate, 14)
      centralHeader.writeUInt32LE(entry.crc, 16)
      centralHeader.writeUInt32LE(entry.compressedSize, 20)
      centralHeader.writeUInt32LE(entry.uncompressedSize, 24)
      centralHeader.writeUInt16LE(entry.nameBuffer.length, 28)
      centralHeader.writeUInt16LE(0, 30)
      centralHeader.writeUInt16LE(0, 32)
      centralHeader.writeUInt16LE(0, 34)
      centralHeader.writeUInt16LE(0, 36)
      centralHeader.writeUInt32LE(entry.externalAttributes, 38)
      centralHeader.writeUInt32LE(entry.offset, 42)
      offset = writeBufferToFd(fd, centralHeader, offset)
      offset = writeBufferToFd(fd, entry.nameBuffer, offset)
    }
    const centralDirectorySize = offset - centralDirectoryOffset
    assertZipSize(centralDirectoryOffset, 'zip 中央目录偏移')
    assertZipSize(centralDirectorySize, 'zip 中央目录大小')
    if (centralEntries.length > 0xffff) throw new Error('zip 文件数量过多，请减少导出数量后重试')

    const endHeader = Buffer.alloc(22)
    endHeader.writeUInt32LE(0x06054b50, 0)
    endHeader.writeUInt16LE(0, 4)
    endHeader.writeUInt16LE(0, 6)
    endHeader.writeUInt16LE(centralEntries.length, 8)
    endHeader.writeUInt16LE(centralEntries.length, 10)
    endHeader.writeUInt32LE(centralDirectorySize, 12)
    endHeader.writeUInt32LE(centralDirectoryOffset, 16)
    endHeader.writeUInt16LE(0, 20)
    offset = writeBufferToFd(fd, endHeader, offset)
    assertZipSize(offset, 'zip 总大小')
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close errors after zip creation failure
      }
      fd = null
    }
    fs.rmSync(tempZipPath, { force: true })
    throw error
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }

  fs.renameSync(tempZipPath, zipPath)
  return files.map((file) => file.relativePath)
}

async function exportVoiceHistoryTrainingPackage(ids: string[]): Promise<VoiceHistoryExportResult | null> {
  const selectedIds = Array.from(new Set(ids.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())))
  if (!selectedIds.length) throw new Error('请先选择要导出的历史记录')

  const allRecords = listVoiceHistory(1000).records
  const selectedRecords = selectedIds.map((id) => allRecords.find((record) => record.id === id)).filter((item): item is VoiceHistoryRecord => !!item)
  if (!selectedRecords.length) throw new Error('选中的记录已不存在，请刷新后重试')

  const missingAudio = selectedRecords.find((record) => {
    if (!record.wavPath) return true
    const wavPath = safeHistoryRecordPath(record.wavPath, '音频文件')
    return !fs.existsSync(wavPath)
  })
  if (missingAudio) throw new Error(`找不到音频文件：${missingAudio.wavPath || missingAudio.id}`)

  const { stamp } = localDateParts()
  const result = await dialog.showSaveDialog(mainWindow ?? undefined as any, {
    title: '导出 SenseVoice 训练包 ZIP',
    defaultPath: path.join(ensureHistoryDir(getConfig().historyPath), `sensevoice-training-${stamp}.zip`),
    buttonLabel: '导出 ZIP',
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    properties: ['createDirectory', 'showOverwriteConfirmation']
  })
  if (result.canceled || !result.filePath) return null

  const zipPath = ensureZipPath(result.filePath)
  const stagingRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'voicenote-training-'))
  const rawPackageName = path.basename(zipPath, path.extname(zipPath)).replace(/[\\/]+/g, '').trim()
  const packagePath = path.join(stagingRoot, rawPackageName || `sensevoice-training-${stamp}`)
  const wavDir = path.join(packagePath, 'wavs')
  const listDir = path.join(packagePath, 'list')
  const dataDir = path.join(packagePath, 'data')
  try {
    fs.mkdirSync(wavDir, { recursive: true })
    fs.mkdirSync(listDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })

    const usedKeys = new Set<string>()
    const wavLines: string[] = []
    const textLines: string[] = []
    const languageLines: string[] = []
    const emotionLines: string[] = []
    const eventLines: string[] = []
    const manifestLines: string[] = []
    const trainJsonlLines: string[] = []

    selectedRecords.forEach((record, index) => {
      const key = uniqueTrainingKey(record.id || `voice-${index + 1}`, usedKeys)
      const wavTarget = path.join(wavDir, `${key}.wav`)
      const wavRelative = path.posix.join('wavs', `${key}.wav`)
      const wavSource = safeHistoryRecordPath(record.wavPath, '音频文件')
      fs.copyFileSync(wavSource, wavTarget)
      const text = oneLineTrainingText(record.text)
      const language = normalizeTrainingLanguage(record.language)
      const emotion = normalizeTrainingEmotion(record.emotion)
      const event = normalizeTrainingEvent(record.event)

      wavLines.push(`${key} ${wavRelative}`)
      textLines.push(`${key} ${text}`)
      languageLines.push(`${key} ${trainingTag(language)}`)
      emotionLines.push(`${key} ${trainingTag(emotion)}`)
      eventLines.push(`${key} ${trainingTag(event)}`)
      trainJsonlLines.push(JSON.stringify({
        key,
        text_language: trainingTag(language),
        emo_target: trainingTag(emotion),
        event_target: trainingTag(event),
        with_or_wo_itn: containsTrainingPunctuation(text) ? '<|withitn|>' : '<|woitn|>',
        target: text,
        source: wavRelative,
        target_len: getTrainingTargetLen(text),
        source_len: getTrainingSourceLen(record)
      }, null, 0))
      manifestLines.push(JSON.stringify({
        key,
        id: record.id,
        createdAt: record.createdAt,
        source: wavRelative,
        target: text,
        text_language: trainingTag(language),
        emo_target: trainingTag(emotion),
        event_target: trainingTag(event)
      }, null, 0))
    })

    const files = [
      'data/train.jsonl',
      'data/val.jsonl',
      'list/train_wav.scp',
      'list/train_text.txt',
      'list/train_text_language.txt',
      'list/train_emo.txt',
      'list/train_event.txt',
      'manifest.jsonl',
      'finetune_voicenote.sh',
      'README.md'
    ]
    fs.writeFileSync(path.join(listDir, 'train_wav.scp'), `${wavLines.join('\n')}\n`, 'utf8')
    fs.writeFileSync(path.join(listDir, 'train_text.txt'), `${textLines.join('\n')}\n`, 'utf8')
    fs.writeFileSync(path.join(listDir, 'train_text_language.txt'), `${languageLines.join('\n')}\n`, 'utf8')
    fs.writeFileSync(path.join(listDir, 'train_emo.txt'), `${emotionLines.join('\n')}\n`, 'utf8')
    fs.writeFileSync(path.join(listDir, 'train_event.txt'), `${eventLines.join('\n')}\n`, 'utf8')
    fs.writeFileSync(path.join(dataDir, 'train.jsonl'), `${trainJsonlLines.join('\n')}\n`, 'utf8')
    // 少量微调只看训练 loss 时不做 train/val 切分；为了兼容 finetune.sh 的 valid_data_set_list，
    // val.jsonl 与 train.jsonl 保持一致。
    fs.writeFileSync(path.join(dataDir, 'val.jsonl'), `${trainJsonlLines.join('\n')}\n`, 'utf8')
    fs.writeFileSync(path.join(packagePath, 'manifest.jsonl'), `${manifestLines.join('\n')}\n`, 'utf8')
    const finetuneScript = `#!/usr/bin/env bash
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
FUNASR_ROOT="\${FUNASR_ROOT:-/Users/jamesli/Devspace/FunASR}"
MODEL_DIR="\${MODEL_DIR:-iic/SenseVoiceSmall}"
OUTPUT_DIR="\${OUTPUT_DIR:-\${PACKAGE_DIR}/outputs}"
export CUDA_VISIBLE_DEVICES="\${CUDA_VISIBLE_DEVICES:-0}"
gpu_num=$(echo "\${CUDA_VISIBLE_DEVICES}" | awk -F "," '{print NF}')

train_tool="\${FUNASR_ROOT}/funasr/bin/train_ds.py"
deepspeed_config="\${FUNASR_ROOT}/examples/ds_stage1.json"
train_data="\${PACKAGE_DIR}/data/train.jsonl"
val_data="\${PACKAGE_DIR}/data/val.jsonl"
log_file="\${OUTPUT_DIR}/log.txt"

mkdir -p "\${OUTPUT_DIR}"
cd "\${PACKAGE_DIR}"

DISTRIBUTED_ARGS="
    --nnodes \${WORLD_SIZE:-1} \\
    --nproc_per_node \${gpu_num} \\
    --node_rank \${RANK:-0} \\
    --master_addr \${MASTER_ADDR:-127.0.0.1} \\
    --master_port \${MASTER_PORT:-26669}
"

torchrun \${DISTRIBUTED_ARGS} \\
"\${train_tool}" \\
++model="\${MODEL_DIR}" \\
++train_data_set_list="\${train_data}" \\
++valid_data_set_list="\${val_data}" \\
++dataset_conf.data_split_num=1 \\
++dataset_conf.batch_sampler="BatchSampler" \\
++dataset_conf.batch_size=6000 \\
++dataset_conf.sort_size=1024 \\
++dataset_conf.batch_type="token" \\
++dataset_conf.num_workers=4 \\
++train_conf.max_epoch=50 \\
++train_conf.log_interval=1 \\
++train_conf.resume=true \\
++train_conf.validate_interval=2000 \\
++train_conf.save_checkpoint_interval=2000 \\
++train_conf.keep_nbest_models=20 \\
++train_conf.avg_nbest_model=10 \\
++train_conf.use_deepspeed=false \\
++train_conf.deepspeed_config="\${deepspeed_config}" \\
++optim_conf.lr=0.0002 \\
++output_dir="\${OUTPUT_DIR}" &> "\${log_file}"
`
    fs.writeFileSync(path.join(packagePath, 'finetune_voicenote.sh'), finetuneScript, 'utf8')
    fs.chmodSync(path.join(packagePath, 'finetune_voicenote.sh'), 0o755)
    fs.writeFileSync(path.join(packagePath, 'README.md'), `# SenseVoice 训练导出包

本目录由 voiceNote 历史页导出，共 ${selectedRecords.length} 条语音。

## 文件

- \`data/train.jsonl\`: 可直接给 FunASR \`finetune.sh\` 使用的训练 JSONL。
- \`data/val.jsonl\`: 与 \`train.jsonl\` 相同；少量微调不切分验证集，仅用于兼容脚本参数。
- \`wavs/\`: 已复制的 16k 单声道 wav 音频。
- \`list/train_wav.scp\`: 训练音频列表，右侧是相对路径。
- \`list/train_text.txt\`: 人工修正后的文本标注。
- \`list/train_text_language.txt\`: 语种标签，默认中文 \`<|zh|>\`。
- \`list/train_emo.txt\`: 情绪标签，默认中立 \`<|NEUTRAL|>\`。
- \`list/train_event.txt\`: 事件标签，默认 \`<|Speech|>\`。
- \`manifest.jsonl\`: voiceNote 导出清单，方便排查原始记录；训练不会读取它。
- \`finetune_voicenote.sh\`: 便携训练脚本。

## 直接训练

拷贝到别的机器后，只要保持本目录结构不变即可。音频路径写成了 \`wavs/xxx.wav\` 相对路径，所以需要从导出包根目录启动训练。

推荐直接运行本包内脚本：

\`\`\`bash
cd /path/to/this-package
FUNASR_ROOT=/path/to/FunASR bash finetune_voicenote.sh
\`\`\`

如果仍使用 FunASR 原始 \`finetune.sh\`，也可以把数据路径改成：

\`\`\`bash
train_data="/path/to/this-package/data/train.jsonl"
val_data="/path/to/this-package/data/val.jsonl"
\`\`\`

但要注意：FunASR 对 JSONL 里的相对音频路径按训练进程当前工作目录解析；若不用本包的 \`finetune_voicenote.sh\`，请先 \`cd\` 到本导出包根目录，或把 JSONL 的 \`source\` 改成绝对路径。

本导出包已经生成 JSONL，不需要再运行 \`sensevoice2jsonl\`。

## 上传 OSS

导出结果是一个 zip 文件，直接上传整个 zip 即可，例如：

\`\`\`bash
/Users/jamesli/Documents/tools/ossutil-2.3.0-mac-arm64/ossutil \\
  -c ~/Documents/tools/ossutil-2.3.0-mac-arm64/.ossutilconfig \\
  cp /path/to/${path.basename(zipPath)} oss://voice-note-src/ \\
  --region cn-shanghai \\
  -e oss-cn-shanghai.aliyuncs.com
\`\`\`
`, 'utf8')

    createZipFromDirectory(packagePath, zipPath)
    log.info('[history] exported training package zip', { zipPath, count: selectedRecords.length })
    return {
      ok: true,
      packagePath: zipPath,
      zipPath,
      count: selectedRecords.length,
      files,
      message: `已导出 ${selectedRecords.length} 条训练样本 ZIP`
    }
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true })
  }
}

async function clearVoiceHistory(): Promise<{ historyPath: string; records: VoiceHistoryRecord[] }> {
  const historyPath = ensureHistoryDir(getConfig().historyPath)
  let entries: string[] = []
  try {
    entries = fs.readdirSync(historyPath)
  } catch {
    return { historyPath, records: [] }
  }

  for (const entry of entries) {
    const target = path.join(historyPath, entry)
    try {
      await shell.trashItem(target)
    } catch (error) {
      log.warn('[history] trash failed, removing directly', { target, error })
      try {
        fs.rmSync(target, { recursive: true, force: true })
      } catch (removeError) {
        log.warn('[history] remove failed', { target, error: removeError })
      }
    }
  }

  return listVoiceHistory()
}

async function decodePartial(): Promise<void> {
  if (!isRecording || partialDecodeBusy || audioSampleCount < 16000 * 0.6) return
  // 微调版 FunASR ONNX / Qwen3-ASR 都是离线 Python 推理，加载后最终识别即可；
  // 录音过程不做累计音频反复推理，避免卡顿。
  if (getConfig().engine === 'funasr-onnx' || getConfig().engine === 'qwen3-asr') return
  const now = Date.now()
  if (now - lastPartialAt < 900) return
  lastPartialAt = now
  partialDecodeBusy = true
  const snapshot = pcm16ToFloat32(samplesToPcm16FromChunks(false))
  try {
    await ensureRecognizerLoaded()
    const text = sanitizeRecognitionText(await asr.recognize(snapshot, 16000))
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
  const modeAtFinish = voiceSessionMode
  let text = ''
  let inserted = false
  let shouldHoldOverlay = false
  let hasRecognitionError = false
  let finalSamples: Int16Array | null = null

  try {
    if (sampleCount < 16000 * 0.18) {
      sendVoice('voice:status', { message: '录音太短，已取消', tone: 'info' })
      if (voiceSessionMode === 'note') sendNoteStatus('录音太短，已取消', 'info')
    } else {
      finalSamples = trimSilencePcm16(samplesToPcm16FromChunks(true), 16000)
      if (finalSamples.length < 16000 * 0.18) {
        sendVoice('voice:status', { message: '有效语音太短，已取消', tone: 'info' })
        if (voiceSessionMode === 'note') sendNoteStatus('有效语音太短，已取消', 'info')
        shouldHoldOverlay = true
      } else {
        await ensureRecognizerLoaded()
        text = sanitizeRecognitionText(await asr.recognizePcm16(finalSamples, 16000))
        if (!text) text = lastPartialText
        if (text) {
          sendVoice('voice:partial', { text, elapsedMs })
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
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.error('[asr] final failed', message)
    sendVoice('voice:status', { message, tone: 'error' })
    if (voiceSessionMode === 'note') sendNoteStatus(message, 'error')
    shouldHoldOverlay = true
    hasRecognitionError = true
  } finally {
    if (text && finalSamples) {
      saveVoiceHistoryRecord({ samples: finalSamples, text, elapsedMs, mode: modeAtFinish, inserted })
    }
    if (text) sendVoice('voice:final', { text, elapsedMs, inserted })
    voiceSessionMode = 'paste'
    const hideDelay = text ? 850 : hasRecognitionError ? 3200 : shouldHoldOverlay ? 1500 : 650
    setTimeout(() => {
      hideVoiceWindow()
      resetAudioBuffer()
    }, hideDelay)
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
      const now = Date.now()
      if (now < hotkeyReadyAt) {
        log.info('[hotkey] keydown ignored: startup grace', { now, hotkeyReadyAt })
        return
      }
      if (hotkeyStopTimer) {
        // 部分键盘/系统会在长按 Option 时发出极短的 keyup/keydown 抖动。
        // 如果这里不吞掉，旧会话会先停掉、随后又开新会话，看起来就是两个识别框先后闪出。
        clearPendingHotkeyStop()
        rightOptionDown = true
        log.info('[hotkey] keydown absorbed: stop debounce', { seq: voiceSessionSeq, audioSampleCount })
        return
      }
      if (rightOptionDown) return
      if (now - lastRightOptionUpAt < hotkeyRetriggerGuardMs) return
      rightOptionDown = true
      log.info('[hotkey] keydown', { seq: voiceSessionSeq, isRecording, isStartingVoiceSession, isAwaitingAudioFinish })
      requestMicPrewarm()
      scheduleHotkeyStart()
    })
    uIOhook.on('keyup', (event: { keycode: number }) => {
      if (event.keycode !== rightOption) return
      if (!rightOptionDown && !isRecording && !hotkeyStartTimer) return
      rightOptionDown = false
      lastRightOptionUpAt = Date.now()
      log.info('[hotkey] keyup', { seq: voiceSessionSeq, isRecording, isStartingVoiceSession, isAwaitingAudioFinish, audioSampleCount })
      scheduleHotkeyStop()
    })
    uIOhook.start()
    hookStarted = true
    hotkeyReadyAt = Date.now() + hotkeyStartupGraceMs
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
  const isQwen = config.engine === 'qwen3-asr'
  const scriptName = isFunasr
    ? 'download-funasr-onnx-model.sh'
    : isQwen
      ? 'download-qwen3-asr-model.sh'
      : 'download-sensevoice-small.sh'
  const script = path.join(app.getAppPath(), 'scripts', scriptName)
  if (!fs.existsSync(script)) return { ok: false, message: `下载脚本不存在：${script}` }

  sendMain('model:download-log', {
    line: isFunasr
      ? '开始下载微调 FunASR ONNX 模型…'
      : isQwen
        ? '开始下载 Qwen3-ASR-0.6B 模型…'
        : '开始下载 sherpa-onnx SenseVoice Small 模型…'
  })
  downloadProcess = spawn('bash', [script], {
    cwd: app.getAppPath(),
    env: {
      ...process.env,
      VOICENOTE_MODEL_DIR: path.join(app.getAppPath(), 'models', 'sensevoice-small', modelRepoName),
      VOICENOTE_FUNASR_MODEL_DIR: path.join(app.getAppPath(), 'models', 'sensevoice-onnx-custom', 'v1.0.0'),
      VOICENOTE_QWEN_ASR_MODEL_DIR: path.join(app.getAppPath(), 'models', 'qwen3-asr', 'Qwen3-ASR-0.6B')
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
      : isQwen
        ? path.join(app.getAppPath(), 'models', 'qwen3-asr', 'Qwen3-ASR-0.6B')
        : path.join(app.getAppPath(), 'models', 'sensevoice-small', modelRepoName)
    if (ok) saveConfig(isFunasr
      ? { engine: 'funasr-onnx', modelPath: defaultPath, funasrModelPath: defaultPath, funasrQuantize: true }
      : isQwen
        ? { engine: 'qwen3-asr', modelPath: defaultPath, qwenAsrModelPath: defaultPath, funasrQuantize: true }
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
ipcMain.handle('note:workspace', () => getNoteWorkspacePayload())
ipcMain.handle('note:choose-workspace', async () => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined as any, {
    title: '选择 Markdown 工作目录',
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || !result.filePaths[0]) return null
  const workspacePath = ensureWorkspaceDir(result.filePaths[0])
  const currentNotePath = getDefaultNoteFilePath(workspacePath)
  persistConfigPatch({ workspacePath, currentNotePath }, false)
  return loadNoteFile(currentNotePath)
})
ipcMain.handle('note:load', (_event, filePath?: string) => loadNoteFile(typeof filePath === 'string' ? filePath : undefined))
ipcMain.handle('note:save', (_event, content: string, filePath?: string) => saveNoteFile(typeof content === 'string' ? content : '', typeof filePath === 'string' ? filePath : undefined))
ipcMain.handle('note:new-file', (_event, parentDir?: string, name?: string) => createNoteFile(typeof parentDir === 'string' ? parentDir : undefined, typeof name === 'string' ? name : '未命名.md'))
ipcMain.handle('note:new-folder', (_event, parentDir?: string, name?: string) => createNoteDirectory(typeof parentDir === 'string' ? parentDir : undefined, typeof name === 'string' ? name : '新建文件夹'))
ipcMain.handle('note:rename', (_event, targetPath: string, nextName: string) => renameNoteEntry(targetPath, nextName))
ipcMain.handle('note:delete', (_event, targetPath: string) => deleteNoteEntry(targetPath))
ipcMain.handle('note:search', (_event, query: string, rootPath?: string) => searchNoteFiles(typeof query === 'string' ? query : '', typeof rootPath === 'string' ? rootPath : undefined))
ipcMain.handle('note:reveal', async (_event, targetPath?: string) => {
  const workspacePath = ensureWorkspaceDir(getConfig().workspacePath)
  const file = targetPath && isPathInside(workspacePath, targetPath) ? targetPath : getNoteFilePath()
  if (!fs.existsSync(file) && file.toLowerCase().endsWith('.md')) saveNoteFile(getDefaultNoteContent(), file)
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) await shell.openPath(file)
  else shell.showItemInFolder(file)
  return true
})
ipcMain.handle('history:list', () => listVoiceHistory())
ipcMain.handle('history:choose-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined as any, {
    title: '选择语音历史记录目录',
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || !result.filePaths[0]) return null
  const historyPath = ensureHistoryDir(result.filePaths[0])
  persistConfigPatch({ historyPath }, false)
  return listVoiceHistory()
})
ipcMain.handle('history:open-directory', async () => {
  const dir = ensureHistoryDir(getConfig().historyPath)
  await shell.openPath(dir)
  return true
})
ipcMain.handle('history:clear', () => clearVoiceHistory())
ipcMain.handle('history:update-record', (_event, id: string, patch: VoiceHistoryRecordPatch) => (
  updateVoiceHistoryRecord(typeof id === 'string' ? id : '', patch && typeof patch === 'object' ? patch : {})
))
ipcMain.handle('history:get-audio', (_event, id: string) => getVoiceHistoryAudio(typeof id === 'string' ? id : ''))
ipcMain.handle('history:delete-record', (_event, id: string) => deleteVoiceHistoryRecord(typeof id === 'string' ? id : ''))
ipcMain.handle('history:export-training-package', (_event, ids: string[]) => (
  exportVoiceHistoryTrainingPackage(Array.isArray(ids) ? ids : [])
))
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
  sendVoice('voice:begin', { startedAt: Date.now() })
  sendVoice('voice:partial', { text: '按住右 Option 开始语音输入，松开后自动上屏。', elapsedMs: 0 })
  setTimeout(() => {
    armVoiceWindow()
    showVoiceWindow()
  }, 40)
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

ipcMain.on('voice:capture-ready', () => {
  // getUserMedia 成功不代表已经采到音频。这里绝不显示窗口；
  // 等 voice:audio-chunk 收到第一批真实麦克风样本后再 show，避免麦克风未启动前闪出一个假识别框。
  if (!isRecording) return
  log.info('[voice] capture-ready', { seq: voiceSessionSeq, audioSampleCount })
  sendVoice('voice:status', { message: '麦克风准备中…', tone: 'info' })
})
ipcMain.on('voice:capture-failed', (_event, message: string) => {
  log.error('[voice] capture failed', message)
  isRecording = false
  isStartingVoiceSession = false
  isAwaitingAudioFinish = false
  voiceSessionSeq += 1
  foregroundAppAtSessionStart = null
  armVoiceWindow()
  showVoiceWindow()
  sendVoice('voice:status', { message, tone: 'error' })
  setTimeout(hideVoiceWindow, 3200)
})
ipcMain.on('voice:audio-chunk', (_event, payload: { samples?: ArrayLike<number>; sampleRate?: number }) => {
  if (!isRecording || !payload?.samples?.length) return
  const wasEmpty = audioSampleCount === 0
  // Renderer already resamples to 16 kHz. Keep sampleRate in payload for future extension.
  appendAudioSamples(payload.samples)
  if (wasEmpty) log.info('[voice] first audio chunk', { seq: voiceSessionSeq, samples: payload.samples.length, audioSampleCount })
  showVoiceWindowAfterAudioStarted()
  void decodePartial()
})
ipcMain.on('voice:audio-finished', () => {
  if (!isAwaitingAudioFinish) return
  void finishRecognitionAndInsert()
})

if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    app.setName(appDisplayName)
    registerVoiceHistoryAudioProtocol()
    applyAppIcon(true)

    createMainWindow()
    setTimeout(() => {
      ensureVoiceWindowReady().catch((error) => log.warn('[voice-window] preload failed', error))
    }, 400)
    setTimeout(() => applyAppIcon(), 250)
    setTimeout(() => applyAppIcon(true), 1200)
    registerRightOptionHook()
    scheduleRecognizerPreload('startup', getStartupPreloadDelayMs())

    if (process.platform === 'darwin') {
      systemPreferences.askForMediaAccess('microphone').catch(() => false)
    }

    app.on('activate', () => {
      createMainWindow()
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
  clearPendingHotkeyStart()
  clearPendingHotkeyStop()
  if (downloadProcess) downloadProcess.kill()
  asr.unload()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
