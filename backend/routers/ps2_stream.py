"""Pixel-streaming launcher: logged-in users get their own UE5 session on the GPU server.

The browser never talks to the PS2 spawner directly. Every session endpoint requires the site's
JWT (Bearer token); the upstream owner is ``twinverseai:user:<user id>``. Calls are forwarded to the
spawner's server-to-server API (``/api/ps2/svc/*``) with the service key, which never leaves
the backend. Only {session_id, player_url, status, app} (plus ``user_name`` on spawn) is returned.
``navigator.sendBeacon`` cannot set headers, so *terminate only* also accepts the token in the body.
"""
import json as jsonlib
import logging
import os
import re
from typing import Optional
from urllib.parse import parse_qs

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Request
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlmodel import Session, select

from database import get_session
from models import User
from rate_limit import limiter
from services.auth_service import decode_access_token

logger = logging.getLogger(__name__)

router = APIRouter()

SESSION_ID_PATTERN = r"^session_[0-9a-f]{12}$"
EXTERNAL_USER_PREFIX = "twinverseai:user:"
MAX_BEACON_BODY = 4096

DEFAULT_SVC_URL = "https://ps2-api.twinverse.org"
DEFAULT_APPS = "shipyard,mhshowroom"
APP_DISPLAY_NAMES = {
    "shipyard": "그레이빙 도크 조선소",
    "mhshowroom": "메타휴먼 쇼룸",
}
UPSTREAM_TIMEOUT = 15.0

# Tests replace this with an httpx.MockTransport; production uses the default network transport.
_TRANSPORT: Optional[httpx.AsyncBaseTransport] = None

MSG_NOT_CONFIGURED = "픽셀 스트리밍이 아직 설정되지 않았습니다."
MSG_FULL = "지금은 동시 접속이 모두 사용 중입니다(최대 3). 잠시 후 다시 시도해 주세요."
MSG_UPSTREAM = "스트리밍 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요."
MSG_UPSTREAM_ERROR = "스트리밍 서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요."
MSG_UNKNOWN_APP = "알 수 없는 스트리밍 앱입니다."
MSG_NO_SESSION = "스트리밍 세션을 찾을 수 없습니다. 다시 시작해 주세요."
MSG_LOGIN_REQUIRED = "로그인한 사용자만 이용할 수 있습니다."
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


# ── Authentication ──

_bearer = HTTPBearer(auto_error=False)


def _user_from_token(token: Optional[str], db: Session) -> User:
    payload = decode_access_token(token) if token else None
    try:
        user_id = int(payload.get("sub")) if payload else None
    except (TypeError, ValueError):
        user_id = None
    user = db.exec(select(User).where(User.id == user_id)).first() if user_id is not None else None
    if not user or not user.is_active:
        raise StreamError(401, MSG_LOGIN_REQUIRED)
    return user


def _display_name(user: User) -> str:
    return str(getattr(user, "username", "") or "")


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


async def _call(method: str, path: str, user_id: int, json: Optional[dict] = None) -> dict:
    key = _service_key()
    if not key:
        raise StreamError(503, MSG_NOT_CONFIGURED)
    headers = {
        "X-PS2-Service-Key": key,
        "X-PS2-External-User": f"{EXTERNAL_USER_PREFIX}{user_id}",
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


async def _session_call(user: User, app: str, method: str, path: str,
                        json: Optional[dict] = None, with_name: bool = False) -> JSONResponse:
    try:
        _check_app(app)
        data = await _call(method, path, user.id, json=json)
        body = _public_record(data, app)
        if with_name:
            body["user_name"] = _display_name(user)
        response = JSONResponse(body)
    except StreamError as e:
        response = JSONResponse({"detail": e.detail}, status_code=e.status_code)
    response.headers.update(_NO_STORE)
    return response


def _unauthorized() -> JSONResponse:
    return JSONResponse({"detail": MSG_LOGIN_REQUIRED}, status_code=401, headers=_NO_STORE)


def stream_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer),
    db: Session = Depends(get_session),
) -> User:
    """Bearer-token auth, same JWT as the rest of the site."""
    try:
        return _user_from_token(credentials.credentials if credentials else None, db)
    except StreamError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


def _beacon_token(raw: bytes) -> Optional[str]:
    """Token from a sendBeacon body: JSON {"token": ...} (also as text/plain) or a form field."""
    text = raw[:MAX_BEACON_BODY].decode("utf-8", errors="ignore").strip()
    if not text:
        return None
    try:
        data = jsonlib.loads(text)
        if isinstance(data, dict) and isinstance(data.get("token"), str):
            return data["token"]
        return None
    except ValueError:
        pass
    values = parse_qs(text).get("token")
    return values[0] if values else None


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
async def stream_spawn(request: Request, app: str, user: User = Depends(stream_user)):
    return await _session_call(
        user,
        app,
        "POST",
        "/api/ps2/svc/spawn",
        json={"app": app, "user_name": _display_name(user)},
        with_name=True,
    )


@router.get("/{app}/status/{session_id}")
@limiter.limit("60/minute")
async def stream_status(request: Request, app: str, session_id: str = SessionId,
                        user: User = Depends(stream_user)):
    return await _session_call(user, app, "GET", f"/api/ps2/svc/status/{session_id}")


@router.post("/{app}/heartbeat/{session_id}")
@limiter.limit("60/minute")
async def stream_heartbeat(request: Request, app: str, session_id: str = SessionId,
                           user: User = Depends(stream_user)):
    return await _session_call(user, app, "POST", f"/api/ps2/svc/heartbeat/{session_id}")


@router.post("/{app}/terminate/{session_id}")
@limiter.limit("20/minute")
async def stream_terminate(
    request: Request,
    app: str,
    session_id: str = SessionId,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer),
    db: Session = Depends(get_session),
):
    """Bearer token, or (for navigator.sendBeacon on page exit) the token in the request body."""
    try:
        if credentials:
            token = credentials.credentials
        else:
            token = _beacon_token(await request.body())
        user = _user_from_token(token, db)
    except StreamError:
        return _unauthorized()
    return await _session_call(user, app, "POST", f"/api/ps2/svc/terminate/{session_id}")
