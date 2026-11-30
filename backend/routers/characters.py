"""Administrator-managed 3D character asset API (/api/characters).

Public characters live under UPLOAD_DIR/characters/<id>/ and are served via /uploads/characters/<id>/<file>.
Private characters live under UPLOAD_DIR/_private/characters/<id>/ and are served ONLY via
HMAC-signed URLs or administrator tokens, matching routers/presets.py.
"""
import hashlib
import hmac
import secrets
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlmodel import Session, select

from database import get_session
from deps import get_optional_user, require_admin
from models import CharacterAsset, User
from models.character_asset import utc_now
from range_streaming import build_range_file_response
from services import auth_service
from services import character_validation as cv
from upload_paths import (
    PRIVATE_SEGMENT,
    get_character_dir,
    get_uploads_dir,
    is_valid_character_filename,
    is_valid_preset_id,
    resolve_character_file,
)

router = APIRouter()

DOWNLOAD_LINK_TTL_SECONDS = 300   # 5분 (presets.py 와 동일)
VIEW_LINK_TTL_SECONDS = 1800      # 30분 (비공개 캐릭터 3D 뷰어 텍스처 로딩용)

_TOKEN_PURPOSE_DOWNLOAD = "character-source-download"
_TOKEN_PURPOSE_VIEW = "character-file-view"

_PRIVATE_NO_STORE = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
}

_PUBLIC_REVALIDATE = {
    "Cache-Control": "public, max-age=0, must-revalidate",
    "X-Content-Type-Options": "nosniff",
}

_CONTENT_TYPES = {
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".vrm": "model/gltf-binary",
    ".fbx": "application/octet-stream",
    ".obj": "text/plain; charset=utf-8",
    ".mtl": "text/plain; charset=utf-8",
    ".dae": "model/vnd.collada+xml",
    ".ply": "application/octet-stream",
    ".stl": "model/stl",
    ".bvh": "text/plain; charset=utf-8",
    ".bin": "application/octet-stream",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ktx2": "image/ktx2",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".tga": "image/x-tga",
}


def _is_admin(user: User | None) -> bool:
    return user is not None and user.role in ("admin", "superadmin")


