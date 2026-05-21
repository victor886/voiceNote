# voiceNote

macOS 本地语音 Markdown 记事本。打开就是一张 Markdown 白纸；按住 **右 Option** 说话，松开后本地识别并自动插入当前光标位置。

> 当前默认识别引擎已经确定为 **Qwen3-ASR / Qwen3-ASR-0.6B**。SenseVoice / FunASR 仅作为备用方案保留。

## 新 Mac 从零安装（推荐流程）

### 1. 准备基础环境

需要：

- macOS Apple Silicon
- Node.js 18+
- npm
- Conda / Miniconda（推荐，用来隔离 Qwen-ASR 的 Python 依赖）

如果还没有 conda，先安装 Miniconda；如果已经有 conda，直接进入下一步。

### 2. 拉代码并安装 Node 依赖

```bash
git clone git@github.com:victor886/voiceNote.git voiceNote
cd voiceNote
npm install
```

如果新电脑还没配 GitHub SSH key，也可以用 HTTPS：

```bash
git clone https://github.com/victor886/voiceNote.git voiceNote
cd voiceNote
npm install
```

### 3. 创建 Qwen-ASR Python 环境

```bash
conda create -n voicenote python=3.10 -y
conda activate voicenote
```

### 4. 安装 Qwen-ASR 运行依赖

```bash
npm run setup-qwen-runtime
```

脚本会优先使用：

1. `VOICENOTE_PYTHON` 指定的 Python
2. `~/miniconda3/envs/voicenote/bin/python`
3. `~/anaconda3/envs/voicenote/bin/python`
4. 当前激活的 conda 环境
5. 项目 `.venv`
6. 系统 `python3`

如果你想固定解释器，可以设置：

```bash
export VOICENOTE_PYTHON="$HOME/miniconda3/envs/voicenote/bin/python"
```

### 5. 下载 Qwen3-ASR 模型

```bash
npm run download-qwen-model
```

默认下载到：

```text
models/qwen3-asr/Qwen3-ASR-0.6B/
```

模型目录不提交 git，新电脑必须下载一次。也可以用已有模型目录：

```bash
export VOICENOTE_QWEN_ASR_MODEL_DIR="/path/to/Qwen3-ASR-0.6B"
```

### 6. 自检

```bash
npm run test:qwen-smoke
npm run type-check
```

看到 `PASS` 就说明 Qwen-ASR 可以正常加载和识别。

### 7. 启动开发版

```bash
npm run dev
```

启动后需要给权限：

1. macOS 麦克风权限：允许 Electron / voiceNote 使用麦克风。
2. 系统设置 → 隐私与安全性 → 辅助功能：勾选 Electron / voiceNote，用于监听右 Option。
3. 如需自动粘贴到其它 App，macOS 可能还会弹出自动化权限，允许即可。

## 日常使用

- 按住 **右 Option** 开始录音。
- 松开 **右 Option** 后停止采集，识别完成后自动插入原光标位置。
- 松开后麦克风只短暂保温，然后自动释放，避免系统长期显示正在使用麦克风。
- 主界面右上角「语音」按钮也可以在笔记内开始/结束听写。

## Qwen-ASR 热词

热词文件：

```text
scripts/qwen3_hotwords.txt
```

当前只保留这 9 个项目术语：

```text
ASR
Hackthon
STT
TTS
Voicebot
Impl
Dialogue
Arc Mutex
GUGPU
```

当前热词机制：

- 不调用外部 LLM。
- 不把长热词提示塞进 Qwen prompt，避免输出整段热词列表。
- 识别后只做轻量本地规则纠正，例如：
  - `asr` → `ASR`
  - `t t s` → `TTS`
  - `ArcMutex` → `Arc Mutex`
  - `G U G P U` → `GUGPU`

如果要让 `Hackthon`、`Voicebot` 这类词更稳定，建议采集多条真实发音数据做微调，而不是继续加过多硬编码别名。

## 常用命令

```bash
npm run dev                 # 开发启动
npm run type-check          # TypeScript 检查
npm run build               # 生产构建
npm run test:qwen-smoke     # Qwen3-ASR smoke test
npm run test:electron-start # Electron 主窗口启动检查
npm run package-mac         # 打包 macOS dmg
```

备用模型命令：

```bash
npm run setup-funasr-runtime
npm run download-funasr-model
npm run test:funasr-smoke

npm run download-model
npm run test:smoke
```

## 模型目录说明

### 默认：Qwen3-ASR 本地模型

```text
models/qwen3-asr/Qwen3-ASR-0.6B/
├── config.json
├── *.safetensors
└── ...
```

安装/下载/自检：

```bash
conda activate voicenote
npm run setup-qwen-runtime
npm run download-qwen-model
npm run test:qwen-smoke
```

### 备用：FunASR ONNX 自定义量化模型

```text
models/sensevoice-onnx-custom/v1.0.0/
├── model_quant.onnx
├── config.yaml
├── am.mvn
├── tokens.json
└── chn_jpn_yue_eng_ko_spectok.bpe.model
```

```bash
npm run setup-funasr-runtime
npm run download-funasr-model
npm run test:funasr-smoke
```

### 备用：官方 SenseVoice Small int8 模型

```text
models/sensevoice-small/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/
├── model.int8.onnx
├── tokens.txt
└── test_wavs/zh.wav
```

```bash
npm run download-model
npm run test:smoke
```

## 训练数据导出 / OSS 上传

历史识别会保存 wav、txt、json，后续可以在历史页导出训练 zip。

上传 OSS 示例：

```bash
/Users/jamesli/Documents/tools/ossutil-2.3.0-mac-arm64/ossutil \
  -c ~/Documents/tools/ossutil-2.3.0-mac-arm64/.ossutilconfig \
  cp "/path/to/sensevoice-training-xxx.zip" oss://voice-note-src/ \
  --region cn-shanghai \
  -e oss-cn-shanghai.aliyuncs.com
```

## 架构文件

```text
src/renderer/components/Notepad.tsx      Markdown 记事本主界面
src/renderer/components/Settings.tsx     设置页：模型、权限、自检
src/renderer/components/VoiceOverlay.tsx 悬浮录音/识别状态条、麦克风采集
src/main/main.ts                         Electron 窗口、右 Option 热键、笔记保存、上屏逻辑
src/main/VoiceRecognitionService.ts      sherpa / FunASR ONNX / Qwen3-ASR 统一识别服务
scripts/qwen3_asr_worker.py              常驻 Python worker，加载 Qwen3-ASR 本地模型
scripts/qwen3_hotwords.txt               Qwen-ASR 热词列表
```

## 常见问题

### `No module named 'qwen_asr'`

说明 app 没用到正确 Python 环境，执行：

```bash
conda activate voicenote
npm run setup-qwen-runtime
export VOICENOTE_PYTHON="$HOME/miniconda3/envs/voicenote/bin/python"
npm run test:qwen-smoke
```

### 启动后提示模型不存在

执行：

```bash
npm run download-qwen-model
```

或者在设置页选择本地 `Qwen3-ASR-0.6B` 模型目录。

### 右 Option 没反应

去 macOS：系统设置 → 隐私与安全性 → 辅助功能，勾选 Electron / voiceNote，然后重启 app。

### 识别很慢

第一次加载 Qwen3-ASR 会慢一些，加载完成后 Python worker 会常驻。演示前建议先运行一次：

```bash
npm run test:qwen-smoke
npm run dev
```
