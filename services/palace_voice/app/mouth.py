"""Text to speech with Qwen3-TTS. voices/cast.json gives each person of the palace a voice: voices/<voice>.wav with
the words in voices/<voice>.txt. Those samples were made by Qwen3-TTS VoiceDesign from a written description, so no real person is copied."""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Iterator

from .config import Settings

RATE = 24_000
LANGUAGES = {"ko": "Korean", "en": "English", "ja": "Japanese", "zh": "Chinese", "es": "Spanish", "fr": "French", "de": "German", "pt": "Portuguese", "ru": "Russian"}


class NoRoom(RuntimeError):
    """The graphics card is too full. The others on it come first, so this service does not start."""


def claim(settings: Settings) -> None:
    """Takes at most its share of the card, and only when the others keep enough."""
    import torch

    free, total = torch.cuda.mem_get_info()
    need = (settings.vram_limit_gb + settings.vram_ears_gb * (settings.whisper_device == "cuda") + settings.vram_spare_gb) * 2**30
    if free < need:
        raise NoRoom(f"{free / 2**30:.1f} GB free on the card, {need / 2**30:.1f} GB needed")
    torch.cuda.set_per_process_memory_fraction(settings.vram_limit_gb * 2**30 / total)


class Mouth:
    def __init__(self, settings: Settings) -> None:
        self._s, self._model, self._voices, self._one = settings, None, find_voices(settings.voices_dir), threading.Lock()

    @property
    def voices(self) -> list[str]:
        return sorted(self._voices)

    def load(self) -> None:
        from faster_qwen3_tts import FasterQwen3TTS

        if not self._voices:
            raise RuntimeError(f"no voices in {self._s.voices_dir}")
        self._model = FasterQwen3TTS.from_pretrained(self._s.tts_model, max_seq_len=1024)
        self._model.warmup(prefill_len=200)
        for name in self._voices:  # reads each sample once and keeps what it learned
            for _ in self.say(name, "어서 오시오.", "ko", threading.Event()):
                pass

    def unload(self) -> None:
        import gc

        import torch

        with self._one:
            self._model = None
            gc.collect()
            torch.cuda.empty_cache()

    def say(self, voice: str, text: str, lang: str, stop: threading.Event) -> Iterator[bytes]:
        """PCM16, 24 kHz, mono, piece by piece. Only one voice is made at a time."""
        import numpy as np

        wav, words = self._voices[voice]
        with self._one:
            if stop.is_set():
                return
            # Speech runs at about 6 syllables a second; three times that is a run-away and is cut.
            longest = int(12.5 * max(4.0, len(text) / 6 * 3))
            pieces = self._model.generate_voice_clone_streaming(
                text=text, language=LANGUAGES.get(lang, "Auto"), ref_audio=str(wav), ref_text=words,
                chunk_size=self._s.chunk_frames, temperature=0.7, top_p=0.9, max_new_tokens=min(longest, 700))
            try:
                for sound, rate, _ in pieces:
                    if stop.is_set():
                        return
                    if rate != RATE:
                        raise RuntimeError(f"unexpected sample rate {rate}")
                    yield (np.clip(np.asarray(sound, dtype=np.float32), -1, 1) * 32767).astype("<i2").tobytes()
            finally:
                pieces.close()


def find_voices(folder: Path) -> dict[str, tuple[Path, str]]:
    """cast.json says who speaks with which sample. Without it every sample is a person of its own (for comparing them)."""
    samples = {}
    for wav in sorted(folder.glob("*.wav")):
        words = wav.with_suffix(".txt")
        if re.fullmatch(r"[a-z]+[0-9]*", wav.stem) and words.exists():
            samples[wav.stem] = (wav, words.read_text(encoding="utf-8").strip())
    cast = folder / "cast.json"
    if not cast.exists():
        return samples
    return {who: samples[voice] for who, voice in json.loads(cast.read_text(encoding="utf-8")).items()}
