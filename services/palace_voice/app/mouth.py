"""Text to speech with Qwen3-TTS. voices/cast.json gives each person of the palace a voice: voices/<voice>.wav with
the words in voices/<voice>.txt. Where there is a voices/<voice>.whole.wav, the voice itself is taken from that longer sample
and only the way of talking from the short one. Those samples were made by Qwen3-TTS VoiceDesign from a written description, so no real person is copied."""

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
        self._known: dict[str, dict] = {}

    @property
    def voices(self) -> list[str]:
        return sorted(self._voices)

    def load(self) -> None:
        from faster_qwen3_tts import FasterQwen3TTS

        if not self._voices:
            raise RuntimeError(f"no voices in {self._s.voices_dir}")
        self._model = FasterQwen3TTS.from_pretrained(self._s.tts_model, max_seq_len=1024)
        # This stage is fixed when the model warms up, so it is set before.
        self._model.predictor_graph.temperature = self._s.voice_fine_freedom
        self._model.warmup(prefill_len=200)
        for name, (wav, words) in self._voices.items():
            self._known[name] = self._learn(wav, words)
            for _ in self.say(name, "어서 오시오.", "ko", threading.Event()):
                pass

    def _learn(self, wav: Path, words: str) -> dict:
        """What is needed to speak like a sample, read once."""
        model = self._model.model
        # Half a second of silence, so that the sample's last sound does not run into the first word.
        learned = model.create_voice_clone_prompt(ref_audio=self._model._load_ref_audio_with_silence(str(wav), silence_secs=0.5), ref_text=words)
        if (whole := timbre(wav)) != wav:
            learned[0].ref_spk_embedding = model.create_voice_clone_prompt(ref_audio=str(whole), x_vector_only_mode=True)[0].ref_spk_embedding
        return {"voice_clone_prompt": model._prompt_items_to_voice_clone_prompt(learned), "ref_text": words}

    def unload(self) -> None:
        import gc

        import torch

        with self._one:
            self._model = None
            self._known.clear()
            gc.collect()
            torch.cuda.empty_cache()

    def say(self, voice: str, text: str, lang: str, stop: threading.Event) -> Iterator[bytes]:
        """PCM16, 24 kHz, mono, piece by piece. Only one voice is made at a time."""
        import numpy as np
        import torch

        with self._one:
            if stop.is_set():
                return
            # Speech runs at about 6 syllables a second; three times that is a run-away and is cut.
            longest = int(12.5 * max(4.0, len(text) / 6 * 3))
            torch.manual_seed(self._s.voice_seed)
            pieces = self._model.generate_voice_clone_streaming(
                text=text, language=LANGUAGES.get(lang, "Auto"), **self._known[voice],
                chunk_size=self._s.chunk_frames, temperature=self._s.voice_freedom, top_p=0.9, max_new_tokens=min(longest, 700))
            try:
                for sound, rate, _ in pieces:
                    if stop.is_set():
                        return
                    if rate != RATE:
                        raise RuntimeError(f"unexpected sample rate {rate}")
                    yield (np.clip(np.asarray(sound, dtype=np.float32), -1, 1) * 32767).astype("<i2").tobytes()
            finally:
                pieces.close()


def timbre(wav: Path) -> Path:
    """Where the voice itself is taken from: the whole sample when there is one."""
    whole = wav.with_suffix(".whole.wav")
    return whole if whole.exists() else wav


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
