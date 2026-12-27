"""Speech to text with faster-whisper. The sound lives in memory only while it is being read."""

from __future__ import annotations

import re
from dataclasses import dataclass

from .config import Settings

# Names a guest is likely to say. Whisper spells them right when it has seen them once.
NAMES = "경복궁, 광화문, 수문장, 월대, 해치, 흥례문, 근정전, 사정전, 강녕전, 교태전, 경회루, 수정전, 향원정, 건청궁, 집옥재, 자경전, 소주방, 동궁, 한복"
# What Whisper writes when it hears nothing but breath or street noise: lines from the end of videos.
GHOSTS = re.compile(r"시청해\s*주셔서|구독과?\s*좋아요|구독\s*부탁|자막\s*(?:제공|by)|한글\s*자막|MBC\s*뉴스|다음\s*영상에서|thanks? (?:you )?for watching|subscribe|ご視聴|字幕", re.I)
LANGS = {"ko", "en", "ja", "zh", "es", "fr", "de", "pt", "vi", "th", "id", "ru", "ar"}


@dataclass(frozen=True)
class Heard:
    text: str
    lang: str


class Ears:
    def __init__(self, settings: Settings) -> None:
        self._s, self._model = settings, None

    def load(self) -> None:
        from faster_whisper import WhisperModel

        threads = 0 if self._s.whisper_device == "cuda" else 16
        self._model = WhisperModel(self._s.whisper_model, device=self._s.whisper_device, compute_type=self._s.whisper_compute, cpu_threads=threads)
        self.hear(b"\0\0" * 16_000, "ko", guard=False)  # the first run builds the kernels

    def unload(self) -> None:
        if self._model:
            self._model.model.unload_model()
        self._model = None

    def hear(self, pcm16: bytes, lang: str | None, guard: bool = True) -> Heard:
        import numpy as np

        audio = np.frombuffer(pcm16, dtype="<i2").astype(np.float32) / 32768.0
        segments, info = self._model.transcribe(
            audio, language=lang if lang in LANGS else None, beam_size=5, temperature=0.0,
            condition_on_previous_text=False, without_timestamps=True, vad_filter=guard,
            vad_parameters={"min_silence_duration_ms": 700, "speech_pad_ms": 200} if guard else None,
            hotwords=NAMES if lang in (None, "ko") else None,
        )
        # A piece that is probably not speech, and that the model itself is unsure of, is left out rather than guessed.
        kept = [s.text for s in segments if not (s.no_speech_prob > 0.6 and s.avg_logprob < -0.8)]
        text = re.sub(r"\s+", " ", "".join(kept)).strip()
        if GHOSTS.search(text) or not re.search(r"\w", text):
            text = ""
        return Heard(text, info.language if info.language in LANGS else (lang or "en"))
