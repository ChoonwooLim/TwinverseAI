"""Public pixel-streaming launcher: anonymous visitors get their own UE5 session on the GPU server.

The browser never talks to the PS2 spawner directly. This router identifies each browser with a
signed, httpOnly visitor cookie and forwards spawn/status/heartbeat/terminate calls to the
spawner's server-to-server API (``/api/ps2/svc/*``) with the service key, which never leaves
the backend. Only {session_id, player_url, status, app} is returned to the browser.
"""
import hashlib
import hmac
import logging
import os
import re
import uuid
from typing import Optional

import httpx
from fastapi import APIRouter, Path, Request
from fastapi.responses import JSONResponse

from rate_limit import limiter
from services.auth_service import SECRET_KEY

logger = logging.getLogger(__name__)

router = APIRouter()

COOKIE_NAME = "tv_stream_visitor"
COOKIE_PATH = "/api/stream"
COOKIE_MAX_AGE = 60 * 60 * 24 * 30
_COOKIE_KEY = hmac.digest(SECRET_KEY.encode(), b"twinverse:stream-visitor:v1", "sha256")
_UUID_RE = re.compile(r"^[0-9a-f]{32}$")
SESSION_ID_PATTERN = r"^session_[0-9a-f]{12}$"
EXTERNAL_USER_PREFIX = "twinverseai:visitor:"

DEFAULT_SVC_URL = "https://ps2-api.twinverse.org"
DEFAULT_APPS = "shipyard"
UPSTREAM_TIMEOUT = 15.0

# Tests replace this with an httpx.MockTransport; production uses the default network transport.
_TRANSPORT: Optional[httpx.AsyncBaseTransport] = None

MSG_NOT_CONFIGURED = "픽셀 스트리밍이 아직 설정되지 않았습니다."
MSG_FULL = "지금은 동시 접속이 모두 사용 중입니다(최대 3). 잠시 후 다시 시도해 주세요."
MSG_UPSTREAM = "스트리밍 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요."
MSG_UPSTREAM_ERROR = "스트리밍 서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요."
MSG_UNKNOWN_APP = "알 수 없는 스트리밍 앱입니다."
MSG_NO_SESSION = "스트리밍 세션을 찾을 수 없습니다. 다시 시작해 주세요."
MSG_RATE = "요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요."

_NO_STORE = {"Cache-Control": "no-store"}


class StreamError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


# ── Configuration (read per request so env changes and tests apply without re-import) ──

def _allowed_apps() -> set[str]:
    raw = os.getenv("PS2_STREAM_APPS", DEFAULT_APPS)
    return {a.strip() for a in raw.split(",") if a.strip()}


def _svc_url() -> str:
    return (os.getenv("PS2_SVC_URL", "").strip() or DEFAULT_SVC_URL).rstrip("/")


def _service_key() -> str:
    return os.getenv("PS2_API_KEY", "").strip()


def _cookie_secure() -> bool:
    frontend = os.getenv("FRONTEND_URL", "").strip().lower()
    return not (frontend.startswith("http://localhost") or frontend.startswith("http://127.0.0.1"))


# ── Visitor identity ──

def _sign(visitor: str) -> str:
    return hmac.new(_COOKIE_KEY, visitor.encode(), hashlib.sha256).hexdigest()


def _parse_cookie(value: Optional[str]) -> Optional[str]:
    if not value or len(value) > 200 or value.count(".") != 1:
        return None
    visitor, sig = value.split(".", 1)
    if not _UUID_RE.match(visitor):
        return None
    if not hmac.compare_digest(sig, _sign(visitor)):
        return None
    return visitor


def _visitor(request: Request) -> tuple[str, bool]:
    """Return (visitor id, is_new). Missing or tampered cookies yield a fresh id."""
    existing = _parse_cookie(request.cookies.get(COOKIE_NAME))
    if existing:
        return existing, False
    return uuid.uuid4().hex, True


def _finish(response: JSONResponse, visitor: str, is_new: bool) -> JSONResponse:
    response.headers.update(_NO_STORE)
    if is_new:
        response.set_cookie(
            COOKIE_NAME,
            f"{visitor}.{_sign(visitor)}",
            max_age=COOKIE_MAX_AGE,
            path=COOKIE_PATH,
            httponly=True,
            secure=_cookie_secure(),
            samesite="lax",
        )
    return response


# ── Upstream ──

def _check_app(app: str) -> None:
    if app not in _allowed_apps():
        raise StreamError(404, MSG_UNKNOWN_APP)


def _upstream_detail(resp: httpx.Response) -> str:
    try:
        data = resp.json()
    except ValueError:
        return resp.text[:200]
    if isinstance(data, dict):
        return str(data.get("detail", ""))
    return ""


