import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CheckCircle2, FolderOpen, Gauge, Loader2, ShieldCheck } from 'lucide-react'

const defaultConfig: AppConfig = {
  engine: 'qwen3-asr',
  modelPath: '',
  sherpaModelPath: '',
  funasrModelPath: '',
  qwenAsrModelPath: '',
  workspacePath: '',
  currentNotePath: '',
  historyPath: '',
  funasrQuantize: true,
  hotwordsPath: '',
  language: 'zh',
  useInverseTextNormalization: true,
  hotkeyLabel: '右 Option（长按）'
}

function classNames(...items: Array<string | false | null | undefined>) {
  return items.filter(Boolean).join(' ')
}

export function Settings() {
  const [config, setConfig] = useState<AppConfig>(defaultConfig)
  const [modelCheck, setModelCheck] = useState<ModelCheckResult | null>(null)
  const [permission, setPermission] = useState<{ microphone: string; accessibility: boolean } | null>(null)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [selfTest, setSelfTest] = useState<{ ok: boolean; text: string; elapsedMs: number; message: string } | null>(null)

  const modelReady = !!modelCheck?.ok
  const subtitle = useMemo(() => modelCheck?.message || '正在检测本地量化模型…', [modelCheck])
  const engineLabel = config.engine === 'funasr-onnx'
    ? '微调量化 FunASR'
    : config.engine === 'qwen3-asr'
      ? 'Qwen3-ASR'
      : '原版 SenseVoice int8'

  const refresh = async (nextConfig?: AppConfig) => {
    const cfg = nextConfig || await window.voiceIme.getConfig()
    const normalized = { ...cfg, engine: cfg.engine || 'qwen3-asr', funasrQuantize: true }
    setConfig(normalized)
    const [check, perms] = await Promise.all([
      window.voiceIme.checkModel(normalized.modelPath, normalized.engine),
      window.voiceIme.getPermissionStatus()
    ])
    setModelCheck(check)
    setPermission(perms)
  }

  useEffect(() => {
    void refresh()
  }, [])

  const save = async (patch?: Partial<AppConfig>) => {
    setLoading(true)
    try {
      const saved = await window.voiceIme.saveConfig({ ...config, funasrQuantize: true, ...(patch || {}) })
      await refresh(saved)
      setMessage('设置已保存')
    } finally {
      setLoading(false)
    }
  }

  const chooseDir = async () => {
    const dir = await window.voiceIme.chooseModelDirectory()
    if (!dir) return
    const patch = config.engine === 'funasr-onnx'
      ? { modelPath: dir, funasrModelPath: dir }
      : config.engine === 'qwen3-asr'
        ? { modelPath: dir, qwenAsrModelPath: dir }
        : { modelPath: dir, sherpaModelPath: dir }
    setConfig((prev) => ({ ...prev, ...patch }))
    await save(patch)
  }

  const switchEngine = async (engine: AppConfig['engine']) => {
    const modelPath = engine === 'funasr-onnx'
      ? (config.funasrModelPath || config.modelPath)
      : engine === 'qwen3-asr'
        ? (config.qwenAsrModelPath || config.modelPath)
      : (config.sherpaModelPath || config.modelPath)
    const patch = { engine, modelPath, funasrQuantize: true }
    setConfig((prev) => ({ ...prev, ...patch }))
    await save(patch)
  }

  const runSelfTest = async () => {
    setLoading(true)
    setSelfTest(null)
    setMessage('正在检测模型…')
    try {
      const result = await window.voiceIme.runSelfTest()
      setSelfTest(result)
      setMessage(result.message)
    } finally {
      setLoading(false)
    }
  }

  const requestAccessibility = async () => {
    await window.voiceIme.requestAccessibilityPermission()
    setMessage('请在系统设置里给「voiceNote / Electron」勾选辅助功能权限。')
    setTimeout(() => void refresh(), 1200)
  }

  const chooseHistoryDir = async () => {
    const result = await window.voiceIme.chooseVoiceHistoryDirectory()
    if (!result) return
    const saved = await window.voiceIme.getConfig()
    setConfig(saved)
    setMessage(`历史记录目录已更新：${result.historyPath}`)
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#fbfaf7] text-stone-950">
      <div className="mx-auto flex h-full max-w-[980px] flex-col px-8 pb-4 pt-10">
        <header className="flex h-12 shrink-0 items-center justify-between">
          <button
            type="button"
            onClick={() => { window.location.hash = '#/' }}
            className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-4 py-2 text-sm font-bold text-stone-700 hover:bg-stone-50"
          >
            <ArrowLeft className="h-4 w-4" /> 返回笔记
          </button>
          <div className="text-[13px] font-semibold tracking-[0.24em] text-stone-400">设置</div>
        </header>

        <main className="min-h-0 flex-1 overflow-hidden pb-2 pt-6">
          <div className="h-full overflow-auto rounded-[28px] border border-stone-200 bg-white p-6 shadow-[0_18px_50px_rgba(41,37,36,0.06)]">
            <section className={classNames(
              'rounded-3xl border p-5',
              modelReady ? 'border-emerald-200 bg-emerald-50/60' : 'border-amber-200 bg-amber-50/70'
            )}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-xl font-black">本地量化模型 · {engineLabel}</h1>
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-stone-600">{subtitle}</p>
                  <div className="mt-3 inline-flex rounded-full bg-white/80 px-3 py-1 text-xs font-black text-stone-600">
                    支持 model_quant.onnx / model.int8.onnx / Qwen3-ASR-0.6B 本地模型
                  </div>
                </div>
                <span className={classNames('shrink-0 rounded-full px-3 py-1 text-xs font-black', modelReady ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-white')}>
                  {modelReady ? '可用' : '待配置'}
                </span>
              </div>
            </section>

            <section className="mt-5 rounded-3xl border border-stone-200 p-5">
              <h2 className="font-black">模型路径</h2>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
                <label className="text-sm font-bold text-stone-700">
                  模型选择
                  <select
                    value={config.engine}
                    onChange={(event) => void switchEngine(event.target.value as AppConfig['engine'])}
                    className="mt-2 w-full rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-stone-200"
                  >
                    <option value="funasr-onnx">微调量化 FunASR（model_quant.onnx）</option>
                    <option value="qwen3-asr">Qwen3-ASR（Qwen3-ASR-0.6B）</option>
                    <option value="sherpa">原版 SenseVoice int8（model.int8.onnx）</option>
                  </select>
                </label>
                <div className="md:col-span-2">
                  <div className="text-sm font-bold text-stone-700">模型目录</div>
                  <div className="mt-2 flex gap-2">
                <input
                  value={config.modelPath}
                  onChange={(event) => {
                    const modelPath = event.target.value
                    setConfig(config.engine === 'funasr-onnx'
                      ? { ...config, modelPath, funasrModelPath: modelPath }
                      : config.engine === 'qwen3-asr'
                        ? { ...config, modelPath, qwenAsrModelPath: modelPath }
                        : { ...config, modelPath, sherpaModelPath: modelPath })
                  }}
                  className="min-w-0 flex-1 rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 font-mono text-xs outline-none focus:ring-2 focus:ring-stone-200"
                />
                <button onClick={chooseDir} className="inline-flex items-center gap-2 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-sm font-bold hover:bg-stone-50">
                  <FolderOpen className="h-4 w-4" /> 选择
                </button>
                  </div>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="text-sm font-bold text-stone-700">
                  识别语言
                  <select
                    value={config.language}
                    onChange={(event) => setConfig({ ...config, language: event.target.value as AppConfig['language'] })}
                    className="mt-2 w-full rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-stone-200"
                  >
                    <option value="zh">中文优先</option>
                    <option value="auto">自动识别</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                    <option value="ko">한국어</option>
                    <option value="yue">粤语</option>
                  </select>
                </label>

                <label className="text-sm font-bold text-stone-700">
                  文本规范化
                  <select
                    value={config.useInverseTextNormalization ? '1' : '0'}
                    onChange={(event) => setConfig({ ...config, useInverseTextNormalization: event.target.value === '1' })}
                    className="mt-2 w-full rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-stone-200"
                  >
                    <option value="1">开启：自动标点/数字</option>
                    <option value="0">关闭</option>
                  </select>
                </label>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <button onClick={() => save(config.engine === 'funasr-onnx'
                  ? { engine: config.engine, modelPath: config.modelPath, funasrModelPath: config.modelPath, funasrQuantize: true }
                  : config.engine === 'qwen3-asr'
                    ? { engine: config.engine, modelPath: config.modelPath, qwenAsrModelPath: config.modelPath, funasrQuantize: true }
                  : { engine: config.engine, modelPath: config.modelPath, sherpaModelPath: config.modelPath, funasrQuantize: true })} disabled={loading} className="inline-flex items-center gap-2 rounded-2xl bg-stone-950 px-4 py-3 text-sm font-bold text-white hover:bg-stone-800 disabled:opacity-50">
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} 保存
                </button>
                <button onClick={runSelfTest} disabled={loading || !modelReady} className="inline-flex items-center gap-2 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-sm font-bold hover:bg-stone-50 disabled:opacity-40">
                  <Gauge className="h-4 w-4" /> 检测
                </button>
              </div>
              {message && <p className="mt-3 text-sm font-semibold text-stone-500">{message}</p>}
              {selfTest && (
                <p className={classNames('mt-3 rounded-2xl px-4 py-3 text-sm font-semibold', selfTest.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>
                  {selfTest.message}{selfTest.text ? `：${selfTest.text}` : ''}（{selfTest.elapsedMs}ms）
                </p>
              )}
            </section>

            <section className="mt-5 rounded-3xl border border-stone-200 p-5">
              <h2 className="font-black">训练数据 / 历史记录</h2>
              <p className="mt-2 text-sm leading-6 text-stone-500">
                每次识别完成后会在本地保存一份 wav、txt 和 json 元数据，包含语言、模型、时间和文本，方便后续训练/微调。
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  value={config.historyPath}
                  readOnly
                  className="min-w-0 flex-1 rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 font-mono text-xs outline-none"
                />
                <button onClick={chooseHistoryDir} className="inline-flex items-center gap-2 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-sm font-bold hover:bg-stone-50">
                  <FolderOpen className="h-4 w-4" /> 选择
                </button>
              </div>
            </section>

            <section className="mt-5 rounded-3xl border border-stone-200 p-5">
              <h2 className="flex items-center gap-2 font-black"><ShieldCheck className="h-4 w-4" /> macOS 权限</h2>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-2xl bg-stone-50 p-4">
                  <div className="text-sm font-bold">麦克风</div>
                  <div className={classNames('mt-1 text-sm font-black', permission?.microphone === 'granted' ? 'text-emerald-600' : 'text-amber-600')}>{permission?.microphone || 'unknown'}</div>
                </div>
                <div className="rounded-2xl bg-stone-50 p-4">
                  <div className="text-sm font-bold">辅助功能 / 右 Option</div>
                  <div className={classNames('mt-1 text-sm font-black', permission?.accessibility ? 'text-emerald-600' : 'text-amber-600')}>{permission?.accessibility ? '已授权' : '待授权'}</div>
                </div>
              </div>
              <button onClick={requestAccessibility} className="mt-4 rounded-2xl bg-stone-950 px-4 py-3 text-sm font-bold text-white hover:bg-stone-800">
                打开授权提示
              </button>
            </section>
          </div>
        </main>
      </div>
    </div>
  )
}
