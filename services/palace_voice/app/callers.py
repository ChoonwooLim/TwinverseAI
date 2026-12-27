"""Only the palace website may use this service. It signs each request with an Ed25519 key that only its server has;
the public half is read from the site. Same scheme as backend/services/npc_callers.py, but here there are no guests."""

from __future__ import annotations

import base64
import hashlib
import logging
import time

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

logger = logging.getLogger("palace_voice")
# Fixed in the code on purpose: a caller must not be able to say where its key is.
KEY_URLS = {"korea": "https://korea.twinverse.org/api/v1/npc/key"}
CLOCK_SLACK, KEY_AGE, KEY_RETRY = 300, 3600, 30


def decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


async def fetch_key(url: str) -> bytes:
    async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
        res = await client.get(url, headers={"accept": "application/json"})
        res.raise_for_status()
        jwk = res.json()
    key = decode(jwk["x"])
    if jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519" or len(key) != 32:
        raise ValueError("not an Ed25519 key")
    return key


class Callers:
    def __init__(self, extra: dict[str, str] | None = None) -> None:
        self._fixed = {name: decode(key) for name, key in (extra or {}).items()}
        self._held: dict[str, bytes] = {}
        self._read: dict[str, float] = {}
        self._tried: dict[str, float] = {}

    async def _key(self, name: str, fresh: bool = False) -> bytes | None:
        if name in self._fixed:
            return self._fixed[name]
        now, never = time.monotonic(), float("-inf")
        if (fresh or now - self._read.get(name, never) > KEY_AGE) and now - self._tried.get(name, never) > KEY_RETRY:
            self._tried[name] = now
            try:
                self._held[name], self._read[name] = await fetch_key(KEY_URLS[name]), now
            except Exception as e:  # an old key is kept while the site cannot be reached
                logger.warning("key of %s could not be read: %s", name, type(e).__name__)
        return self._held.get(name)

    async def name_of(self, headers, body: bytes) -> str | None:
        name = headers.get("x-npc-caller", "")
        if name not in KEY_URLS and name not in self._fixed:
            return None
        try:
            sent, sign = int(headers.get("x-npc-time", "")), decode(headers.get("x-npc-sign", ""))
        except ValueError:
            return None
        if abs(time.time() - sent) > CLOCK_SLACK or len(sign) != 64:
            return None
        text = f"{sent}\n{hashlib.sha256(body).hexdigest()}".encode()
        for fresh in (False, True):  # the site may have a new key since we last looked
            key = await self._key(name, fresh)
            if key and _fits(key, sign, text):
                return name
        return None


def _fits(key: bytes, sign: bytes, text: bytes) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(key).verify(sign, text)
        return True
    except (InvalidSignature, ValueError):
        return False
