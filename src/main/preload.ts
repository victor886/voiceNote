import { contextBridge, ipcRenderer } from 'electron'

const on = <T>(channel: string, callback: (payload: T) => void) => {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('voiceIme', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config: unknown) => ipcRenderer.invoke('config:save', config),
  chooseModelDirectory: () => ipcRenderer.invoke('model:choose-directory'),
  openModelDirectory: (modelPath?: string) => ipcRenderer.invoke('model:open-directory', modelPath),
  checkModel: (modelPath?: string, engine?: string) => ipcRenderer.invoke('model:check', modelPath, engine),
  reloadRecognizer: () => ipcRenderer.invoke('asr:reload'),
  runSelfTest: () => ipcRenderer.invoke('asr:self-test'),
  downloadModel: () => ipcRenderer.invoke('model:download'),
  loadNote: () => ipcRenderer.invoke('note:load'),
  saveNote: (content: string) => ipcRenderer.invoke('note:save', content),
  revealNoteFile: () => ipcRenderer.invoke('note:reveal'),
  getPermissionStatus: () => ipcRenderer.invoke('permissions:status'),
  requestAccessibilityPermission: () => ipcRenderer.invoke('permissions:request-accessibility'),
  showVoiceOverlayDemo: () => ipcRenderer.invoke('voice:demo'),
  startNoteDictation: () => ipcRenderer.invoke('voice:start-note'),
  stopNoteDictation: () => ipcRenderer.invoke('voice:stop-note'),
  sendAudioChunk: (samples: ArrayLike<number>, sampleRate: number) => ipcRenderer.send('voice:audio-chunk', { samples, sampleRate }),
  audioCaptureReady: () => ipcRenderer.send('voice:capture-ready'),
  audioCaptureFailed: (message: string) => ipcRenderer.send('voice:capture-failed', message),
  audioCaptureFinished: () => ipcRenderer.send('voice:audio-finished'),
  cancelVoice: () => ipcRenderer.invoke('voice:cancel'),
  hideVoiceWindow: () => ipcRenderer.invoke('voice:hide'),
  onVoiceBegin: (callback: (payload: { startedAt: number }) => void) => on('voice:begin', callback),
  onVoiceEndRequest: (callback: () => void) => on('voice:end-request', callback),
  onVoiceCancel: (callback: () => void) => on('voice:cancelled', callback),
  onVoiceStatus: (callback: (payload: { message: string; tone?: 'info' | 'success' | 'error' }) => void) => on('voice:status', callback),
  onVoicePartial: (callback: (payload: { text: string; elapsedMs: number }) => void) => on('voice:partial', callback),
  onVoiceFinal: (callback: (payload: { text: string; elapsedMs: number; inserted: boolean }) => void) => on('voice:final', callback),
  onNoteDictationFinal: (callback: (payload: { text: string; elapsedMs: number }) => void) => on('note:dictation-final', callback),
  onNoteDictationStatus: (callback: (payload: { message: string; tone?: 'info' | 'success' | 'error' }) => void) => on('note:dictation-status', callback),
  onModelDownloadLog: (callback: (payload: { line: string; done?: boolean; ok?: boolean }) => void) => on('model:download-log', callback)
})
