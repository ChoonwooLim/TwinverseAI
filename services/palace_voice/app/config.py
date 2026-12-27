"""Settings from the environment. Nothing here is secret: callers prove themselves with a signature."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _number(name: str, default: float, low: float, high: float) -> float:
    value = float(os.getenv(name) or default)
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}")
    return value


def _keys(raw: str) -> dict[str, str]:
    """"name=base64url,..." - extra public keys, for a test copy of the site."""
    return dict(part.strip().split("=", 1) for part in raw.split(",") if "=" in part)


@dataclass(frozen=True)
class Settings:
    voices_dir: Path = field(default_factory=lambda: Path(os.getenv("VOICE_DIR") or ROOT / "voices"))
    extra_keys: dict[str, str] = field(default_factory=lambda: _keys(os.getenv("VOICE_EXTRA_KEYS", "")))
    whisper_model: str = os.getenv("VOICE_WHISPER_MODEL") or "large-v3-turbo"
    whisper_device: str = os.getenv("VOICE_WHISPER_DEVICE") or "cuda"
    whisper_compute: str = os.getenv("VOICE_WHISPER_COMPUTE") or "int8_float16"
    tts_model: str = os.getenv("VOICE_TTS_MODEL") or "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
    ollama_url: str = (os.getenv("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
    ollama_model: str = os.getenv("VOICE_OLLAMA_MODEL") or "gemma3:12b"
    # The most this service may take of the shared graphics card, and what must stay free for the others.
    vram_limit_gb: float = _number("VOICE_VRAM_LIMIT_GB", 6.0, 1.0, 20.0)
    # Hearing is not counted by the limit above; it takes about this much more.
    vram_ears_gb: float = _number("VOICE_VRAM_EARS_GB", 1.6, 0.0, 4.0)
    vram_spare_gb: float = _number("VOICE_VRAM_SPARE_GB", 1.5, 0.0, 12.0)
    # After this long without a word the models leave the card.
    idle_minutes: float = _number("VOICE_IDLE_MINUTES", 10, 0.1, 1440)
    # Frames of 80 ms per piece of sound. The first pieces are small so the voice starts early.
    chunk_frames: int = int(_number("VOICE_CHUNK_FRAMES", 4, 1, 24))
    # How freely the voice varies from one sentence to the next: the words' melody, and the fine sound beneath it. Low keeps one person.
    voice_freedom: float = _number("VOICE_FREEDOM", 0.3, 0.05, 1.5)
    voice_fine_freedom: float = _number("VOICE_FINE_FREEDOM", 0.3, 0.05, 1.5)
    # The same sentence always sounds the same.
    voice_seed: int = int(_number("VOICE_SEED", 1, 0, 2**31))
    max_waiting: int = int(_number("VOICE_MAX_WAITING", 6, 1, 64))
    max_seconds: int = int(_number("VOICE_MAX_SECONDS", 20, 2, 60))
    max_text: int = int(_number("VOICE_MAX_TEXT", 300, 40, 1000))
