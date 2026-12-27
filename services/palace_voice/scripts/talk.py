"""One whole turn against the running service, timed the way a guest feels it. Needs a private key file made for the test:

    python -m scripts.talk key.pem question.wav system.txt [turns]
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import sys
import time
import wave

import httpx
from cryptography.hazmat.primitives.serialization import load_pem_private_key

URL = "http://127.0.0.1:8101"


def main(key_file: str, wav: str, system_file: str, turns: int) -> None:
    key = load_pem_private_key(open(key_file, "rb").read(), None)

    def signed(body: bytes) -> dict[str, str]:
        at = str(int(time.time()))
        return {"x-npc-caller": "test", "x-npc-time": at, "x-npc-sign": base64.urlsafe_b64encode(key.sign(f"{at}\n{hashlib.sha256(body).hexdigest()}".encode())).decode().rstrip("=")}

    with wave.open(wav) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (16_000, 1, 2), "16 kHz mono PCM16"
        pcm = w.readframes(w.getnframes())
    system = open(system_file, encoding="utf-8").read()
    with httpx.Client(base_url=URL, timeout=90) as c:
        for n in range(turns):
            warm = json.dumps({"system": system, "messages": [{"role": "user", "content": "[Guest]:"}], "warm": True}).encode()
            c.post("/v1/think", content=warm, headers=signed(warm))
            t, took = time.perf_counter(), {}
            mark = lambda k: took.setdefault(k, round((time.perf_counter() - t) * 1000))
            heard = c.post("/v1/hear?lang=ko", content=pcm, headers=signed(pcm)).json()["text"]
            mark("heard")
            ask, text = json.dumps({"system": system, "messages": [{"role": "user", "content": f"[Guest]: {heard}"}]}).encode(), ""
            with c.stream("POST", "/v1/think", content=ask, headers=signed(ask)) as r:
                for line in r.iter_lines():
                    text += json.loads(line).get("d", "")
                    if whole := re.match(r".*?[.!?…]+(?=\s)", text, re.S):
                        text = whole[0]
                        break
            mark("words")
            say = json.dumps({"voice": "sumunjang", "text": text.strip()[:300], "lang": "ko"}).encode()
            with c.stream("POST", "/v1/say", content=say, headers=signed(say)) as r:
                size = 0
                for piece in r.iter_bytes():
                    mark("sound")
                    size += len(piece)
            print(n + 1, took, f"{size / 48_000:.1f} s of sound |", heard, "|", text.strip(), flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:4], int(sys.argv[4]) if len(sys.argv) > 4 else 5)
