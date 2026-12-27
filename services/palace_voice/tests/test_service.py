"""The contract with the palace website, with stand-ins for the models."""

import asyncio
import base64
import dataclasses
import gc
import hashlib
import json
import time
import weakref

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi.testclient import TestClient

from app.config import Settings
from app.ears import GHOSTS, Heard
from app.main import create_app
from app.mouth import find_voices, timbre
from app.rest import Rest

KEY = Ed25519PrivateKey.generate()
PUBLIC = base64.urlsafe_b64encode(KEY.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)).decode().rstrip("=")


def signed(body: bytes, key=KEY, at=None, name="test"):
    sent = int(at or time.time())
    sign = key.sign(f"{sent}\n{hashlib.sha256(body).hexdigest()}".encode())
    return {"x-npc-caller": name, "x-npc-time": str(sent), "x-npc-sign": base64.urlsafe_b64encode(sign).decode().rstrip("=")}


class Ears:
    loads, room = 0, True
    def load(self):
        if not self.room: raise RuntimeError("card full")
        type(self).loads += 1
    def unload(self): pass
    def hear(self, pcm, lang): return Heard("광화문은 어떤 문인가요?", lang or "ko")


class Mouth:
    voices, broken = ["sumunjang"], False
    def load(self): pass
    def unload(self): pass
    def say(self, voice, text, lang, stop):
        if self.broken: raise RuntimeError("card full")
        for i in range(3):
            if stop.is_set(): return
            yield bytes([i, 0]) * 10


def ollama(request: httpx.Request) -> httpx.Response:
    ask = json.loads(request.content)
    assert ask["stream"] and ask["options"]["num_predict"] in (1, 512) and ask["messages"][0]["role"] == "system"
    if ask["messages"][0]["content"] == "fail":
        return httpx.Response(500)
    lines = [{"message": {"content": "어서 "}}, {"message": {"content": "오시오."}}, {"done": True, "message": {"content": ""}}]
    return httpx.Response(200, text="\n".join(json.dumps(x) for x in lines))


@pytest.fixture
def client():
    settings = dataclasses.replace(Settings(), extra_keys={"test": PUBLIC}, max_seconds=2)
    with TestClient(create_app(settings, Ears(), Mouth(), httpx.MockTransport(ollama))) as c:
        yield c


def post(c, path, body, **kw):
    body = body if isinstance(body, bytes) else json.dumps(body).encode()
    return c.post(path, content=body, headers=signed(body, **kw))


def test_strangers_are_refused(client):
    body = b"\0\0" * 8000
    assert client.post("/v1/hear", content=body).status_code == 401
    assert post(client, "/v1/hear", body, key=Ed25519PrivateKey.generate()).status_code == 401
    assert post(client, "/v1/hear", body, at=time.time() - 900).status_code == 401
    assert post(client, "/v1/hear", body, name="nobody").status_code == 401
    assert client.post("/v1/hear", content=body, headers=signed(b"other")).status_code == 401


def test_hears(client):
    assert post(client, "/v1/hear?lang=ko", b"\0\0" * 8000).json()["text"].startswith("광화문")
    assert post(client, "/v1/hear?lang=ko", b"\0\0" * 100).json()["text"] == ""
    assert post(client, "/v1/hear?lang=ko", b"\0\0" * 40_000).status_code == 413


def test_thinks_word_by_word_and_says_when_it_fails(client):
    ask = {"system": "you", "messages": [{"role": "user", "content": "안녕"}]}
    got = [json.loads(x) for x in post(client, "/v1/think", ask).text.splitlines()]
    assert got == [{"d": "어서 "}, {"d": "오시오."}, {"done": True}]
    assert post(client, "/v1/think", {**ask, "system": "fail"}).text.strip() == '{"failed": true}'
    assert post(client, "/v1/think", {"system": "you", "messages": []}).status_code == 400


def test_speaks_in_pieces(client):
    res = post(client, "/v1/say", {"voice": "sumunjang", "text": "어서 오시오.", "lang": "ko"})
    assert res.content == b"\0\0" * 10 + b"\1\0" * 10 + b"\2\0" * 10 and "24000" in res.headers["content-type"]
    assert post(client, "/v1/say", {"voice": "../etc", "text": "a"}).status_code == 404
    assert post(client, "/v1/say", {"voice": "sumunjang", "text": "가" * 301}).status_code == 400


def test_a_failed_voice_is_an_error_and_frees_its_place(client, monkeypatch):
    monkeypatch.setattr(Mouth, "broken", True)
    for _ in range(9):  # more than may wait at once
        assert post(client, "/v1/say", {"voice": "sumunjang", "text": "어서"}).status_code == 503
    monkeypatch.setattr(Mouth, "broken", False)
    assert post(client, "/v1/say", {"voice": "sumunjang", "text": "어서"}).status_code == 200


def test_lines_whisper_invents_from_noise():
    assert GHOSTS.search("시청해주셔서 감사합니다.") and GHOSTS.search("Thank you for watching!")
    assert not GHOSTS.search("감사합니다. 근정전은 어디예요?")


def test_the_card_is_used_only_while_somebody_is_around(monkeypatch):
    settings = dataclasses.replace(Settings(), extra_keys={"test": PUBLIC}, idle_minutes=0.0005)
    watch = Rest.watch
    monkeypatch.setattr(Rest, "watch", lambda self: watch(self, 0.01))
    monkeypatch.setattr(Ears, "loads", 0)
    ask = {"voice": "sumunjang", "text": "어서", "lang": "ko"}
    with TestClient(create_app(settings, Ears(), Mouth(), httpx.MockTransport(ollama))) as c:
        assert c.get("/ready").json() == {"ready": True, "awake": False, "voices": ["sumunjang"]} and Ears.loads == 0
        assert post(c, "/v1/say", ask).status_code == 200 and Ears.loads == 1
        time.sleep(0.3)
        assert c.get("/ready").json()["awake"] is False
        assert post(c, "/v1/hear?lang=ko", b"\0\0" * 8000).status_code == 200 and Ears.loads == 2


def test_no_room_on_the_card_is_said_and_not_forced(client, monkeypatch):
    monkeypatch.setattr(Ears, "room", False)
    assert post(client, "/v1/hear?lang=ko", b"\0\0" * 8000).status_code == 503
    res = client.get("/ready?wake=1")
    assert res.status_code == 503 and res.json()["ready"] is False


def test_what_was_half_loaded_is_let_go():
    class Model:
        pass

    seen = []

    def load():
        model = Model()
        seen.append(weakref.ref(model))
        raise RuntimeError("no engine")

    def unload():
        gc.collect()  # as the real one does
        seen.append(seen[0]() is None)

    async def go():
        rest = Rest(load, unload, 60)
        rest.poke()
        await rest._waking
        assert rest.awake is False and rest.possible is False

    asyncio.run(go())
    assert seen[1] is True


def test_one_line_decides_who_has_which_voice():
    found = find_voices(Settings().voices_dir)
    assert list(found) == ["sumunjang"]
    wav, words = found["sumunjang"]
    assert wav.name == "dabujin2.wav" and wav.exists() and words.startswith("먼 길 오시느라")
    assert timbre(wav).name == "dabujin2.whole.wav" and timbre(wav.with_name("nojang.wav")).name == "nojang.wav"
