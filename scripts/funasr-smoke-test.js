#!/usr/bin/env node
const path = require('path')
const fs = require('fs')
const { VoiceRecognitionService } = require('../dist/main/VoiceRecognitionService.js')

const modelPath = path.resolve(process.env.VOICENOTE_FUNASR_MODEL_DIR || path.resolve(__dirname, '..', 'models/sensevoice-onnx-custom/v1.0.0'))
const wavPath = path.resolve(process.env.VOICENOTE_TEST_WAV || path.resolve(__dirname, '..', 'models/sensevoice-small/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/test_wavs/zh.wav'))
const funasrQuantize = true

function readWavPcm16(file) {
  const buffer = fs.readFileSync(file)
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`invalid wav: ${file}`)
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
  if (dataStart < 0 || bitsPerSample !== 16) throw new Error(`unsupported wav: ${file}`)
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

;(async () => {
  const service = new VoiceRecognitionService()
  const check = service.checkModel(modelPath, 'funasr-onnx', { funasrQuantize })
  console.log('[funasr-smoke] model:', check.message)
  if (!check.ok) throw new Error(check.message)
  if (!String(check.modelFile || '').endsWith('model_quant.onnx')) {
    throw new Error(`expected small quantized model_quant.onnx, got: ${check.modelFile}`)
  }

  const wav = readWavPcm16(wavPath)
  await service.load({
    engine: 'funasr-onnx',
    modelPath,
    language: 'zh',
    useInverseTextNormalization: true,
    funasrQuantize,
  })
  const start = Date.now()
  const text = await service.recognizePcm16(wav.samples, wav.sampleRate)
  const elapsed = Date.now() - start
  console.log(`[funasr-smoke] text: ${text}`)
  console.log(`[funasr-smoke] elapsed: ${elapsed}ms`)
  service.unload()
  if (!text) throw new Error('empty transcription')
  console.log('[funasr-smoke] PASS')
})().catch((error) => {
  console.error('[funasr-smoke] FAIL', error)
  process.exit(1)
})
