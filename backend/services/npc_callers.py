"""Who is asking the NPC chat API, and how often they may.

The palace website (korea.twinverse.org) signs every question with an Ed25519 key that only its server has.
We read the public half from the site itself, so there is no shared secret to store or rotate here.
The palace built in Unreal signs too, but not from inside the game, whose files anybody can open: a small relay
beside it holds the key (tools/npc-relay). Its public half stands below.
A signed caller has its own share. Everyone else (the Unreal office, or a stranger) shares a small one,
so nobody can use up the language model or silence the palace.
"""

import base64
import hashlib
import logging
import os
import time
from dataclasses import dataclass, field

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import HTTPException, Request, Response
from limits import parse
from limits.storage import MemoryStorage
from limits.strategies import FixedWindowRateLimiter

logger = logging.getLogger("twinverse.npc")

# Addresses are fixed in the code on purpose: a caller must not be able to say where its key is.
KEY_URLS = {"korea": "https://korea.twinverse.org/api/v1/npc/key"}
# Callers without an address of their own. Only public halves belong here; an empty one lets nobody in.
KEYS = {"unreal": ""}
CLOCK_SLACK = 300  # seconds
KEY_AGE = 3600
KEY_RETRY = 30

SIGNED_LIMIT = parse(os.getenv("NPC_SIGNED_LIMIT", "120/minute"))
# The language model answers about 20 to 30 questions a minute. The people of the web palace must not wait behind passers-by.
CALLER_LIMITS = {"unreal": parse(os.getenv("NPC_UNREAL_LIMIT", "60/minute"))}
GUEST_LIMIT = parse(os.getenv("NPC_GUEST_LIMIT", "20/minute"))
GUESTS_LIMIT = parse(os.getenv("NPC_GUESTS_LIMIT", "40/minute"))  # all unsigned callers together
BODY_MAX = 64_000
GUEST_BODY_MAX = 32_000

_limits = FixedWindowRateLimiter(MemoryStorage())


@dataclass
class _Key:
    value: bytes | None = None
    read_at: float = field(default=float("-inf"))
    tried_at: float = field(default=float("-inf"))


_keys: dict[str, _Key] = {}


def _decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


async def _fetch_key(url: str) -> bytes:
    async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
        res = await client.get(url, headers={"accept": "application/json"})
        res.raise_for_status()
        jwk = res.json()
    if jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519":
        raise ValueError("not an Ed25519 key")
    key = _decode(jwk["x"])
    if len(key) != 32:
        raise ValueError("wrong key length")
    return key


async def _key_of(caller: str, fresh: bool = False) -> bytes | None:
    """The caller's public key. An old one is kept when the site cannot be reached for a while."""
    if caller in KEYS:
        return _decode(KEYS[caller]) or None
    held, now = _keys.setdefault(caller, _Key()), time.monotonic()
    if (fresh or now - held.read_at > KEY_AGE) and now - held.tried_at > KEY_RETRY:
        held.tried_at = now
        try:
            held.value, held.read_at = await _fetch_key(KEY_URLS[caller]), now
        except Exception as e:
            logger.warning("npc caller key of %s could not be read: %s", caller, type(e).__name__)
    return held.value


def _fits(key: bytes | None, sign: bytes, text: bytes) -> bool:
    if key is None:
        return False
    try:
        Ed25519PublicKey.from_public_bytes(key).verify(sign, text)
        return True
    except (InvalidSignature, ValueError):
        return False


async def signed_caller(request: Request, body: bytes) -> str | None:
    """The name of the site that signed this question, or None."""
    caller = request.headers.get("x-npc-caller", "")
    if caller not in KEY_URLS and caller not in KEYS:
        return None
    try:
        sent = int(request.headers.get("x-npc-time", ""))
        sign = _decode(request.headers.get("x-npc-sign", ""))
    except ValueError:
        return None
    if abs(time.time() - sent) > CLOCK_SLACK or len(sign) != 64:
        return None
    text = f"{sent}\n{hashlib.sha256(body).hexdigest()}".encode()
    if _fits(await _key_of(caller), sign, text):
        return caller
    if caller in KEYS:
        return None
    # The site may have a new key since we last looked.
    return caller if _fits(await _key_of(caller, fresh=True), sign, text) else None


def client_ip(request: Request) -> str:
    """Behind Cloudflare every connection comes from the proxy, so the visitor's address is in a header."""
    return (request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "") or "unknown").strip()[:64]


async def admit(request: Request, response: Response) -> str | None:
    """Lets a question through or answers 413/429. Returns the signed caller's name, or None.
    The answer says whose share was used, so a caller can see whether its signature was taken."""
    body = await request.body()
    caller = await signed_caller(request, body)
    if len(body) > (BODY_MAX if caller else GUEST_BODY_MAX):
        raise HTTPException(status_code=413, detail="The question is too long.")
    if caller:
        ok = _limits.hit(CALLER_LIMITS.get(caller, SIGNED_LIMIT), "signed", caller)
    else:
        ok = _limits.hit(GUEST_LIMIT, "guest", client_ip(request)) and _limits.hit(GUESTS_LIMIT, "guests")
    if not ok:
        raise HTTPException(status_code=429, detail="Too many questions. Please try again in a minute.", headers={"Retry-After": "60", "X-NPC-Share": caller or "guest"})
    response.headers["X-NPC-Share"] = caller or "guest"
    return caller
