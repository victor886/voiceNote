#!/usr/bin/env python3
"""JSON-lines worker for local Qwen3-ASR inference.

Protocol:
- stdout emits {"event":"ready"} after model load.
- stdin accepts lines: {"id":"...","audioPath":"...","sampleRate":16000,"language":"zh"}
- stdout emits {"event":"result","id":"...","ok":true,"text":"...","elapsedMs":123}
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import sys
import time
import wave
from pathlib import Path
from typing import Any

import numpy as np


def emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def load_hotwords(path: str | None) -> list[str]:
    if not path:
        return []
    p = Path(path)
    if not p.exists():
        return []
    hotwords: list[str] = []
    for line in p.read_text("utf-8").splitlines():
        word = line.strip()
        if word and not word.startswith("#"):
            hotwords.append(word)
    hotwords.sort(key=len, reverse=True)
    return hotwords


def build_context(base_context: str, hotwords: list[str]) -> str:
    # Do not inject the hotword list into Qwen's prompt. In short utterances such as
    # "TTS 的", Qwen may copy the glossary tail into the transcript
    # ("GUGPU; Impl; ASR; STT; TTS"). We keep hotwords effective with
    # deterministic post-processing in apply_hotwords().
    return base_context.strip()


def remove_context_leak(text: str, hotwords: list[str] | None = None) -> str:
    if not text:
        return text
    cleaned = text
    full_markers = (
        "Hotwords and domain terms. Prefer these exact spellings when they are spoken:",
        "Glossary:",
        "术语表：",
        "术语表:",
    )
    for full_marker in full_markers:
        marker_pos = cleaned.find(full_marker)
        if marker_pos < 0:
            continue
        # If the old context prompt leaked, remove the marker and the hotword list that follows it.
        # Preserve any real words before/after that leaked block.
        tail = cleaned[marker_pos + len(full_marker):]
        cut = 0
        lower_tail = tail.lower()
        for word in hotwords or []:
            idx = lower_tail.find(word.lower(), cut)
            if idx >= 0:
                cut = max(cut, idx + len(word))
        while cut < len(tail) and tail[cut] in " ,，.。;；:：\n\t":
            cut += 1
        cleaned = cleaned[:marker_pos] + tail[cut:]

    leaked_prefixes = (
        "Hotwords and domain terms.",
        "Prefer these exact spellings when they are spoken:",
        "Glossary:",
        "术语表：",
        "术语表:",
    )
    for prefix in leaked_prefixes:
        cleaned = cleaned.replace(prefix, "")
    return " ".join(cleaned.split()).strip()


def hotword_aliases(hotword: str) -> list[str]:
    # Only derive mechanical variants from the hotword file itself:
    # - case variants: asr -> ASR
    # - separator variants: A S R / A.S.R -> ASR, ArcMutex -> Arc Mutex
    # Do not keep hand-written semantic/homophone aliases such as
    # "hankson" or "for sports"; those caused over-correction and made
    # behavior hard to predict.
    aliases = {hotword, hotword.lower(), hotword.upper()}
    compact = re.sub(r"[\s._/<>-]+", "", hotword)
    if compact:
        aliases.add(compact)
        aliases.add(compact.lower())
        aliases.add(" ".join(compact))
        aliases.add(".".join(compact))

    return sorted((a for a in aliases if a), key=len, reverse=True)


def flexible_ascii_pattern(alias: str) -> re.Pattern[str] | None:
    # For ASCII aliases, allow spaces/dots/hyphens inserted by ASR, e.g. "A S R" => "ASR".
    if not re.fullmatch(r"[A-Za-z0-9 ._/<>-]+", alias):
        return None
    compact = re.sub(r"[^A-Za-z0-9]+", "", alias)
    if not compact:
        return None
    sep = r"[\s._/<>-]*"
    body = sep.join(re.escape(ch) for ch in compact)
    return re.compile(rf"(?<![A-Za-z0-9]){body}(?![A-Za-z0-9])", re.IGNORECASE)


def apply_alias_hotwords(text: str, hotwords: list[str]) -> str:
    result = text
    for hotword in hotwords:
        for alias in hotword_aliases(hotword):
            if alias == hotword:
                continue
            pattern = flexible_ascii_pattern(alias)
            if pattern is not None:
                result = pattern.sub(hotword, result)
            else:
                result = result.replace(alias, hotword)
    return result


def normalize_ascii_token(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "", text).lower()


def collapse_pure_hotword_list_leak(text: str, hotwords: list[str]) -> str:
    """Handle rare prompt/list leakage like "GUGPU; Impl; ASR; STT; TTS".

    If the whole transcript is only a long separator-delimited hotword list, it is
    almost certainly glossary leakage rather than user speech. Returning the last
    item is safer for the common observed case ("TTS 的" -> list ending in TTS)
    than inserting the whole glossary.
    """
    stripped = text.strip(" \t\r\n,，.。;；:：、")
    if not stripped:
        return stripped
    if not re.search(r"[;；,，、]", stripped):
        return stripped

    canonical: dict[str, str] = {}
    for hotword in hotwords:
        for alias in hotword_aliases(hotword):
            key = normalize_ascii_token(alias)
            if key:
                canonical[key] = hotword

    parts = [p.strip(" \t\r\n,，.。;；:：、") for p in re.split(r"[;；,，、]+", stripped)]
    parts = [p for p in parts if p]
    if len(parts) < 4:
        return stripped

    mapped: list[str] = []
    for part in parts:
        key = normalize_ascii_token(part)
        if key not in canonical:
            return stripped
        mapped.append(canonical[key])
    return mapped[-1]


def apply_hotwords(text: str, hotwords: list[str], threshold: int = 82) -> str:
    if not text or not hotwords:
        return remove_context_leak(text, hotwords)
    try:
        from rapidfuzz import fuzz
    except Exception:
        fuzz = None

    result = remove_context_leak(text, hotwords)
    if not result:
        return result
    result = apply_alias_hotwords(result, hotwords)
    result = collapse_pure_hotword_list_leak(result, hotwords)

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
        # Also compare a normalized form so "A S R" can map back to "ASR".
        target = hotword.replace(" ", "")
        for win_len in range(max(1, hw_len - 3), hw_len + 4):
            if win_len > len(result):
                continue
            for i in range(0, len(result) - win_len + 1):
                span = result[i : i + win_len]
                span_lower = span.lower()
                hotword_lower = hotword.lower()
                ratio = max(
                    fuzz.ratio(span, hotword),
                    fuzz.ratio(span_lower, hotword_lower),
                    fuzz.ratio(span.replace(" ", ""), target),
                    fuzz.ratio(span_lower.replace(" ", ""), target.lower()),
                )
                if ratio > best_ratio:
                    best_ratio, best_start, best_end = ratio, i, i + win_len
        if best_ratio >= threshold and best_start >= 0:
            result = result[:best_start] + hotword + result[best_end:]
    return result


def pick_device(force_cpu: bool) -> str:
    import torch

    if force_cpu:
        return "cpu"
    if torch.cuda.is_available():
        return "cuda:0"
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def map_language(value: Any) -> str | None:
    text = str(value or "").strip().lower()
    if not text or text == "auto":
        return None
    mapping = {
        "zh": "Chinese",
        "yue": "Cantonese",
        "en": "English",
        "ja": "Japanese",
        "ko": "Korean",
    }
    return mapping.get(text, str(value))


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


def read_pcm16_base64(value: str, sample_rate: int) -> tuple[np.ndarray, int]:
    raw = base64.b64decode(value)
    audio = np.frombuffer(raw, dtype="<i2")
    return audio.astype(np.float32) / 32768.0, sample_rate


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--language", default="")
    parser.add_argument("--context", default="")
    parser.add_argument("--hotwords-file", default="")
    parser.add_argument("--cpu", action="store_true")
    parser.add_argument("--max-new-tokens", type=int, default=256)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--warmup-seconds", type=float, default=0.5)
    parser.add_argument("--hotword-threshold", type=int, default=82)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    try:
        import torch
        from qwen_asr import Qwen3ASRModel
    except Exception as exc:
        print(
            "Failed to import qwen_asr. Run: npm run setup-qwen-runtime\n"
            f"Import error: {exc}",
            file=sys.stderr,
            flush=True,
        )
        raise

    model_dir = Path(args.model_dir).resolve()
    hotwords = load_hotwords(args.hotwords_file)
    context = build_context(args.context, hotwords)
    device = pick_device(args.cpu)
    dtype = torch.float32 if device in ("cpu", "mps") else torch.bfloat16

    started = time.perf_counter()
    model = Qwen3ASRModel.from_pretrained(
        str(model_dir),
        dtype=dtype,
        device_map=device,
        max_inference_batch_size=args.batch_size,
        max_new_tokens=args.max_new_tokens,
    )
    try:
        if hasattr(model, "model"):
            model.model.eval()
    except Exception:
        pass

    warmup_ms = 0
    if args.warmup_seconds > 0:
        warmup_started = time.perf_counter()
        original_max_new_tokens = getattr(model, "max_new_tokens", args.max_new_tokens)
        try:
            # Prime tokenizer/processor/model kernels before the first real Option press.
            # Keep warmup generation tiny so silence does not waste time.
            model.max_new_tokens = min(16, int(original_max_new_tokens or 16))
            warmup_audio = np.zeros(max(1600, int(16000 * args.warmup_seconds)), dtype=np.float32)
            _ = model.transcribe(audio=(warmup_audio, 16000), context="", language="Chinese")
            warmup_ms = round((time.perf_counter() - warmup_started) * 1000)
        except Exception as exc:
            print(f"Warmup skipped: {exc}", file=sys.stderr, flush=True)
        finally:
            try:
                model.max_new_tokens = original_max_new_tokens
            except Exception:
                pass

    emit({
        "event": "ready",
        "modelDir": str(model_dir),
        "device": device,
        "hotwords": len(hotwords),
        "loadMs": round((time.perf_counter() - started) * 1000),
        "warmupMs": warmup_ms,
    })

    default_language = map_language(args.language)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_started = time.perf_counter()
        req_id = ""
        try:
            req = json.loads(line)
            req_id = str(req.get("id", ""))
            sample_rate = int(req.get("sampleRate") or 16000)
            if req.get("pcm16Base64"):
                audio, sample_rate = read_pcm16_base64(str(req["pcm16Base64"]), sample_rate)
            else:
                audio_path = str(req["audioPath"])
                audio, sample_rate = read_wav_float32(audio_path)
            language = map_language(req.get("language")) or default_language
            results = model.transcribe(
                audio=(audio, sample_rate),
                context=context,
                language=language,
            )
            first = results[0] if results else None
            text = getattr(first, "text", "") if first else ""
            text = apply_hotwords(text, hotwords, args.hotword_threshold)
            emit({
                "event": "result",
                "id": req_id,
                "ok": True,
                "text": text,
                "language": getattr(first, "language", language) if first else language,
                "elapsedMs": round((time.perf_counter() - req_started) * 1000),
            })
        except Exception as exc:
            emit({
                "event": "result",
                "id": req_id,
                "ok": False,
                "error": str(exc),
                "elapsedMs": round((time.perf_counter() - req_started) * 1000),
            })


if __name__ == "__main__":
    main()
