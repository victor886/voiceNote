#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODEL_DIR="${VOICENOTE_FUNASR_MODEL_DIR:-$ROOT_DIR/models/sensevoice-onnx-custom/v1.0.0}"
ZIP_PATH="${VOICENOTE_FUNASR_MODEL_ZIP:-/tmp/voicenote-sensevoice-onnx-model.zip}"
URL="${VOICENOTE_FUNASR_MODEL_URL:-https://github.com/victor886/voiceNote/releases/download/sensevoice-onnx-v1.0.0/voicenote-sensevoice-onnx-model.zip}"

mkdir -p "$(dirname "$ZIP_PATH")" "$MODEL_DIR"

need_download() {
  [[ -f "$MODEL_DIR/model_quant.onnx" ]] || return 0
  [[ -f "$MODEL_DIR/config.yaml" && -f "$MODEL_DIR/am.mvn" ]] || return 0
  [[ -f "$MODEL_DIR/chn_jpn_yue_eng_ko_spectok.bpe.model" && -f "$MODEL_DIR/tokens.json" ]] || return 0
  return 1
}

if ! need_download; then
  if [[ -f "$MODEL_DIR/model.onnx" && "${VOICENOTE_KEEP_FUNASR_FP32:-0}" != "1" ]]; then
    echo "🧹 删除非量化大模型 model.onnx（演示版只保留 model_quant.onnx）"
    rm -f "$MODEL_DIR/model.onnx"
  fi
  echo "✅ FunASR ONNX 模型已存在: $MODEL_DIR"
  ls -lh "$MODEL_DIR"
  exit 0
fi

if [[ ! -s "$ZIP_PATH" ]]; then
  echo "⬇️ 下载 FunASR ONNX 模型: $URL"
  curl -L --fail --retry 3 --retry-delay 2 -o "$ZIP_PATH" "$URL"
else
  echo "✅ 已存在 zip: $ZIP_PATH"
fi

echo "📦 解压到: $MODEL_DIR"
unzip -oq "$ZIP_PATH" -d "$MODEL_DIR"
if [[ -d "$MODEL_DIR/model" ]]; then
  shopt -s dotglob nullglob
  mv "$MODEL_DIR"/model/* "$MODEL_DIR/" 2>/dev/null || true
  rmdir "$MODEL_DIR/model" 2>/dev/null || true
  shopt -u dotglob nullglob
fi

if need_download; then
  echo "❌ 解压后小模型文件仍不完整，请检查 zip：$ZIP_PATH"
  exit 1
fi

if [[ -f "$MODEL_DIR/model.onnx" && "${VOICENOTE_KEEP_FUNASR_FP32:-0}" != "1" ]]; then
  echo "🧹 删除非量化大模型 model.onnx（演示版只保留 model_quant.onnx）"
  rm -f "$MODEL_DIR/model.onnx"
fi

ls -lh "$MODEL_DIR"
echo "✅ FunASR ONNX 模型已准备好: $MODEL_DIR"
