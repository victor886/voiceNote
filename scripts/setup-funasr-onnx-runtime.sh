#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="${VOICENOTE_PYTHON:-}"

if [[ -n "$PYTHON_BIN" ]]; then
  echo "🐍 使用 VOICENOTE_PYTHON: $PYTHON_BIN"
  "$PYTHON_BIN" -m pip install -U pip
  "$PYTHON_BIN" -m pip install -r scripts/funasr-onnx-requirements.txt
elif [[ -n "${CONDA_PREFIX:-}" && -x "$CONDA_PREFIX/bin/python" ]]; then
  PYTHON_BIN="$CONDA_PREFIX/bin/python"
  echo "🐍 检测到当前 conda 环境: $CONDA_PREFIX"
  "$PYTHON_BIN" -m pip install -U pip
  "$PYTHON_BIN" -m pip install -r scripts/funasr-onnx-requirements.txt
elif [[ -x ".venv/bin/python" ]]; then
  PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
  echo "🐍 复用已有 .venv: $PYTHON_BIN"
  "$PYTHON_BIN" -m pip install -U pip
  "$PYTHON_BIN" -m pip install -r scripts/funasr-onnx-requirements.txt
elif command -v uv >/dev/null 2>&1; then
  uv venv --python 3.13 .venv
  PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
  uv pip install --python "$PYTHON_BIN" -r scripts/funasr-onnx-requirements.txt
else
  python3 -m venv .venv
  PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
  "$PYTHON_BIN" -m pip install -U pip
  "$PYTHON_BIN" -m pip install -r scripts/funasr-onnx-requirements.txt
fi

echo "✅ FunASR ONNX Python runtime ready: $PYTHON_BIN"
echo "如需固定使用该解释器，可设置：export VOICENOTE_PYTHON=$PYTHON_BIN"
