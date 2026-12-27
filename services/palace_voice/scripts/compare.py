"""Speaks the same new lines with every voice in a folder, the way the service will, and measures each one:
the wait for the first sound, the speed, the pitch, and how many letters Whisper hears wrong.

    python -m scripts.compare voices-in/ out/
"""

from __future__ import annotations

import json
import re
import sys
import threading
import time
from pathlib import Path

from app.config import Settings
from app.ears import Ears
from app.mouth import RATE, claim, Mouth

LINES = [
    "경복궁에 잘 오셨소. 무엇이 궁금하시오?",
    "문 앞의 이 넓은 대를 월대라 하오. 이천이십삼 년 시월에 복원하여 다시 열었소.",
    "저기 해치 석상이 보이시오? 옳고 그름을 가리고, 불과 재앙을 막아 준다고 믿은 동물이라오.",
    "처음이시라면 근정전부터 보시는 것이 좋겠소. 허허, 내가 길을 일러 드리리다.",
]


def wrong(said: str, heard: str) -> tuple[int, int]:
    a, b = (re.sub(r"[^\w]", "", x) for x in (said, heard))
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        last, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (x != y))
    return row[-1], len(a)


def pitch(sound) -> list[float]:
    """Pitch of the voiced frames, by autocorrelation: 10, 50 and 90 per cent."""
    import numpy as np

    found, size = [], 1200
    for at in range(0, len(sound) - size, 480):
        x = sound[at:at + size] - sound[at:at + size].mean()
        if np.sqrt((x**2).mean()) < 0.02:
            continue
        c = np.correlate(x, x, "full")[size - 1:]
        k = 60 + int(np.argmax(c[60:400]))  # 60 to 400 Hz
        if c[k] > 0.5 * c[0]:
            found.append(RATE / k)
    return [round(float(v)) for v in np.percentile(found, [10, 50, 90])] if found else []


def main(voices: Path, out: Path) -> None:
    import numpy as np
    import soundfile
    import torch

    settings = Settings(voices_dir=voices)
    claim(settings)
    ears, mouth = Ears(settings), Mouth(settings)
    ears.load()
    mouth.load()
    out.mkdir(parents=True, exist_ok=True)
    report = {}
    for name in mouth.voices:
        torch.manual_seed(1)
        parts, first, speed, bad, letters, heard = [], [], [], 0, 0, []
        for line in LINES:
            start, pieces, began = time.perf_counter(), [], None
            for piece in mouth.say(name, line, "ko", threading.Event()):
                began = began or time.perf_counter() - start
                pieces.append(piece)
            took = time.perf_counter() - start
            pcm = b"".join(pieces)
            sound = np.frombuffer(pcm, "<i2").astype(np.float32) / 32768
            first.append(round(began * 1000))
            speed.append(len(sound) / RATE / took)
            at16 = np.interp(np.arange(0, len(sound), 1.5), np.arange(len(sound)), sound)
            words = ears.hear((at16 * 32767).astype("<i2").tobytes(), "ko").text
            e, n = wrong(line, words)
            bad, letters = bad + e, letters + n
            heard.append(words)
            parts += [sound, np.zeros(int(RATE * 0.45), np.float32)]
        whole = np.concatenate(parts)
        soundfile.write(out / f"{name}.wav", whole, RATE, subtype="PCM_16")
        report[name] = {"seconds": round(len(whole) / RATE, 1), "first_sound_ms": first, "times_real_time": round(min(speed), 2),
                        "letters_wrong": f"{bad}/{letters}", "pitch_hz": pitch(whole), "peak": round(float(abs(whole).max()), 2), "heard": heard}
        print(name, json.dumps(report[name], ensure_ascii=False), flush=True)
    report["memory_gb_torch"] = round(torch.cuda.max_memory_reserved() / 2**30, 2)
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print("memory of the speech model:", report["memory_gb_torch"], "GB")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
