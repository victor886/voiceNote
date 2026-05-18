# voiceNote

一个极简 macOS 本地语音 Markdown 记事本。主界面像 Typora 一样只保留一张白纸：输入 Markdown，按住 **右 Option** 语音听写，内容自动保存到本机 `.md` 文件。

## 演示重点

- **极简笔记界面**：无侧边栏、无复杂功能，打开就是 Markdown 编辑区。
- **本地语音识别**：麦克风音频只在本机处理，不调用云端 API。
- **两条量化模型链路**：
  - 官方 `sherpa-onnx-node` + SenseVoice Small `model.int8.onnx`
  - 自定义 FunASR ONNX + `model_quant.onnx`
- **Mac 可演示**：Electron 主窗口、悬浮听写条、右 Option 全局热键、自动保存、模型自检均已跑通。

## 快速开始

```bash
cd /Users/jamesli/Devspace/voiceNote
npm install
npm run setup-funasr-runtime
npm run download-funasr-model
npm run dev
```

启动后：

1. 给 Electron / voiceNote 授权麦克风。
2. 系统设置 → 隐私与安全性 → 辅助功能：勾选 Electron / voiceNote。
3. 在主界面编辑 Markdown；按住右 Option 说话，松开后自动插入；也可以点击右上角「语音」按钮开始/结束。
4. 设置页只保留必要项：模型路径、语言、文本规范化、权限和自检。

## 模型目录

### FunASR ONNX 自定义量化模型（默认推荐）

```text
models/sensevoice-onnx-custom/v1.0.0/
├── model_quant.onnx
├── config.yaml
├── am.mvn
├── tokens.json
└── chn_jpn_yue_eng_ko_spectok.bpe.model
```

下载/修复：

```bash
npm run setup-funasr-runtime
npm run download-funasr-model
npm run test:funasr-smoke
```

> 演示版固定加载 `model_quant.onnx`，下载脚本会删除同目录下非量化大模型 `model.onnx`，避免误加载 894MB 大模型。

### 官方 SenseVoice Small int8 模型

```text
models/sensevoice-small/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/
├── model.int8.onnx
├── tokens.txt
└── test_wavs/zh.wav
```

下载/自检：

```bash
npm run download-model
npm run test:smoke
```

> 演示版只接受 `model.int8.onnx`，不再回退到非量化 `model.onnx`。

## 常用命令

```bash
npm run type-check          # TypeScript 检查
npm run build               # 生产构建
npm run test:smoke          # sherpa int8 模型 smoke test
npm run test:funasr-smoke   # FunASR 量化模型 smoke test
npm run test:electron-start # Electron 主窗口端到端启动检查
npm run package-mac         # 打包 macOS dmg
```

## 架构

```text
src/renderer/components/Notepad.tsx      极简 Markdown 记事本主界面
src/renderer/components/Settings.tsx     最小化设置界面
src/renderer/components/VoiceOverlay.tsx 悬浮录音/识别状态条
src/main/main.ts                         Electron 窗口、右 Option 热键、笔记保存、上屏逻辑
src/main/VoiceRecognitionService.ts      sherpa / FunASR ONNX 统一识别服务
scripts/funasr_onnx_worker.py            常驻 Python worker，预热量化 ONNX 模型
```

## 性能优化记录

- 音频在 renderer 端降采样到 16k PCM16，主进程按 `Int16Array` chunk 累积，避免长录音数组扩容卡顿。
- FunASR ONNX 使用常驻 Python worker，启动后预热 ONNX Runtime；录音期间不重复整段 partial 推理，松开后做最终识别。
- 固定走量化模型，减少模型体积、内存占用和首次加载压力。
- Markdown 编辑器暂时采用零依赖 `<textarea>`：对明天演示最稳定；后续如需要语法高亮或所见即所得，可再切换 CodeMirror 6 或 Milkdown。
