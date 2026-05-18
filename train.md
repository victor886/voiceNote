# voiceNote / SenseVoice Small 自定义语料训练教程

本文档说明如何用自己的语音语料微调 SenseVoice Small，并导出成 voiceNote 可加载的本地模型目录。

> 2026-05-17 更新：voiceNote 现在支持两种本地推理引擎：
>
> 1. **官方 sherpa-onnx**：`sherpa-onnx-node` 直接加载，模型目录需要 `model.int8.onnx`/`model.onnx` + `tokens.txt`。
> 2. **微调 FunASR ONNX**：Python `funasr-onnx` worker 加载，模型目录需要小模型 `model_quant.onnx` + `config.yaml` + `am.mvn` + `chn_jpn_yue_eng_ko_spectok.bpe.model` + `tokens.json`。
>
> 如果只是为了继续使用微调这套训练/导出链路，优先按 **第 6B 节 FunASR ONNX 导出**；如果想保留 Node 原生推理和录音中的伪流式预览，走 **第 6A 节 sherpa-onnx 导出**。

> sherpa-onnx 引擎的模型目录必须至少包含：
>
> ```text
> model.int8.onnx   # 推荐，Mac CPU 推理快
> # 或 model.onnx
> tokens.txt
> ```
>
> 注意：FunASR 原始 checkpoint 仍然不能直接丢进 voiceNote。需要先导出为 sherpa-onnx 兼容目录，或导出为微调 FunASR ONNX 推理包目录。

---

## 0. 推荐路线

黑客松/项目实用路线：

1. **Mac 本地**：整理语料、切音频、写标注、最终测试 voiceNote。
2. **Linux + NVIDIA GPU**：微调 SenseVoice Small。
3. **导出 ONNX**：
   - sherpa 路线：得到 `model.int8.onnx + tokens.txt`。
   - FunASR ONNX 路线：得到 `model_quant.onnx` 及 `tokens.json` 等配置文件；voiceNote 演示版只加载/保留小模型。
4. **放回 voiceNote**：在设置页切换对应“模型引擎”，再选择新模型目录。

不推荐直接在 Mac 上训练：SenseVoice/FunASR 训练主要面向 PyTorch + CUDA，Mac MPS/CPU 可以尝试跑很小样本，但速度和兼容性都不适合正式训练。

---

## 1. 数据准备

### 1.1 数据量建议

| 目标 | 建议语料量 |
|---|---:|
| 跑通训练流程 | 10～30 分钟 |
| 让项目术语/人名略有提升 | 2～10 小时 |
| 明显领域适配 | 20～100 小时 |
| 稳定生产级效果 | 100 小时以上 |

优先保证标注准确，而不是盲目堆数据。错误标注会显著伤害识别效果。

### 1.2 音频格式建议

建议统一为：

- WAV
- 单声道 mono
- 16 kHz
- 16-bit PCM
- 单条音频建议 3～30 秒，太长先切分

用 `ffmpeg` 转换：

```bash
ffmpeg -i input.mp3 -ac 1 -ar 16000 -sample_fmt s16 output.wav
```

批量转换示例：

```bash
mkdir -p data/wavs_16k
for f in data/raw_audio/*; do
  base=$(basename "$f")
  name="${base%.*}"
  ffmpeg -y -i "$f" -ac 1 -ar 16000 -sample_fmt s16 "data/wavs_16k/${name}.wav"
done
```

### 1.3 标注规范

推荐中文标注规则：

- 和你希望最终上屏的文本风格保持一致。
- 中文可以保留常用标点。
- 数字、日期、英文大小写要统一。
- 不要把明显没说出来的词写进 transcript。
- 背景音乐、咳嗽、笑声等不要乱写成普通文字。

示例：

```text
今天我们讨论 voiceNote 的本地语音输入功能。
请把模型路径设置为 SenseVoice Small 的 ONNX 目录。
```

---

## 2. 生成 FunASR/SenseVoice 训练列表

假设目录结构如下：

```text
sensevoice-workspace/
  data/
    wavs_16k/
      utt_000001.wav
      utt_000002.wav
    list/
      train_wav.scp
      train_text.txt
      val_wav.scp
      val_text.txt
```