async def _call(method: str, path: str, visitor: str, json: Optional[dict] = None) -> dict:
    key = _service_key()
    if not key:
        raise StreamError(503, MSG_NOT_CONFIGURED)
    headers = {
        "X-PS2-Service-Key": key,
        "X-PS2-External-User": f"{EXTERNAL_USER_PREFIX}{visitor}",
    }
    try:
        async with httpx.AsyncClient(timeout=UPSTREAM_TIMEOUT, transport=_TRANSPORT) as client:
            resp = await client.request(method, f"{_svc_url()}{path}", headers=headers, json=json)
    except httpx.HTTPError as e:
        logger.warning("[ps2_stream] upstream %s %s failed: %s", method, path, type(e).__name__)
        raise StreamError(502, MSG_UPSTREAM)

    if resp.status_code == 503:
        detail = _upstream_detail(resp)
        if "maximum instances" in detail.lower():
            raise StreamError(503, MSG_FULL)
        logger.warning("[ps2_stream] upstream 503 on %s: %s", path, detail)
        raise StreamError(502, MSG_UPSTREAM_ERROR)
    if resp.status_code == 404:
        raise StreamError(404, MSG_NO_SESSION)
    if resp.status_code == 429:
        raise StreamError(429, MSG_RATE)
    if resp.status_code >= 400:
        logger.warning("[ps2_stream] upstream %s on %s: %s", resp.status_code, path, _upstream_detail(resp))
        raise StreamError(502, MSG_UPSTREAM_ERROR)
    try:
        data = resp.json()
    except ValueError:
        raise StreamError(502, MSG_UPSTREAM_ERROR)
    if not isinstance(data, dict):
        raise StreamError(502, MSG_UPSTREAM_ERROR)
    return data


def _public_record(data: dict, app: str) -> dict:
    session_id = str(data.get("session_id", ""))
    player_url = str(data.get("player_url", ""))
    status = str(data.get("status", ""))
    if not re.match(SESSION_ID_PATTERN, session_id) or not player_url.startswith(("https://", "http://")):
        logger.warning("[ps2_stream] upstream returned an unexpected record")
        raise StreamError(502, MSG_UPSTREAM_ERROR)
    return {"session_id": session_id, "player_url": player_url, "status": status, "app": app}


async def _session_call(request: Request, app: str, method: str, path: str,
                        json: Optional[dict] = None) -> JSONResponse:
    visitor, is_new = _visitor(request)
    try:
        _check_app(app)
        data = await _call(method, path, visitor, json=json)
        response = JSONResponse(_public_record(data, app))
    except StreamError as e:
        response = JSONResponse({"detail": e.detail}, status_code=e.status_code)
    return _finish(response, visitor, is_new)


# ── Endpoints ──

SessionId = Path(..., pattern=SESSION_ID_PATTERN, max_length=32)


@router.get("/health")
@limiter.limit("30/minute")
async def stream_health(request: Request):
    """Availability for the launch page. Reports configured=false without calling upstream."""
    if not _service_key():
        return JSONResponse({"configured": False, "available": False, "active_instances": 0,
                             "max_instances": 0}, headers=_NO_STORE)
    try:
        async with httpx.AsyncClient(timeout=UPSTREAM_TIMEOUT, transport=_TRANSPORT) as client:
            resp = await client.get(f"{_svc_url()}/api/ps2/health")
        resp.raise_for_status()
        data = resp.json()
        body = {
            "configured": True,
            "available": bool(data.get("available")),
            "active_instances": int(data.get("active_instances") or 0),
            "max_instances": int(data.get("max_instances") or 0),
        }
    except (httpx.HTTPError, ValueError, TypeError, AttributeError) as e:
        logger.warning("[ps2_stream] health check failed: %s", type(e).__name__)
        return JSONResponse({"detail": MSG_UPSTREAM}, status_code=502, headers=_NO_STORE)
    return JSONResponse(body, headers=_NO_STORE)


@router.post("/{app}/spawn")
@limiter.limit("3/minute")
async def stream_spawn(request: Request, app: str):
    return await _session_call(request, app, "POST", "/api/ps2/svc/spawn", json={"app": app})


@router.get("/{app}/status/{session_id}")
@limiter.limit("60/minute")
async def stream_status(request: Request, app: str, session_id: str = SessionId):
    return await _session_call(request, app, "GET", f"/api/ps2/svc/status/{session_id}")


@router.post("/{app}/heartbeat/{session_id}")
@limiter.limit("60/minute")
async def stream_heartbeat(request: Request, app: str, session_id: str = SessionId):
    return await _session_call(request, app, "POST", f"/api/ps2/svc/heartbeat/{session_id}")


@router.post("/{app}/terminate/{session_id}")
@limiter.limit("20/minute")
async def stream_terminate(request: Request, app: str, session_id: str = SessionId):
    """Accepts any (or no) body so navigator.sendBeacon can call it on page exit."""
    return await _session_call(request, app, "POST", f"/api/ps2/svc/terminate/{session_id}")