def _sign_token(purpose: str, character_id: str, expires_at: int, nonce: str, filename: str = "") -> str:
    payload = f"{purpose}:{character_id}:{filename}:{expires_at}:{nonce}".encode("utf-8")
    sig = hmac.new(auth_service.SECRET_KEY.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return f"{expires_at}.{nonce}.{sig}"


def _verify_token(
    purpose: str,
    character_id: str,
    token: str,
    *,
    filename: str = "",
    now: int | None = None,
) -> bool:
    if not is_valid_preset_id(character_id) or not isinstance(token, str):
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
    expected = _sign_token(purpose, character_id, expires_at, nonce, filename=filename)
    return hmac.compare_digest(token, expected)


def _issue_view_token(character_id: str) -> str:
    expires_at = int(time.time()) + VIEW_LINK_TTL_SECONDS
    nonce = secrets.token_urlsafe(12)
    return _sign_token(_TOKEN_PURPOSE_VIEW, character_id, expires_at, nonce)


def _file_url(character: CharacterAsset, filename: str, view_token: str | None) -> str:
    if character.is_public:
        return f"/uploads/characters/{character.id}/{filename}"
    base = f"/api/characters/{character.id}/files/{filename}"
    return f"{base}?token={view_token}" if view_token else base


def _serialize_character(character: CharacterAsset, *, include_admin_fields: bool) -> dict[str, Any]:
    view_token = None if character.is_public else _issue_view_token(character.id)
    extras_out: list[dict[str, Any]] = []
    for entry in (character.extra_files or []):
        fname = entry.get("filename") if isinstance(entry, dict) else None
        if not fname:
            continue
        extras_out.append({
            "filename": fname,
            "role": entry.get("role", "other"),
            "size_bytes": entry.get("size_bytes", 0),
            "url": _file_url(character, fname, view_token),
        })

    data: dict[str, Any] = {
        "id": character.id,
        "name": character.name,
        "summary": character.summary,
        "viewer": character.viewer,
        "format": character.format,
        "model_file": character.model_file,
        "model_url": _file_url(character, character.model_file, view_token),
        "extra_files": extras_out,
        "thumbnail_file": character.thumbnail_file,
        "thumbnail_url": _file_url(character, character.thumbnail_file, view_token) if character.thumbnail_file else None,
        "up_axis": character.up_axis,
        "tags": list(character.tags or []),
        "is_public": character.is_public,
        "size_bytes": character.size_bytes,
        "created_at": character.created_at.isoformat() if character.created_at else None,
        "updated_at": character.updated_at.isoformat() if character.updated_at else None,
    }
    if view_token is not None:
        data["file_token"] = view_token
    if include_admin_fields:
        data["created_by"] = character.created_by
        data["download_available"] = True
    return data


def _safe_rmtree(path: Path | None, uploads_dir: Path) -> None:
    if path is None or not path.exists():
        return
    try:
        root_resolved = uploads_dir.resolve(strict=True)
        target_resolved = path.resolve(strict=True)
    except OSError:
        return
    if target_resolved == root_resolved or not target_resolved.is_relative_to(root_resolved):
        return
    shutil.rmtree(target_resolved, ignore_errors=True)


class CharacterUpdatePayload(BaseModel):
    name: Optional[str] = None
    summary: Optional[str] = None
    is_public: Optional[bool] = None
    up_axis: Optional[str] = None
    tags: Optional[list[str]] = None


@router.get("")
@router.get("/")
def list_characters(
    user: User | None = Depends(get_optional_user),
    session: Session = Depends(get_session),
):
    admin = _is_admin(user)
    stmt = select(CharacterAsset)
    if not admin:
        stmt = stmt.where(CharacterAsset.is_public == True)  # noqa: E712
    stmt = stmt.order_by(CharacterAsset.created_at.desc())
    rows = session.exec(stmt).all()
    items = [_serialize_character(row, include_admin_fields=admin) for row in rows]
    headers = _PRIVATE_NO_STORE if admin else _PUBLIC_REVALIDATE
    return JSONResponse({"items": items}, headers=headers)


@router.get("/{character_id}")
def get_character(
    character_id: str,
    user: User | None = Depends(get_optional_user),
    session: Session = Depends(get_session),
):
    if not is_valid_preset_id(character_id):
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")
    row = session.get(CharacterAsset, character_id)
    admin = _is_admin(user)
    if row is None or (not row.is_public and not admin):
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")
    headers = _PRIVATE_NO_STORE if (admin or not row.is_public) else _PUBLIC_REVALIDATE
    return JSONResponse(_serialize_character(row, include_admin_fields=admin), headers=headers)


@router.post("", status_code=status.HTTP_201_CREATED)
@router.post("/", status_code=status.HTTP_201_CREATED)
async def create_character(
    model: UploadFile = File(...),
    extra_files: Optional[list[UploadFile]] = File(default=None),
    thumbnail: Optional[UploadFile] = File(default=None),
    name: str = Form(...),
    summary: str = Form(default=""),
    slug: Optional[str] = Form(default=None),
    up_axis: str = Form(default="auto"),
    tags: str = Form(default="[]"),
    is_public: bool = Form(default=True),
    admin: User = Depends(require_admin),
    session: Session = Depends(get_session),
):
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="캐릭터 이름을 입력해 주세요.")
    if len(clean_name) > 120:
        raise HTTPException(status_code=400, detail="캐릭터 이름은 120자 이내로 입력해 주세요.")

    clean_summary = (summary or "").strip()[:2000]
    clean_axis = (up_axis or "auto").strip().lower()
    if clean_axis not in cv.ALLOWED_UP_AXES:
        raise HTTPException(status_code=400, detail="축 방향 설정은 auto, y, z 중 하나여야 합니다.")

    # 1. Validate main model filename and extension before streaming anything to disk.
    model_filename = cv.sanitize_upload_filename(model.filename)
    model_ext = Path(model_filename).suffix.lower()
    model_format = cv.SUPPORTED_MODEL_FORMATS.get(model_ext)
    if not model_format:
        raise HTTPException(status_code=400, detail=cv.unsupported_model_message(model_ext))

    # 2. Generate or validate unique slug.
    existing_ids = session.exec(select(CharacterAsset.id)).all()
    character_id = cv.generate_unique_slug(clean_name, model_filename, slug, existing_ids)

    uploads_dir = get_uploads_dir()
    staging_root = uploads_dir / PRIVATE_SEGMENT / "_staging"
    staging_root.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix=f"char_{character_id}_", dir=str(staging_root)))

    target_dir = get_character_dir(uploads_dir, character_id, is_public=is_public)
    if target_dir is None:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail="올바르지 않은 캐릭터 ID입니다.")

    try:
        total_bytes = 0
        used_names: set[str] = set()

        # 3. Stream main model file to staging directory & verify magic bytes.
        model_written, model_header = await cv.stream_upload_to_path(
            model,
            tmp_dir / model_filename,
            max_file_bytes=cv.MAX_FILE_BYTES,
            running_total_bytes=total_bytes,
            max_total_bytes=cv.MAX_TOTAL_BYTES,
        )
        ok, err_msg = cv.validate_model_magic(model_format, model_header, model_written)
        if not ok:
            raise HTTPException(status_code=400, detail=err_msg)
        total_bytes += model_written
        used_names.add(model_filename.lower())

        # 4. Stream optional companion files (textures, MTL, buffers, extra animations).
        stored_extras: list[dict[str, Any]] = []
        for extra in extra_files or []:
            if extra is None or not extra.filename:
                continue
            extra_name = cv.sanitize_upload_filename(extra.filename)
            extra_ext = Path(extra_name).suffix.lower()
            if extra_ext not in cv.ALLOWED_EXTRA_EXTS:
                raise HTTPException(
                    status_code=400,
                    detail=f"추가 파일 '{extra_name}'의 형식({extra_ext or '없음'})은 지원하지 않습니다.",
                )
            if extra_name.lower() in used_names:
                raise HTTPException(
                    status_code=400,
                    detail=f"중복된 파일 이름 '{extra_name}'이 포함되어 있습니다.",
                )
            extra_written, extra_header = await cv.stream_upload_to_path(
                extra,
                tmp_dir / extra_name,
                max_file_bytes=cv.MAX_FILE_BYTES,
                running_total_bytes=total_bytes,
                max_total_bytes=cv.MAX_TOTAL_BYTES,
            )
            ok_extra, err_extra = cv.validate_extra_magic(extra_ext, extra_header, extra_written)
            if not ok_extra:
                raise HTTPException(status_code=400, detail=f"{extra_name}: {err_extra}")
            total_bytes += extra_written
            used_names.add(extra_name.lower())
            stored_extras.append({
                "filename": extra_name,
                "role": cv.classify_extra_role(extra_name),
                "size_bytes": extra_written,
            })

        # 5. Stream optional thumbnail image.
        thumbnail_filename: Optional[str] = None
        if thumbnail is not None and thumbnail.filename:
            raw_thumb_name = cv.sanitize_upload_filename(thumbnail.filename)
            thumb_ext = Path(raw_thumb_name).suffix.lower()
            if thumb_ext not in cv.THUMBNAIL_EXTS:
                raise HTTPException(status_code=400, detail="썸네일은 PNG, JPEG, WebP 이미지 파일만 등록할 수 있습니다.")
            thumbnail_filename = f"thumbnail{'.jpg' if thumb_ext == '.jpeg' else thumb_ext}"
            if thumbnail_filename.lower() in used_names:
                thumbnail_filename = f"char-thumbnail{'.jpg' if thumb_ext == '.jpeg' else thumb_ext}"
            thumb_written, thumb_header = await cv.stream_upload_to_path(
                thumbnail,
                tmp_dir / thumbnail_filename,
                max_file_bytes=cv.MAX_THUMBNAIL_BYTES,
                running_total_bytes=total_bytes,
                max_total_bytes=cv.MAX_TOTAL_BYTES,
            )
            ok_thumb, err_thumb = cv.validate_thumbnail_magic(thumb_ext, thumb_header, thumb_written)
            if not ok_thumb:
                raise HTTPException(status_code=400, detail=err_thumb)
            total_bytes += thumb_written

        # 6. Move staged folder into final public/private location.
        target_dir.parent.mkdir(parents=True, exist_ok=True)
        if target_dir.exists():
            shutil.rmtree(target_dir, ignore_errors=True)
        shutil.move(str(tmp_dir), str(target_dir))

        parsed_tags = cv.parse_tags_input(tags)
        now = utc_now()
        record = CharacterAsset(
            id=character_id,
            name=clean_name,
            summary=clean_summary,
            viewer="web3d",
            format=model_format,
            model_file=model_filename,
            extra_files=stored_extras,
            thumbnail_file=thumbnail_filename,
            up_axis=clean_axis,
            tags=parsed_tags,
            is_public=is_public,
            created_by=admin.id,
            created_at=now,
            updated_at=now,
            size_bytes=total_bytes,
        )
        session.add(record)
        session.commit()
        session.refresh(record)
        return JSONResponse(
            _serialize_character(record, include_admin_fields=True),
            status_code=status.HTTP_201_CREATED,
            headers=_PRIVATE_NO_STORE,
        )
    except HTTPException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        _safe_rmtree(target_dir, uploads_dir)
        raise


