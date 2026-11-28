"""Preset media and large source archive downloads for administrators only.

Files live on the server under UPLOAD_DIR/_private/presets/<preset_id>/ and never in the
repository. The public preset pages are open to everyone, so every file here requires an
administrator token; the public /uploads route refuses the _private folder.
"""
import hashlib
import hmac
import secrets
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse

from deps import require_admin
from models import User
from range_streaming import build_range_file_response
from services import auth_service
from upload_paths import (
    get_uploads_dir,
    is_valid_preset_id,
    resolve_private_media,
    resolve_private_source,
)

router = APIRouter()

SOURCE_LINK_TTL_SECONDS = 300  # 5분
_SOURCE_TOKEN_PURPOSE = "preset-source-download"
_PRIVATE_NO_STORE = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
}

# Explicit map instead of mimetypes: the OS registry must not decide what a browser sniffs.
_MEDIA_TYPES = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".json": "application/json",
}


def _download_filename(preset_id: str) -> str:
    """Safe attachment filename derived from an already-validated preset_id."""
    return f"{preset_id}-ue58-source.zip"


def _sign_source_token(preset_id: str, expires_at: int, nonce: str) -> str:
    payload = f"{_SOURCE_TOKEN_PURPOSE}:{preset_id}:{expires_at}:{nonce}".encode("utf-8")
    sig = hmac.new(auth_service.SECRET_KEY.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return f"{expires_at}.{nonce}.{sig}"


def _verify_source_token(preset_id: str, token: str, *, now: int | None = None) -> bool:
    if not is_valid_preset_id(preset_id) or not isinstance(token, str):
        return False
    if not token or len(token) > 256:
        return False
    parts = token.split(".")
    if len(parts) != 3:
        return False
    exp_str, nonce, sig = parts
    if not exp_str.isdigit() or not nonce or len(nonce) > 64 or not sig:
        return False
    expires_at = int(exp_str)
    current = int(time.time()) if now is None else int(now)
    if expires_at < current:
        return False
    expected = _sign_source_token(preset_id, expires_at, nonce)
    return hmac.compare_digest(token, expected)


@router.get("/media/{preset_id}/{filename}")
def get_preset_media(preset_id: str, filename: str, _admin: User = Depends(require_admin)):
    path = resolve_private_media(get_uploads_dir(), preset_id, filename)
    if path is None:
        # Same answer for a bad name, a missing folder and a missing file.
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(
        path,
        media_type=_MEDIA_TYPES[Path(filename).suffix.lower()],
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            # The name passed the strict pattern in resolve_private_media, so it is safe to quote.
            "Content-Disposition": f'inline; filename="{filename}"',
        },
    )


@router.get("/source/{preset_id}/info")
def get_preset_source_info(preset_id: str, _admin: User = Depends(require_admin)):
    """Report whether the administrator source zip exists and its byte size."""
    if not is_valid_preset_id(preset_id):
        raise HTTPException(status_code=404, detail="Not found")
    path = resolve_private_source(get_uploads_dir(), preset_id)
    filename = _download_filename(preset_id)
    body = {
        "exists": path is not None,
        "size_bytes": path.stat().st_size if path is not None else None,
        "filename": filename,
    }
    return JSONResponse(body, headers=_PRIVATE_NO_STORE)


@router.post("/source/{preset_id}/link")
def create_preset_source_link(preset_id: str, _admin: User = Depends(require_admin)):
    """Issue a 5-minute HMAC-signed download URL for a preset's source.zip."""
    path = resolve_private_source(get_uploads_dir(), preset_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Not found")
    expires_at = int(time.time()) + SOURCE_LINK_TTL_SECONDS
    nonce = secrets.token_urlsafe(12)
    token = _sign_source_token(preset_id, expires_at, nonce)
    filename = _download_filename(preset_id)
    return JSONResponse(
        {
            "url": f"/api/presets/source/{preset_id}/download?token={token}",
            "expires_in": SOURCE_LINK_TTL_SECONDS,
            "size_bytes": path.stat().st_size,
            "filename": filename,
        },
        headers=_PRIVATE_NO_STORE,
    )


@router.api_route("/source/{preset_id}/download", methods=["GET", "HEAD"])
def download_preset_source(
    preset_id: str,
    request: Request,
    token: str = Query(default=""),
):
    """Stream source.zip with Range (206/416) support after validating the signed token."""
    if not _verify_source_token(preset_id, token):
        raise HTTPException(status_code=403, detail="Forbidden")
    path = resolve_private_source(get_uploads_dir(), preset_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Not found")
    filename = _download_filename(preset_id)
    return build_range_file_response(
        request,
        path,
        media_type="application/zip",
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )
