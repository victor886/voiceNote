export {}

declare global {
  interface Window {
    voiceIme: {
      getConfig: () => Promise<AppConfig>
      saveConfig: (config: Partial<AppConfig>) => Promise<AppConfig>
      chooseModelDirectory: () => Promise<string | null>
      openModelDirectory: (modelPath?: string) => Promise<boolean>
      checkModel: (modelPath?: string, engine?: AppConfig['engine']) => Promise<ModelCheckResult>
      reloadRecognizer: () => Promise<{ ok: boolean; message: string }>
      runSelfTest: () => Promise<{ ok: boolean; text: string; elapsedMs: number; message: string }>
      downloadModel: () => Promise<{ ok: boolean; message: string }>
      getNoteWorkspace: () => Promise<{ workspacePath: string; currentNotePath: string; tree: NoteTreeItem[] }>
      chooseNoteWorkspace: () => Promise<NoteFilePayload | null>
      loadNote: (filePath?: string) => Promise<NoteFilePayload>
      saveNote: (content: string, filePath?: string) => Promise<{ ok: boolean; path: string; savedAt: number; tree: NoteTreeItem[] }>
      createNoteFile: (parentDir?: string, name?: string) => Promise<NoteFilePayload>
      createNoteFolder: (parentDir?: string, name?: string) => Promise<{ ok: boolean; path: string; tree: NoteTreeItem[] }>
      renameNoteEntry: (targetPath: string, nextName: string) => Promise<{ ok: boolean; path: string; tree: NoteTreeItem[]; currentNotePath: string }>
      deleteNoteEntry: (targetPath: string) => Promise<{ ok: boolean; tree: NoteTreeItem[]; currentNotePath: string }>
      searchNotes: (query: string, rootPath?: string) => Promise<{ query: string; rootPath: string; results: NoteSearchResult[] }>
      revealNoteFile: (targetPath?: string) => Promise<boolean>
      listVoiceHistory: () => Promise<{ historyPath: string; records: VoiceHistoryRecord[] }>
      chooseVoiceHistoryDirectory: () => Promise<{ historyPath: string; records: VoiceHistoryRecord[] } | null>
      openVoiceHistoryDirectory: () => Promise<boolean>
      clearVoiceHistory: () => Promise<{ historyPath: string; records: VoiceHistoryRecord[] }>
      updateVoiceHistoryRecord: (id: string, patch: { text?: string; language?: VoiceTrainingLanguage; emotion?: VoiceTrainingEmotion }) => Promise<{ historyPath: string; records: VoiceHistoryRecord[] }>
      getVoiceHistoryAudio: (id: string) => Promise<VoiceHistoryAudioResult>
      deleteVoiceHistoryRecord: (id: string) => Promise<{ historyPath: string; records: VoiceHistoryRecord[] }>
      exportVoiceHistoryTrainingPackage: (ids: string[]) => Promise<VoiceHistoryExportResult | null>
      getPermissionStatus: () => Promise<{ microphone: 'unknown' | 'granted' | 'denied' | 'restricted' | 'not-determined'; accessibility: boolean }>
      requestAccessibilityPermission: () => Promise<boolean>
      showVoiceOverlayDemo: () => Promise<boolean>
      startNoteDictation: () => Promise<{ ok: boolean; message: string }>
      stopNoteDictation: () => Promise<{ ok: boolean; message: string }>
      sendAudioChunk: (samples: ArrayLike<number>, sampleRate: number) => void
      audioCaptureReady: () => void
      audioCaptureFailed: (message: string) => void
      audioCaptureFinished: () => void
      cancelVoice: () => Promise<boolean>
      hideVoiceWindow: () => Promise<boolean>
      onVoiceBegin: (callback: (payload: { startedAt: number }) => void) => () => void
      onVoiceMicPrewarm: (callback: () => void) => () => void
      onVoiceEndRequest: (callback: () => void) => () => void
      onVoiceCancel: (callback: () => void) => () => void
      onVoiceStatus: (callback: (payload: { message: string; tone?: 'info' | 'success' | 'error' }) => void) => () => void
      onVoicePartial: (callback: (payload: { text: string; elapsedMs: number }) => void) => () => void
      onVoiceFinal: (callback: (payload: { text: string; elapsedMs: number; inserted: boolean }) => void) => () => void
      onNoteDictationFinal: (callback: (payload: { text: string; elapsedMs: number }) => void) => () => void
      onNoteDictationStatus: (callback: (payload: { message: string; tone?: 'info' | 'success' | 'error' }) => void) => () => void
      onModelDownloadLog: (callback: (payload: { line: string; done?: boolean; ok?: boolean }) => void) => () => void
    }
  }

  interface AppConfig {
    engine: 'sherpa' | 'funasr-onnx' | 'qwen3-asr'
    modelPath: string
    sherpaModelPath: string
    funasrModelPath: string
    qwenAsrModelPath: string
    workspacePath: string
    currentNotePath: string
    historyPath: string
    funasrQuantize: boolean
    hotwordsPath?: string
    language: 'auto' | 'zh' | 'en' | 'ja' | 'ko' | 'yue'
    useInverseTextNormalization: boolean
    hotkeyLabel: string
  }

  interface ModelCheckResult {
    ok: boolean
    modelPath: string
    modelFile?: string
    tokensFile?: string
    engine?: AppConfig['engine']
    sizeText?: string
    message: string
  }

  interface NoteTreeItem {
    name: string
    path: string
    type: 'file' | 'directory'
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

  interface NoteSearchResult {
    path: string
    name: string
    directory: string
    count: number
    snippets: string[]
  }

  interface VoiceHistoryRecord {
    id: string
    createdAt: string
    language: string
    emotion?: VoiceTrainingEmotion | string
    event?: string
    engine: AppConfig['engine']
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

  type VoiceTrainingLanguage = 'zh' | 'en' | 'yue' | 'ja' | 'ko'
  type VoiceTrainingEmotion = 'HAPPY' | 'SAD' | 'ANGRY' | 'NEUTRAL' | 'FEARFUL' | 'DISGUSTED' | 'SURPRISED'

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
}
