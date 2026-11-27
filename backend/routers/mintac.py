"""Member-only delivery of the exact approved Mintac archive."""
import hashlib
import io
import os
import tempfile
import time
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials
from jose import JWTError, jwt
from sqlmodel import Session

from database import get_session
from deps import get_current_user, security
from models import User
from services.auth_service import decode_access_token
from services.mintac_session import COOKIE_AUDIENCE, COOKIE_KEY, COOKIE_NAME, COOKIE_PATH, COOKIE_TTL
from upload_paths import get_uploads_dir

router = APIRouter()
_MAX_ZIP = 3 * 1024 * 1024
_ASSETS = {
    "atlas.css": (4829, "d6240e41266b882ab6895942399fb782d22adb14c521edb5b8b7dbfc69e7b368", "text/css"),
    "atlas.js": (176789, "8bfb0f634d63f64d08bcf629ac0b5436311ac718efb8ce1207878dc1d8b46fd4", "text/javascript"),
    "index.html": (5839, "263f307853a86b763e66a7887e7efc1dd7cca437fb8718db376022884adc3920", "text/html"),
    "mintac-buildings-v1.geojson": (193938, "ea018738aa0d8fc76f8abc669172a0c7a060a840c510c18cb569ba04fce4200d", "application/geo+json"),
    "mintac-terrain-v1.bin": (1784274, "d7cfae06bcaf649ded4194ab3ab2d6bb667b917622cd71e1aa015cddc22a071a", "application/octet-stream"),
    "mintac-terrain-v1.json": (88, "fad625f5cb0c1e475082eea3761ab1b9e5c61214a84d0afe1284b0dd8e34047d", "application/json"),
}
_HEADERS = {
    "Cache-Control": "private, no-store, max-age=0",
    "Vary": "Cookie, Authorization",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
}

def _archive() -> Path:
    uploads = get_uploads_dir()
    folder = uploads / "_private" / "mintac-atlas"
    if (uploads / "_private").is_symlink() or folder.is_symlink():
        raise HTTPException(503, "Atlas storage unavailable", headers=_HEADERS)
    return folder / "bundle-v5.zip"

def _read_asset(z: ZipFile, name: str) -> bytes:
    expected, digest, _media_type = _ASSETS[name]
    entry = z.getinfo(name)
    if entry.file_size != expected or entry.is_dir() or (entry.flag_bits & 1):
        raise ValueError("Invalid asset")
    with z.open(entry) as stream:
        data = stream.read(expected + 1)
    if len(data) != expected or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unrecognized asset")
    return data

def _validate_bundle(raw: bytes) -> None:
    with ZipFile(io.BytesIO(raw), "r") as z:
        names = z.namelist()
        if len(names) != len(_ASSETS) or set(names) != set(_ASSETS):
            raise ValueError("Unexpected entries")
        for name in _ASSETS:
            _read_asset(z, name)

@router.post("/session")
def mintac_session(response: Response, user: User = Depends(get_current_user),
                   credentials: HTTPAuthorizationCredentials = Depends(security)):
    path = _archive()
    ready = path.is_file() and not path.is_symlink()
    response.headers.update(_HEADERS)
    if ready:
        now = int(time.time())
        bearer_claims = decode_access_token(credentials.credentials) or {}
        ttl = min(COOKIE_TTL, int(bearer_claims.get("exp", now)) - now)
        if ttl <= 0:
            raise HTTPException(401, "TwinverseAI sign-in required", headers=_HEADERS)
        value = jwt.encode({"sub": str(user.id), "aud": COOKIE_AUDIENCE, "iat": now, "exp": now + ttl},
                           COOKIE_KEY, algorithm="HS256")
        response.set_cookie(COOKIE_NAME, value, max_age=ttl, httponly=True, secure=True,
                            samesite="strict", path=COOKIE_PATH)
    return {"ready": ready, "can_upload": user.role == "superadmin"}

@router.post("/bundle")
async def mintac_upload(request: Request, response: Response, user: User = Depends(get_current_user)):
    if user.role != "superadmin":
        raise HTTPException(403, "Owner administration required", headers=_HEADERS)
    if request.headers.get("content-type") != "application/zip":
        raise HTTPException(415, "ZIP required", headers=_HEADERS)
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > _MAX_ZIP:
            raise HTTPException(413, "Invalid archive size", headers=_HEADERS)
        raw.extend(chunk)
    if not raw:
        raise HTTPException(400, "ZIP required", headers=_HEADERS)
    try:
        _validate_bundle(raw)
    except (BadZipFile, KeyError, RuntimeError, ValueError, OSError, EOFError, NotImplementedError):
        raise HTTPException(400, "This archive does not match the approved Mintac release", headers=_HEADERS)
    path = _archive()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".mintac-", delete=False) as f:
            temp = Path(f.name)
            f.write(raw)
        os.replace(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)
    response.headers.update(_HEADERS)
    return {"ready": True}

def _check_view(request: Request, session: Session) -> None:
    try:
        value = request.cookies.get(COOKIE_NAME, "")
        if not value or len(value) > 512:
            raise ValueError("Missing credential")
        claims = jwt.decode(value, COOKIE_KEY, algorithms=["HS256"], audience=COOKIE_AUDIENCE,
                            options={"require_exp": True, "require_sub": True, "require_aud": True})
        uid = int(claims["sub"])
    except (JWTError, ValueError, KeyError):
        raise HTTPException(401, "TwinverseAI sign-in required", headers=_HEADERS)
    user = session.get(User, uid)
    if not user or not user.is_active:
        raise HTTPException(401, "TwinverseAI sign-in required", headers=_HEADERS)

@router.api_route("/view/{name}", methods=["GET", "HEAD"])
def mintac_asset(name: str, request: Request, session: Session = Depends(get_session)):
    _check_view(request, session)
    if name not in _ASSETS:
        raise HTTPException(404, "Not found", headers=_HEADERS)
    path = _archive()
    if not path.is_file() or path.is_symlink():
        raise HTTPException(404, "Atlas unavailable", headers=_HEADERS)
    try:
        with ZipFile(path, "r") as z:
            data = _read_asset(z, name)
    except (BadZipFile, KeyError, RuntimeError, ValueError, OSError, EOFError, NotImplementedError):
        raise HTTPException(404, "Atlas unavailable", headers=_HEADERS)
    # Only the authenticated HTML document needs a Referer for browser basemap requests.
    # Send the TwinverseAI origin cross-site, never the member route or its credentials.
    asset_headers = {**_HEADERS, "Content-Length": str(len(data))}
    if name == "index.html":
        asset_headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return Response(content=data if request.method == "GET" else b"", media_type=_ASSETS[name][2],
                    headers=asset_headers)