### 2.1 `wav.scp`

格式：

```text
音频ID 音频绝对路径或可访问路径
```

示例 `data/list/train_wav.scp`：

```text
utt_000001 /abs/path/sensevoice-workspace/data/wavs_16k/utt_000001.wav
utt_000002 /abs/path/sensevoice-workspace/data/wavs_16k/utt_000002.wav
```

### 2.2 `text.txt`

格式：

```text
音频ID 标注文本
```

示例 `data/list/train_text.txt`：

```text
utt_000001 今天我们讨论 voiceNote 的本地语音输入功能。
utt_000002 请把模型路径设置为 SenseVoice Small 的 ONNX 目录。
```

`val_wav.scp` 和 `val_text.txt` 同理。验证集建议占 5%～10%。

### 2.3 可选标签

SenseVoice 支持语言、情绪、事件标签。中文普通语音最简单可以先不写，让工具自动预测。

如果要手写，格式如下：

`train_text_language.txt`：

```text
utt_000001 <|zh|>
utt_000002 <|zh|>
```

可选语言：

```text
<|zh|> <|en|> <|yue|> <|ja|> <|ko|>
```

`train_emo.txt`：

```text
utt_000001 <|NEUTRAL|>
utt_000002 <|NEUTRAL|>
```

`train_event.txt`：

```text
utt_000001 <|Speech|>
utt_000002 <|Speech|>
```

---

## 3. 安装训练环境

推荐环境：

- Ubuntu 20.04 / 22.04
- Python 3.10
- NVIDIA GPU，显存 12GB 以上更稳
- CUDA 11.8 或 12.x

创建环境：

```bash
conda create -n sensevoice-train python=3.10 -y
conda activate sensevoice-train
python -m pip install -U pip setuptools wheel
```

安装 PyTorch。下面以 CUDA 12.1 为例，实际按你的 CUDA 版本调整：

```bash
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu121
```

安装 FunASR：

```bash
git clone https://github.com/modelscope/FunASR.git
cd FunASR
pip install -e ./
cd ..
```

安装 SenseVoice 源码：

```bash
git clone https://github.com/FunAudioLLM/SenseVoice.git
cd SenseVoice
pip install -r requirements.txt || true
cd ..
```

安装辅助依赖：

```bash
pip install modelscope onnx onnxruntime soundfile librosa sentencepiece
```

检查命令是否可用：

```bash
which funasr || true
python - <<'PY'
import torch
print('torch:', torch.__version__)
print('cuda:', torch.cuda.is_available())
PY
```

---

## 4. 生成 SenseVoice jsonl 数据

进入你的工作目录：

```bash
cd /abs/path/sensevoice-workspace
```

### 4.1 最简方式：只用 wav + text

如果没有语言/情绪/事件标签，用官方 `sensevoice2jsonl` 自动补齐：

```bash
sensevoice2jsonl \
  ++scp_file_list='["data/list/train_wav.scp", "data/list/train_text.txt"]' \
  ++data_type_list='["source", "target"]' \
  ++jsonl_file_out="data/list/train.jsonl" \
  ++model_dir='iic/SenseVoiceSmall'

sensevoice2jsonl \
  ++scp_file_list='["data/list/val_wav.scp", "data/list/val_text.txt"]' \
  ++data_type_list='["source", "target"]' \
  ++jsonl_file_out="data/list/val.jsonl" \
  ++model_dir='iic/SenseVoiceSmall'
```

### 4.2 完整方式：手写语言/情绪/事件标签

```bash
sensevoice2jsonl \
  ++scp_file_list='["data/list/train_wav.scp", "data/list/train_text.txt", "data/list/train_text_language.txt", "data/list/train_emo.txt", "data/list/train_event.txt"]' \
  ++data_type_list='["source", "target", "text_language", "emo_target", "event_target"]' \
  ++jsonl_file_out="data/list/train.jsonl"
```

生成后检查前几行：

```bash
head -n 2 data/list/train.jsonl
head -n 2 data/list/val.jsonl
```

你应该能看到类似字段：

