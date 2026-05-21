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
  getNoteWorkspace: () => ipcRenderer.invoke('note:workspace'),
  chooseNoteWorkspace: () => ipcRenderer.invoke('note:choose-workspace'),
  loadNote: (filePath?: string) => ipcRenderer.invoke('note:load', filePath),
  saveNote: (content: string, filePath?: string) => ipcRenderer.invoke('note:save', content, filePath),
  createNoteFile: (parentDir?: string, name?: string) => ipcRenderer.invoke('note:new-file', parentDir, name),
  createNoteFolder: (parentDir?: string, name?: string) => ipcRenderer.invoke('note:new-folder', parentDir, name),
  renameNoteEntry: (targetPath: string, nextName: string) => ipcRenderer.invoke('note:rename', targetPath, nextName),
  deleteNoteEntry: (targetPath: string) => ipcRenderer.invoke('note:delete', targetPath),
  searchNotes: (query: string, rootPath?: string) => ipcRenderer.invoke('note:search', query, rootPath),
  revealNoteFile: (targetPath?: string) => ipcRenderer.invoke('note:reveal', targetPath),
  listVoiceHistory: () => ipcRenderer.invoke('history:list'),
  chooseVoiceHistoryDirectory: () => ipcRenderer.invoke('history:choose-directory'),
  openVoiceHistoryDirectory: () => ipcRenderer.invoke('history:open-directory'),
  clearVoiceHistory: () => ipcRenderer.invoke('history:clear'),
  updateVoiceHistoryRecord: (id: string, patch: unknown) => ipcRenderer.invoke('history:update-record', id, patch),
  getVoiceHistoryAudio: (id: string) => ipcRenderer.invoke('history:get-audio', id),
  deleteVoiceHistoryRecord: (id: string) => ipcRenderer.invoke('history:delete-record', id),
  exportVoiceHistoryTrainingPackage: (ids: string[]) => ipcRenderer.invoke('history:export-training-package', ids),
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
  onVoiceMicPrewarm: (callback: () => void) => on('voice:mic-prewarm', callback),
  onVoiceEndRequest: (callback: () => void) => on('voice:end-request', callback),
  onVoiceCancel: (callback: () => void) => on('voice:cancelled', callback),
  onVoiceStatus: (callback: (payload: { message: string; tone?: 'info' | 'success' | 'error' }) => void) => on('voice:status', callback),
  onVoicePartial: (callback: (payload: { text: string; elapsedMs: number }) => void) => on('voice:partial', callback),
  onVoiceFinal: (callback: (payload: { text: string; elapsedMs: number; inserted: boolean }) => void) => on('voice:final', callback),
  onNoteDictationFinal: (callback: (payload: { text: string; elapsedMs: number }) => void) => on('note:dictation-final', callback),
  onNoteDictationStatus: (callback: (payload: { message: string; tone?: 'info' | 'success' | 'error' }) => void) => on('note:dictation-status', callback),
  onModelDownloadLog: (callback: (payload: { line: string; done?: boolean; ok?: boolean }) => void) => on('model:download-log', callback)
})
