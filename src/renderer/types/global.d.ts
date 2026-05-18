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
      loadNote: () => Promise<{ content: string; path: string; updatedAt: number }>
      saveNote: (content: string) => Promise<{ ok: boolean; path: string; savedAt: number }>
      revealNoteFile: () => Promise<boolean>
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
    engine: 'sherpa' | 'funasr-onnx'
    modelPath: string
    sherpaModelPath: string
    funasrModelPath: string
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
}