```json
{"key":"utt_000001","source":"/abs/path/utt_000001.wav","target":"今天我们讨论 voiceNote 的本地语音输入功能。","text_language":"<|zh|>","emo_target":"<|NEUTRAL|>","event_target":"<|Speech|>"}
```

---

## 5. 微调 SenseVoice Small

在 `sensevoice-workspace` 下新建训练脚本：

```bash
cat > finetune_sensevoice.sh <<'SH'
#!/usr/bin/env bash
set -euo pipefail

workspace=$(pwd)

# 单卡训练先用 0；多卡例如 "0,1"
export CUDA_VISIBLE_DEVICES=${CUDA_VISIBLE_DEVICES:-"0"}
gpu_num=$(echo "$CUDA_VISIBLE_DEVICES" | awk -F "," '{print NF}')

# ModelScope 模型名；首次运行会自动下载
model_name_or_model_dir=${MODEL_DIR:-"iic/SenseVoiceSmall"}

train_data=${workspace}/data/list/train.jsonl
val_data=${workspace}/data/list/val.jsonl
output_dir=${workspace}/outputs/sensevoice-small-custom
log_file=${output_dir}/train.log
mkdir -p "$output_dir"

# 自动定位 FunASR train_ds.py
train_tool=$(python - <<'PY'
import pathlib, sys
try:
    import funasr
except Exception as e:
    print(e, file=sys.stderr)
    sys.exit(1)
root = pathlib.Path(funasr.__file__).resolve().parent
cands = [root / 'bin' / 'train_ds.py', root.parent / 'funasr' / 'bin' / 'train_ds.py']
for p in cands:
    if p.exists():
        print(p)
        break
else:
    print('train_ds.py not found', file=sys.stderr)
    sys.exit(1)
PY
)

echo "train_tool: $train_tool"
echo "log_file: $log_file"

DISTRIBUTED_ARGS="
  --nnodes ${WORLD_SIZE:-1}
  --nproc_per_node ${gpu_num}
  --node_rank ${RANK:-0}
  --master_addr ${MASTER_ADDR:-127.0.0.1}
  --master_port ${MASTER_PORT:-26669}
"

torchrun $DISTRIBUTED_ARGS "$train_tool" \
  ++model="${model_name_or_model_dir}" \
  ++trust_remote_code=true \
  ++train_data_set_list="${train_data}" \
  ++valid_data_set_list="${val_data}" \
  ++dataset_conf.data_split_num=1 \
  ++dataset_conf.batch_sampler="BatchSampler" \
  ++dataset_conf.batch_size=3000 \
  ++dataset_conf.sort_size=1024 \
  ++dataset_conf.batch_type="token" \
  ++dataset_conf.num_workers=4 \
  ++train_conf.max_epoch=20 \
  ++train_conf.log_interval=10 \
  ++train_conf.resume=true \
  ++train_conf.validate_interval=1000 \
  ++train_conf.save_checkpoint_interval=1000 \
  ++train_conf.keep_nbest_models=10 \
  ++train_conf.avg_nbest_model=5 \
  ++train_conf.use_deepspeed=false \
  ++optim_conf.lr=0.00005 \
  ++output_dir="${output_dir}" \
  2>&1 | tee "${log_file}"
SH

chmod +x finetune_sensevoice.sh
```

开始训练：

```bash
./finetune_sensevoice.sh
```

### 5.1 参数怎么调

常用参数：

| 参数 | 说明 | 建议 |
|---|---|---|
| `dataset_conf.batch_size` | 动态 batch，大致和音频/文本长度相关 | OOM 就从 `3000` 降到 `1500` 或 `800` |
| `optim_conf.lr` | 学习率 | 小数据建议 `5e-5`，大数据可试 `1e-4`/`2e-4` |
| `train_conf.max_epoch` | 最大 epoch | 小数据 10～20；大数据 5～10 起步 |
| `validate_interval` | 验证间隔 step | 小数据可以设小一点，比如 200～500 |
| `save_checkpoint_interval` | 保存间隔 step | 和验证间隔接近即可 |

如果显存充足，可以把 batch 调大，例如 `6000`。官方示例中 SenseVoice finetune 使用过 `batch_size=6000`、`lr=0.0002`，但自定义小语料建议先保守一点。

