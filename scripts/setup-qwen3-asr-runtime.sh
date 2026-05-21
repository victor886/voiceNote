#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="${VOICENOTE_PYTHON:-}"

if [[ -n "$PYTHON_BIN" ]]; then
  echo "🐍 使用 VOICENOTE_PYTHON: $PYTHON_BIN"
elif [[ -x "$HOME/miniconda3/envs/voicenote/bin/python" ]]; then
  PYTHON_BIN="$HOME/miniconda3/envs/voicenote/bin/python"
  echo "🐍 检测到 voicenote conda 环境: $PYTHON_BIN"
elif [[ -x "$HOME/anaconda3/envs/voicenote/bin/python" ]]; then
  PYTHON_BIN="$HOME/anaconda3/envs/voicenote/bin/python"
  echo "🐍 检测到 voicenote conda 环境: $PYTHON_BIN"
elif [[ -x "$HOME/opt/miniconda3/envs/voicenote/bin/python" ]]; then
  PYTHON_BIN="$HOME/opt/miniconda3/envs/voicenote/bin/python"
  echo "🐍 检测到 voicenote conda 环境: $PYTHON_BIN"
elif [[ -n "${CONDA_PREFIX:-}" && -x "$CONDA_PREFIX/bin/python" ]]; then
  PYTHON_BIN="$CONDA_PREFIX/bin/python"
  echo "🐍 检测到当前 conda 环境: $CONDA_PREFIX"
elif [[ -x ".venv/bin/python" ]]; then
  PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
  echo "🐍 复用已有 .venv: $PYTHON_BIN"
elif command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3)"
  echo "🐍 使用系统 python3: $PYTHON_BIN"
else
  echo "❌ 找不到 Python。请先 conda activate voicenote，或设置 VOICENOTE_PYTHON。"
  exit 1
fi

"$PYTHON_BIN" -m pip install -U pip
"$PYTHON_BIN" -m pip install -r scripts/qwen3-asr-requirements.txt

echo "✅ Qwen3-ASR Python runtime ready: $PYTHON_BIN"
echo "如需固定使用该解释器，可设置：export VOICENOTE_PYTHON=$PYTHON_BIN"