@router.patch("/{character_id}")
def update_character(
    character_id: str,
    payload: CharacterUpdatePayload,
    _admin: User = Depends(require_admin),
    session: Session = Depends(get_session),
):
    if not is_valid_preset_id(character_id):
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")
    record = session.get(CharacterAsset, character_id)
    if record is None:
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")

    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="캐릭터 이름은 비워 둘 수 없습니다.")
        record.name = clean_name[:120]

    if payload.summary is not None:
        record.summary = payload.summary.strip()[:2000]

    if payload.up_axis is not None:
        clean_axis = payload.up_axis.strip().lower()
        if clean_axis not in cv.ALLOWED_UP_AXES:
            raise HTTPException(status_code=400, detail="축 방향 설정은 auto, y, z 중 하나여야 합니다.")
        record.up_axis = clean_axis

    if payload.tags is not None:
        record.tags = cv.parse_tags_input(payload.tags)

    if payload.is_public is not None and payload.is_public != record.is_public:
        uploads_dir = get_uploads_dir()
        src_dir = get_character_dir(uploads_dir, character_id, is_public=record.is_public)
        dst_dir = get_character_dir(uploads_dir, character_id, is_public=payload.is_public)
        if src_dir is not None and dst_dir is not None and src_dir.exists():
            dst_dir.parent.mkdir(parents=True, exist_ok=True)
            if dst_dir.exists():
                shutil.rmtree(dst_dir, ignore_errors=True)
            shutil.move(str(src_dir), str(dst_dir))
        record.is_public = payload.is_public

    record.updated_at = utc_now()
    session.add(record)
    session.commit()
    session.refresh(record)
    return JSONResponse(_serialize_character(record, include_admin_fields=True), headers=_PRIVATE_NO_STORE)