### 5.2 观察训练日志

```bash
tail -f outputs/sensevoice-small-custom/train.log
```

训练完成后查看输出：

```bash
find outputs/sensevoice-small-custom -maxdepth 2 -type f | sort | tail -50
```

通常你会看到 checkpoint、配置文件、日志、平均后的模型等文件。后续导出时优先使用最终/平均后的模型目录。

---

## 6A. 导出为 voiceNote 可用的 sherpa-onnx 模型

voiceNote 的 **官方 sherpa-onnx** 引擎不能直接加载 FunASR checkpoint。需要用 sherpa-onnx 的 SenseVoice 导出脚本，生成带 metadata 的 `model.onnx`、`model.int8.onnx` 和 `tokens.txt`。

### 6.1 准备导出脚本

在训练机器或 Mac 上均可导出；导出不一定需要 GPU，CPU 可以跑。

```bash
cd /abs/path/sensevoice-workspace

git clone https://github.com/k2-fsa/sherpa-onnx.git
mkdir -p export
cp sherpa-onnx/scripts/sense-voice/export-onnx.py export/export-sensevoice-sherpa.py
```

打开 `export/export-sensevoice-sherpa.py`，找到：

```python
model, params = SenseVoiceSmall.from_pretrained(
    model="iic/SenseVoiceSmall", device="cpu"
)
```

改成你的微调输出目录，例如：

```python
model, params = SenseVoiceSmall.from_pretrained(
    model="/abs/path/sensevoice-workspace/outputs/sensevoice-small-custom", device="cpu"
)
```

如果这里加载失败，常见原因是输出目录缺少原始模型的 tokenizer/config 文件。处理方式：

1. 下载原始模型 `iic/SenseVoiceSmall`。
2. 复制一份原始模型目录。
3. 用微调产物中的最终 checkpoint 覆盖这份目录里的模型权重。
4. 再把 `model=` 指向这份合并后的目录。

原则：导出目录需要同时具备 **模型权重 + config + tokenizer/bpe + cmvn**。

### 6.2 执行导出

`export-onnx.py` 会从当前目录写出 `model.onnx`、`model.int8.onnx`、`tokens.txt`，所以先进入目标目录：

```bash
mkdir -p export/sensevoice-small-custom-sherpa
cd export/sensevoice-small-custom-sherpa

# 让 Python 能 import SenseVoice 仓库里的 model.py
export PYTHONPATH=/abs/path/SenseVoice:$PYTHONPATH

python ../export-sensevoice-sherpa.py
```

导出完成后检查：

```bash
ls -lh
# 期望至少看到：
# model.onnx
# model.int8.onnx
# tokens.txt
```

### 6.3 检查 ONNX metadata

```bash
python - <<'PY'
import onnx
m = onnx.load('model.int8.onnx')
meta = {p.key: p.value for p in m.metadata_props}
for k in ['model_type', 'vocab_size', 'lfr_window_size', 'lfr_window_shift', 'lang_zh', 'with_itn']:
    print(k, '=', meta.get(k))
missing = [k for k in ['model_type', 'vocab_size'] if k not in meta]
if missing:
    raise SystemExit('missing metadata: ' + ', '.join(missing))
PY
```

如果缺少 `vocab_size`，说明你导出的不是 sherpa-onnx 兼容 SenseVoice 模型，voiceNote 会加载失败。

---

## 6B. 导出为微调 FunASR ONNX 推理包

如果你要复用微调导出的推理脚本路线，目标目录不是 `tokens.txt`，而是下面这组文件：

```text
model_quant.onnx                   # 量化小模型，voiceNote 固定加载
config.yaml
am.mvn
chn_jpn_yue_eng_ko_spectok.bpe.model
tokens.json
```

微调分支里可参考的目录：

```bash
git fetch origin feat/sensevoice-train-infer
git checkout origin/feat/sensevoice-train-infer -- scripts/sensevoice_finetune scripts/sensevoice_onnx_infer
```

推荐导出流程：

