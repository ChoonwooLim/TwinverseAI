"""NPC 대화 주소: 서명한 궁궐 사이트의 몫은 따로 있고, 서명 없는 호출은 적은 몫을 나눠 쓴다."""

import asyncio
import base64
import hashlib
import json
import time

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import FastAPI
from fastapi.testclient import TestClient
from limits import parse
from limits.storage import MemoryStorage
from limits.strategies import FixedWindowRateLimiter

from routers import npc
from services import local_llm, npc_callers


def raw(key):
    return key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def headers(key, body, *, at=None, caller="korea"):
    sent = int(at if at is not None else time.time())
    sign = key.sign(f"{sent}\n{hashlib.sha256(body).hexdigest()}".encode())
    return {"content-type": "application/json", "x-npc-caller": caller, "x-npc-time": str(sent), "x-npc-sign": base64.urlsafe_b64encode(sign).decode().rstrip("=")}


BODY = json.dumps({"npc_id": "a", "npc_name": "길잡이", "npc_role": "guide", "sender_name": "Guest", "message": "안녕하세요"}).encode()


@pytest.fixture
def site(monkeypatch):
    key, served = Ed25519PrivateKey.generate(), {"key": None, "reads": 0}
    served["key"] = raw(key)

    async def fetch(url):
        served["reads"] += 1
        if served["key"] is None:
            raise OSError("unreachable")
        return served["key"]

    async def answer(messages, **kwargs):
        return local_llm.ChatResult(text="어서 오세요", backend="ollama", model="gemma3:12b")

    monkeypatch.setattr(npc_callers, "_fetch_key", fetch)
    monkeypatch.setattr(npc_callers, "_keys", {})
    monkeypatch.setattr(npc_callers, "_limits", FixedWindowRateLimiter(MemoryStorage()))
    monkeypatch.setattr(npc_callers, "SIGNED_LIMIT", parse("6/minute"))
    monkeypatch.setattr(npc_callers, "GUEST_LIMIT", parse("2/minute"))
    monkeypatch.setattr(npc_callers, "GUESTS_LIMIT", parse("3/minute"))
    monkeypatch.setattr(npc.local_llm, "chat", answer)
    app = FastAPI()
    app.include_router(npc.router, prefix="/api/npc")
    client = TestClient(app)
    client.key, client.served = key, served
    client.ask = lambda head, body=BODY: client.post("/api/npc/chat", content=body, headers=head).status_code
    return client


def plain(ip):
    return {"content-type": "application/json", "cf-connecting-ip": ip}


def test_unsigned_callers_still_work_but_share_a_small_part(site):
    assert [site.ask(plain("1.1.1.1")) for _ in range(3)] == [200, 200, 429]
    assert [site.ask(plain("2.2.2.2")) for _ in range(2)] == [200, 429], "all strangers together have a limit too"
    assert [site.ask(headers(site.key, BODY)) for _ in range(7)] == [200] * 6 + [429], "the palace keeps its own share"
    assert site.served["reads"] == 1


def test_a_wrong_signature_counts_as_unsigned(site):
    other = Ed25519PrivateKey.generate()
    check = lambda head, body=BODY: asyncio.run(npc_callers.signed_caller(_Asked(head), body))
    assert check(headers(site.key, BODY)) == "korea"
    assert check(headers(other, BODY)) is None
    assert check(headers(site.key, BODY), BODY + b" ") is None
    assert check(headers(site.key, BODY, at=time.time() - 900)) is None
    assert check(headers(site.key, BODY, caller="https://evil.test")) is None
    assert check({"x-npc-caller": "korea", "x-npc-time": "now", "x-npc-sign": "??"}) is None
    assert check({"x-npc-caller": "korea", "x-npc-time": "1", "x-npc-sign": "é"}) is None


def test_a_new_key_is_noticed_and_an_old_one_survives_an_outage(site, monkeypatch):
    monkeypatch.setattr(npc_callers, "KEY_RETRY", -1)
    check = lambda key: asyncio.run(npc_callers.signed_caller(_Asked(headers(key, BODY)), BODY))
    assert check(site.key) == "korea"
    new = Ed25519PrivateKey.generate()
    site.served["key"] = raw(new)
    assert check(new) == "korea" and check(site.key) is None
    site.served["key"] = None
    monkeypatch.setattr(npc_callers, "KEY_AGE", -1)
    assert check(new) == "korea"


def b64(key):
    return base64.urlsafe_b64encode(raw(key)).decode().rstrip("=")


def test_the_unreal_palace_has_its_own_share(site, monkeypatch):
    unreal = Ed25519PrivateKey.generate()
    monkeypatch.setattr(npc_callers, "KEYS", {"unreal": b64(unreal)})
    monkeypatch.setattr(npc_callers, "CALLER_LIMITS", {"unreal": parse("4/minute")})
    ask = lambda head: site.post("/api/npc/chat", content=BODY, headers=head)
    first = ask(headers(unreal, BODY, caller="unreal"))
    assert (first.status_code, first.headers["x-npc-share"]) == (200, "unreal")
    assert [ask(headers(unreal, BODY, caller="unreal")).status_code for _ in range(4)] == [200, 200, 200, 429]
    assert [site.ask(headers(site.key, BODY)) for _ in range(6)] == [200] * 6, "it takes nothing from the web palace"
    guest = ask(plain("9.9.9.9"))
    assert (guest.status_code, guest.headers["x-npc-share"]) == (200, "guest"), "nor from the others"


def test_the_unreal_key_opens_nothing_else(site, monkeypatch):
    unreal = Ed25519PrivateKey.generate()
    check = lambda head: asyncio.run(npc_callers.signed_caller(_Asked(head), BODY))
    monkeypatch.setattr(npc_callers, "KEYS", {"unreal": ""})
    assert check(headers(unreal, BODY, caller="unreal")) is None, "no key is written down yet"
    monkeypatch.setattr(npc_callers, "KEYS", {"unreal": b64(unreal)})
    assert check(headers(unreal, BODY, caller="unreal")) == "unreal"
    assert check(headers(unreal, BODY)) is None
    assert check(headers(site.key, BODY, caller="unreal")) is None
    assert check(headers(unreal, BODY, caller="unreal", at=time.time() - 900)) is None


def test_the_written_keys_are_public_halves():
    """32 bytes, which a private key file (PKCS#8, 48 bytes) is not."""
    for name, key in npc_callers.KEYS.items():
        assert len(npc_callers._decode(key)) in (0, 32), name


def test_a_very_long_question_is_refused(site):
    long = json.dumps({"npc_id": "a", "npc_name": "a", "npc_role": "a", "sender_name": "a", "message": "a" * 40_000}).encode()
    assert site.ask(plain("3.3.3.3"), long) == 413


class _Asked:
    def __init__(self, headers):
        self.headers = headers
