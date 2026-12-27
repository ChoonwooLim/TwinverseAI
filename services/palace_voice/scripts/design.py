"""Makes voices from written descriptions (Qwen3-TTS VoiceDesign). No recording of a person goes in, and no person is named.

    python -m scripts.design out/            every voice in LOOKS, two takes each
"""

from __future__ import annotations

import sys
from pathlib import Path

from app.config import Settings
from app.mouth import claim

# The gate captain of Gwanghwamun: an officer in his thirties, brave, but kind to guests.
WORDS = "멈추시오! 허허, 겁먹지 마시오. 나는 광화문을 지키는 수문장이오. 먼 길 오시느라 고생이 많으셨소. 자, 안으로 드시지요."
LOOKS = {
    "a": "A Korean man in his late thirties, a palace guard officer. Deep, resonant baritone from the chest, firm and dignified, with a warm smile underneath. Clear Seoul pronunciation, measured pace, like a period drama.",
    "b": "A Korean man in his early thirties, a young military officer. Bright, strong mid-low voice, energetic and confident, friendly to visitors. Crisp Seoul pronunciation, lively but unhurried pace.",
    "c": "A Korean man of about fifty, a veteran guard captain. Low, slightly husky and weathered voice, calm authority, generous and good-humoured. Slow, clear Seoul pronunciation with natural pauses.",
    "d": "A Korean man in his mid thirties. Soft, warm baritone, close and natural as if talking to one guest in front of him, gentle but upright. Clear Seoul pronunciation, relaxed pace, not theatrical.",
}


def main(out: Path) -> None:
    import soundfile
    import torch
    from faster_qwen3_tts import FasterQwen3TTS

    out.mkdir(parents=True, exist_ok=True)
    claim(Settings())
    model = FasterQwen3TTS.from_pretrained("Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign", max_seq_len=1024)
    for name, look in LOOKS.items():
        for take in (1, 2):
            torch.manual_seed(take)
            sound, rate = model.generate_voice_design(text=WORDS, instruct=look, language="Korean", max_new_tokens=400)
            soundfile.write(out / f"{name}{take}.wav", sound[0], rate, subtype="PCM_16")
            (out / f"{name}{take}.txt").write_text(WORDS + "\n", encoding="utf-8")
            print(name, take, f"{len(sound[0]) / rate:.1f} s", flush=True)
    print(f"most memory used: {torch.cuda.max_memory_reserved() / 2**30:.2f} GB")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
