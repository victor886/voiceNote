#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODEL_DIR="${VOICENOTE_QWEN_ASR_MODEL_DIR:-$ROOT_DIR/models/qwen3-asr/Qwen3-ASR-0.6B}"
PYTHON_BIN="${VOICENOTE_PYTHON:-}"

if [[ -z "$PYTHON_BIN" ]]; then
  if [[ -x "$HOME/miniconda3/envs/voicenote/bin/python" ]]; then
    PYTHON_BIN="$HOME/miniconda3/envs/voicenote/bin/python"
  elif [[ -x "$HOME/anaconda3/envs/voicenote/bin/python" ]]; then
    PYTHON_BIN="$HOME/anaconda3/envs/voicenote/bin/python"
  elif [[ -x "$HOME/opt/miniconda3/envs/voicenote/bin/python" ]]; then
    PYTHON_BIN="$HOME/opt/miniconda3/envs/voicenote/bin/python"
  elif [[ -n "${CONDA_PREFIX:-}" && -x "$CONDA_PREFIX/bin/python" ]]; then
    PYTHON_BIN="$CONDA_PREFIX/bin/python"
  elif [[ -x "$ROOT_DIR/.venv/bin/python" ]]; then
    PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
  else
    PYTHON_BIN="$(command -v python3)"
  fi
fi

need_download() {
  [[ -f "$MODEL_DIR/config.json" ]] || return 0
  compgen -G "$MODEL_DIR/*.safetensors" >/dev/null || [[ -f "$MODEL_DIR/pytorch_model.bin" ]] || return 0
  return 1
}

mkdir -p "$MODEL_DIR"
if ! need_download; then
  echo "✅ Qwen3-ASR 模型已存在: $MODEL_DIR"
  ls -lh "$MODEL_DIR" | sed -n '1,40p'
  exit 0
fi

echo "⬇️ 下载 Qwen3-ASR-0.6B 到: $MODEL_DIR"
echo "🐍 Python: $PYTHON_BIN"
"$PYTHON_BIN" -m pip install -U modelscope
"$PYTHON_BIN" - "$MODEL_DIR" <<'PY'
import sys
from modelscope.hub.snapshot_download import snapshot_download

snapshot_download("Qwen/Qwen3-ASR-0.6B", local_dir=sys.argv[1])
PY

if need_download; then
  echo "❌ 下载后模型文件仍不完整，请检查目录：$MODEL_DIR"
  exit 1
fi

ls -lh "$MODEL_DIR" | sed -n '1,80p'
echo "✅ Qwen3-ASR 模型已准备好: $MODEL_DIR"