```bash
cd /abs/path/sensevoice-workspace

# 1) 复用微调脚本导出 ONNX
# 具体参数以 scripts/sensevoice_finetune/export_onnx.sh 为准
bash scripts/sensevoice_finetune/export_onnx.sh \
  /abs/path/sensevoice-workspace/outputs/sensevoice-small-custom \
  /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx

# 2) 检查导出目录
ls -lh /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx
```

如果导出脚本没有生成 `model_quant.onnx`，voiceNote 的微调模型引擎会提示缺少小模型；可以用 ONNX Runtime 动态量化尝试补一个：

```bash
python - <<'PY'
from onnxruntime.quantization import quantize_dynamic, QuantType
quantize_dynamic(
    'model.onnx',
    'model_quant.onnx',
    weight_type=QuantType.QInt8,
)
PY
```

打包成和本项目下载脚本一致的 zip：

```bash
cd /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx
zip -9 sensevoice-onnx-model.zip \
  model_quant.onnx config.yaml am.mvn \
  chn_jpn_yue_eng_ko_spectok.bpe.model tokens.json
```

voiceNote 的 FunASR ONNX worker 推理方式等价于：

```python
from funasr_onnx import SenseVoiceSmall
from funasr_onnx.utils.postprocess_utils import rich_transcription_postprocess

model = SenseVoiceSmall("/path/to/model_dir", batch_size=1, quantize=True)
results = model(audio_16k_float32, language="zh", textnorm="withitn")
text = rich_transcription_postprocess(results[0])
```

注意：

- 这条路线不要求 `tokens.txt` / sherpa metadata。
- 但它需要本项目 `.venv` 安装 `funasr-onnx`、`onnxruntime`、`torch` 等依赖：`npm run setup-funasr-runtime`。
- 在 voiceNote 中切换到“微调 FunASR ONNX”后再选择该目录。

---

## 7. 放回 voiceNote 测试

### 7.1 sherpa-onnx 目录

```bash
cd /Users/jamesli/Devspace/voiceNote
mkdir -p models/sensevoice-custom/my-domain-v1
cp /abs/path/sensevoice-workspace/export/sensevoice-small-custom-sherpa/model.int8.onnx models/sensevoice-custom/my-domain-v1/
cp /abs/path/sensevoice-workspace/export/sensevoice-small-custom-sherpa/model.onnx models/sensevoice-custom/my-domain-v1/ 2>/dev/null || true
cp /abs/path/sensevoice-workspace/export/sensevoice-small-custom-sherpa/tokens.txt models/sensevoice-custom/my-domain-v1/
```

启动 voiceNote：

```bash
npm run start
```

在设置页选择：

```text
模型引擎：官方 sherpa-onnx
/Users/jamesli/Devspace/voiceNote/models/sensevoice-custom/my-domain-v1
```

### 7.2 FunASR ONNX 目录

```bash
cd /Users/jamesli/Devspace/voiceNote
mkdir -p models/sensevoice-onnx-custom/my-domain-v2
cp /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx/model_quant.onnx models/sensevoice-onnx-custom/my-domain-v2/
cp /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx/config.yaml models/sensevoice-onnx-custom/my-domain-v2/
cp /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx/am.mvn models/sensevoice-onnx-custom/my-domain-v2/
cp /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx/chn_jpn_yue_eng_ko_spectok.bpe.model models/sensevoice-onnx-custom/my-domain-v2/
cp /abs/path/sensevoice-workspace/export/sensevoice-funasr-onnx/tokens.json models/sensevoice-onnx-custom/my-domain-v2/
```

在设置页选择：

```text
模型引擎：微调 FunASR ONNX
/Users/jamesli/Devspace/voiceNote/models/sensevoice-onnx-custom/my-domain-v2
```

然后点击：

1. 保存设置
2. 加载模型
3. 运行自检，或直接按住右 Option 说话测试

### 7.3 用 Node 直接测试 sherpa 新模型

先 build：

```bash
npm run build
```

然后运行：

