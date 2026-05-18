#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODEL_DIR="${VOICENOTE_MODEL_DIR:-$ROOT_DIR/models/sensevoice-small/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17}"
BASE_URL="https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main"

mkdir -p "$MODEL_DIR/test_wavs"

download() {
  local remote="$1"
  local local_file="$2"
  if [[ -s "$local_file" ]]; then
    echo "✅ 已存在: $local_file"
    return 0
  fi
  echo "⬇️ 下载: $remote"
  curl -L --fail --retry 3 --retry-delay 2 -o "$local_file.tmp" "$remote"
  mv "$local_file.tmp" "$local_file"
}

# int8 模型更适合 Mac 本地实时/准实时使用，体积和内存都比 fp32 友好。
download "$BASE_URL/model.int8.onnx?download=true" "$MODEL_DIR/model.int8.onnx"
download "$BASE_URL/tokens.txt?download=true" "$MODEL_DIR/tokens.txt"

# 自检音频不是强依赖，下载失败不影响主功能。
if ! download "$BASE_URL/test_wavs/zh.wav?download=true" "$MODEL_DIR/test_wavs/zh.wav"; then
  echo "⚠️ test_wavs/zh.wav 下载失败，已忽略。"
fi

cat > "$MODEL_DIR/VOICENOTE_MODEL_INFO.txt" <<EOF
Model: sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17
Runtime: sherpa-onnx-node
Files required by voiceNote: model.int8.onnx, tokens.txt
Source: https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17
EOF

echo "✅ SenseVoice Small 模型已准备好: $MODEL_DIR"
