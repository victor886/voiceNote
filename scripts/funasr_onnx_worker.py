#!/usr/bin/env python3
"""JSON-lines worker for FunASR SenseVoiceSmall ONNX inference.

Protocol:
- stdout emits {"event":"ready"} after model load.
- stdin accepts lines: {"id":"...","audioPath":"...","sampleRate":16000,"language":"zh","useItn":true}
- stdout emits {"event":"result","id":"...","ok":true,"text":"...","elapsedMs":123}
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import wave
from pathlib import Path
from typing import Any

import numpy as np


def emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def read_wav_float32(path: str) -> tuple[np.ndarray, int]:
    with wave.open(path, "rb") as wav:
        channels = wav.getnchannels()
        sample_width = wav.getsampwidth()
        sample_rate = wav.getframerate()
        frames = wav.readframes(wav.getnframes())

    if sample_width != 2:
        raise ValueError(f"Only 16-bit PCM WAV is supported, got sample_width={sample_width}")
    audio = np.frombuffer(frames, dtype=np.int16)
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1).astype(np.int16)
    return audio.astype(np.float32) / 32768.0, sample_rate


def load_hotwords(path: str | None) -> list[str]:
    if not path:
        return []
    p = Path(path)
    if not p.exists():
        return []
    words: list[str] = []
    for line in p.read_text("utf-8").splitlines():
        word = line.strip()
        if word and not word.startswith("#"):
            words.append(word)
    words.sort(key=len, reverse=True)
    return words


def apply_hotwords(text: str, hotwords: list[str], threshold: int = 82) -> str:
    if not text or not hotwords:
        return text
    try:
        from rapidfuzz import fuzz
    except Exception:
        fuzz = None

    result = text
    if fuzz is None:
        import difflib
        for hotword in hotwords:
            if hotword in result:
                continue
            spans = [result[i : i + len(hotword)] for i in range(max(0, len(result) - len(hotword) + 1))]
            matches = difflib.get_close_matches(hotword, spans, n=1, cutoff=threshold / 100.0)
            if matches:
                idx = result.find(matches[0])
                if idx >= 0:
                    result = result[:idx] + hotword + result[idx + len(matches[0]) :]
        return result

    for hotword in hotwords:
        if hotword in result:
            continue
        best_ratio, best_start, best_end = 0, -1, -1
        hw_len = len(hotword)
        for win_len in range(max(1, hw_len - 2), hw_len + 3):
            if win_len > len(result):
                continue
            for i in range(0, len(result) - win_len + 1):
                span = result[i : i + win_len]
                ratio = fuzz.ratio(span, hotword)
                if ratio > best_ratio:
                    best_ratio, best_start, best_end = ratio, i, i + win_len
        if best_ratio >= threshold and best_start >= 0:
            result = result[:best_start] + hotword + result[best_end:]
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--quantize", default="0")
    parser.add_argument("--hotwords-file", default="")
    parser.add_argument("--hotword-threshold", type=int, default=82)
    args = parser.parse_args()

    try:
        from funasr_onnx import SenseVoiceSmall
        from funasr_onnx.utils.postprocess_utils import rich_transcription_postprocess
    except Exception as exc:
        print(
            "Failed to import funasr_onnx. Run: npm run setup-funasr-runtime\n"
            f"Import error: {exc}",
            file=sys.stderr,
            flush=True,
        )
        raise

    model_dir = Path(args.model_dir).resolve()
    quantize = str(args.quantize).lower() in ("1", "true", "yes")
    hotwords = load_hotwords(args.hotwords_file)

    model = SenseVoiceSmall(str(model_dir), batch_size=1, quantize=quantize)
    warmup_ms = 0
    try:
        warmup_started = time.perf_counter()
        # Prime ONNX Runtime kernels/session caches while the app is idle.
        # This makes the first real right-Option utterance noticeably smoother.
        _ = model(np.zeros(16000, dtype=np.float32), language="zh", textnorm="withitn")
        warmup_ms = round((time.perf_counter() - warmup_started) * 1000)
    except Exception as exc:
        print(f"Warmup skipped: {exc}", file=sys.stderr, flush=True)
    emit({"event": "ready", "modelDir": str(model_dir), "quantize": quantize, "hotwords": len(hotwords), "warmupMs": warmup_ms})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        started = time.perf_counter()
        req_id = ""
        try:
            req = json.loads(line)
            req_id = str(req.get("id", ""))
            audio_path = str(req["audioPath"])
            language = str(req.get("language", "auto"))
            textnorm = "withitn" if bool(req.get("useItn", True)) else "woitn"
            audio, _sample_rate = read_wav_float32(audio_path)
            results = model(audio, language=language, textnorm=textnorm)
            text = rich_transcription_postprocess(results[0]) if results else ""
            text = apply_hotwords(text, hotwords, args.hotword_threshold)
            emit({
                "event": "result",
                "id": req_id,
                "ok": True,
                "text": text,
                "elapsedMs": round((time.perf_counter() - started) * 1000),
            })
        except Exception as exc:
            emit({
                "event": "result",
                "id": req_id,
                "ok": False,
                "error": str(exc),
                "elapsedMs": round((time.perf_counter() - started) * 1000),
            })


if __name__ == "__main__":
    main()