@router.delete("/{character_id}")
def delete_character(
    character_id: str,
    _admin: User = Depends(require_admin),
    session: Session = Depends(get_session),
):
    if not is_valid_preset_id(character_id):
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")
    record = session.get(CharacterAsset, character_id)
    if record is None:
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")

    uploads_dir = get_uploads_dir()
    _safe_rmtree(get_character_dir(uploads_dir, character_id, is_public=True), uploads_dir)
    _safe_rmtree(get_character_dir(uploads_dir, character_id, is_public=False), uploads_dir)

    session.delete(record)
    session.commit()
    return JSONResponse({"deleted": True, "id": character_id}, headers=_PRIVATE_NO_STORE)


@router.post("/{character_id}/thumbnail")
async def upload_character_thumbnail(
    character_id: str,
    file: UploadFile = File(...),
    _admin: User = Depends(require_admin),
    session: Session = Depends(get_session),
):
    if not is_valid_preset_id(character_id):
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")
    record = session.get(CharacterAsset, character_id)
    if record is None:
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")

    raw_name = cv.sanitize_upload_filename(file.filename or "thumbnail.jpg")
    ext = Path(raw_name).suffix.lower()
    if ext not in cv.THUMBNAIL_EXTS:
        raise HTTPException(status_code=400, detail="썸네일은 PNG, JPEG, WebP 이미지 파일만 등록할 수 있습니다.")

    uploads_dir = get_uploads_dir()
    char_dir = get_character_dir(uploads_dir, character_id, is_public=record.is_public)
    if char_dir is None:
        raise HTTPException(status_code=404, detail="캐릭터를 찾을 수 없습니다.")
    char_dir.mkdir(parents=True, exist_ok=True)

    canonical_ext = ".jpg" if ext == ".jpeg" else ext
    target_name = f"thumbnail{canonical_ext}"
    tmp_path = char_dir / f".tmp_thumb_{secrets.token_hex(4)}{canonical_ext}"
    try:
        written, header = await cv.stream_upload_to_path(
            file,
            tmp_path,
            max_file_bytes=cv.MAX_THUMBNAIL_BYTES,
            running_total_bytes=0,
            max_total_bytes=cv.MAX_THUMBNAIL_BYTES,
        )
        ok, err_msg = cv.validate_thumbnail_magic(ext, header, written)
        if not ok:
            raise HTTPException(status_code=400, detail=err_msg)

        # Remove previous thumbnail if extension changed.
        if record.thumbnail_file and record.thumbnail_file != target_name:
            old_path = resolve_character_file(uploads_dir, character_id, record.thumbnail_file, is_public=record.is_public)
            if old_path is not None and old_path.exists():
                old_path.unlink(missing_ok=True)

        final_path = char_dir / target_name
        shutil.move(str(tmp_path), str(final_path))

        record.thumbnail_file = target_name
        record.updated_at = utc_now()
        session.add(record)
        session.commit()
        session.refresh(record)
        return JSONResponse(_serialize_character(record, include_admin_fields=True), headers=_PRIVATE_NO_STORE)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