```bash
node - <<'NODE'
const path = require('path')
const sherpa = require('sherpa-onnx-node')
const { VoiceRecognitionService } = require('./dist/main/VoiceRecognitionService.js')

const modelPath = path.resolve('models/sensevoice-custom/my-domain-v1')
const wavPath = path.resolve('models/sensevoice-small/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/test_wavs/zh.wav')

;(async () => {
  const service = new VoiceRecognitionService()
  const check = service.checkModel(modelPath, 'sherpa')
  console.log(check)
  if (!check.ok) throw new Error(check.message)

  await service.load({ engine: 'sherpa', modelPath, language: 'zh', useInverseTextNormalization: true })
  const wav = sherpa.readWave(wavPath)
  const text = await service.recognize(wav.samples, wav.sampleRate)
  console.log('recognized:', text)
})().catch(err => {
  console.error(err)
  process.exit(1)
})
NODE
```

### 7.4 用现成脚本测试 FunASR ONNX 新模型

把 `scripts/funasr-smoke-test.js` 里的 `modelPath` 改成你的新目录，或临时软链/复制到：

```text
models/sensevoice-onnx-custom/v1.0.0
```

然后：

```bash
npm run setup-funasr-runtime
npm run test:funasr-smoke
```

---

## 8. 评估自己的模型

建议准备一个从未参与训练的 `test` 集，人工对比：

- 原始 SenseVoice Small
- 自己微调后的模型

重点看：

1. 项目术语、人名、产品名是否更准。
2. 普通话/英文混说是否退化。
3. 标点和数字是否更符合需求。
4. 噪声环境下是否变差。

不要只用训练集音频测试，否则会高估效果。

---

## 9. 常见问题

### 9.1 voiceNote 提示缺少 `tokens.txt`

当前选择的是“官方 sherpa-onnx”引擎，但你给的是 FunASR ONNX 目录或普通 ONNX 导出目录。

- 如果你要用 sherpa 引擎：按第 6A 节重新导出，目录必须有 `tokens.txt`。
- 如果你要用微调模型：在设置页把“模型引擎”切到“微调 FunASR ONNX”，目录必须有 `tokens.json`、`config.yaml`、`am.mvn` 等文件。

### 9.2 voiceNote / sherpa 报 `vocab_size` metadata 缺失

说明 ONNX 没写 sherpa-onnx 需要的 metadata。必须使用 sherpa-onnx 的 `scripts/sense-voice/export-onnx.py` 或等价脚本导出。

### 9.3 训练 OOM

尝试：

```bash
++dataset_conf.batch_size=1500
++dataset_conf.num_workers=2
```

仍然 OOM 就继续降低 batch，例如 `800`。

### 9.4 小数据微调后效果变差

常见原因：

- 学习率太大。
- epoch 太多导致过拟合。
- 语料标注风格和真实使用不一致。
- 验证集太小或不代表真实场景。

建议：

```bash
++optim_conf.lr=0.00002
++train_conf.max_epoch=5
```

并增加更真实的验证集。

### 9.5 自定义热词、人名很多，是否一定要训练？

不一定。少量人名/术语可以先通过更高质量、更多覆盖的语料微调。如果只是几十个热词，后续可以考虑热词增强/上下文偏置方案；但 voiceNote 当前版本先走“微调 + 本地 ONNX”路线最简单。

---

## 10. 和当前项目的约定

当前 voiceNote 的模型检查逻辑在：

```text
src/main/VoiceRecognitionService.ts
```

它只认：

```text
model.int8.onnx 或 model.onnx
tokens.txt
```

推荐自定义模型目录命名：

```text
models/sensevoice-custom/my-domain-v1/
  model.int8.onnx
  model.onnx
  tokens.txt
  README.md        # 可选，记录训练数据和参数
```

设置页里选择这个目录即可。

---

## 11. 参考资料

- SenseVoice 官方仓库 Finetune 说明：<https://github.com/FunAudioLLM/SenseVoice>
- SenseVoice 官方 `finetune.sh` 示例：<https://github.com/FunAudioLLM/SenseVoice/blob/main/finetune.sh>
- FunASR 训练/微调文档：<https://github.com/modelscope/FunASR>
- sherpa-onnx SenseVoice 文档：<https://k2-fsa.github.io/sherpa/onnx/sense-voice/index.html>
- sherpa-onnx SenseVoice 导出脚本：<https://github.com/k2-fsa/sherpa-onnx/blob/master/scripts/sense-voice/export-onnx.py>