@router.api_route("/{character_id}/files/{filename}", methods=["GET", "HEAD"])
def serve_character_file(
    character_id: str,
    filename: str,
    request: Request,
    token: str = Query(default=""),
    user: User | None = Depends(get_optional_user),
    session: Session = Depends(get_session),
):
    """Serve stored character files (used for private character rendering & textures)."""
    if not is_valid_preset_id(character_id) or not is_valid_character_filename(filename):
        raise HTTPException(status_code=404, detail="Not found")
    record = session.get(CharacterAsset, character_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Not found")

    if not record.is_public:
        token_ok = _verify_token(_TOKEN_PURPOSE_VIEW, character_id, token)
        if not token_ok and not _is_admin(user):
            raise HTTPException(status_code=403, detail="Forbidden")

    path = resolve_character_file(get_uploads_dir(), character_id, filename, is_public=record.is_public)
    if path is None:
        raise HTTPException(status_code=404, detail="Not found")

    ext = path.suffix.lower()
    media_type = _CONTENT_TYPES.get(ext, "application/octet-stream")
    base_headers = dict(_PRIVATE_NO_STORE if not record.is_public else _PUBLIC_REVALIDATE)
    base_headers["Content-Disposition"] = f'inline; filename="{filename}"'
    return build_range_file_response(request, path, media_type=media_type, headers=base_headers)


@router.post("/{character_id}/download-link")
def create_character_download_link(
    character_id: str,
    file: Optional[str] = Query(default=None),
    _admin: User = Depends(require_admin),
    session: Session = Depends(get_session),
):
    """Issue a 5-minute HMAC-signed download URL for a registered character's source file (admin only)."""
    if not is_valid_preset_id(character_id):
        raise HTTPException(status_code=404, detail="Not found")
    record = session.get(CharacterAsset, character_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Not found")

    target_filename = file if file else record.model_file
    if not is_valid_character_filename(target_filename):
        raise HTTPException(status_code=404, detail="Not found")

    path = resolve_character_file(get_uploads_dir(), character_id, target_filename, is_public=record.is_public)
    if path is None:
        raise HTTPException(status_code=404, detail="Not found")

    expires_at = int(time.time()) + DOWNLOAD_LINK_TTL_SECONDS
    nonce = secrets.token_urlsafe(12)
    signed = _sign_token(_TOKEN_PURPOSE_DOWNLOAD, character_id, expires_at, nonce, filename=target_filename)
    return JSONResponse(
        {
            "url": f"/api/characters/{character_id}/download?file={target_filename}&token={signed}",
            "expires_in": DOWNLOAD_LINK_TTL_SECONDS,
            "size_bytes": path.stat().st_size,
            "filename": target_filename,
        },
        headers=_PRIVATE_NO_STORE,
    )


@router.api_route("/{character_id}/download", methods=["GET", "HEAD"])
def download_character_file(
    character_id: str,
    request: Request,
    file: str = Query(default=""),
    token: str = Query(default=""),
    session: Session = Depends(get_session),
):
    """Stream original character model/companion file with Range (206/416) support via signed token."""
    if not is_valid_character_filename(file) or not _verify_token(
        _TOKEN_PURPOSE_DOWNLOAD, character_id, token, filename=file
    ):
        raise HTTPException(status_code=403, detail="Forbidden")

    record = session.get(CharacterAsset, character_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Not found")

    path = resolve_character_file(get_uploads_dir(), character_id, file, is_public=record.is_public)
    if path is None:
        raise HTTPException(status_code=404, detail="Not found")

    ext = path.suffix.lower()
    media_type = _CONTENT_TYPES.get(ext, "application/octet-stream")
    return build_range_file_response(
        request,
        path,
        media_type=media_type,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="{file}"',
        },
    )
