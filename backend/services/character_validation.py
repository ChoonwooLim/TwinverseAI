"""Validation, format detection, filename safety, and streaming write helpers for 3D characters.

Pure Python logic (no DB dependency) so rules can be unit-tested directly alongside router tests.
"""
import json
import re
import secrets
import struct
from pathlib import Path
from typing import Iterable

from fastapi import HTTPException, UploadFile

from upload_paths import is_valid_character_filename, is_valid_preset_id

# Storage size limits (overridable in pytest via monkeypatch)
MAX_FILE_BYTES = 500 * 1024 * 1024        # 500 MB per file
MAX_TOTAL_BYTES = 1024 * 1024 * 1024      # 1 GB total per character
MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024    # 10 MB thumbnail
STREAM_CHUNK_SIZE = 1024 * 1024           # 1 MiB streaming write chunks
HEADER_PEEK_BYTES = 8192

SUPPORTED_MODEL_FORMATS: dict[str, str] = {
    ".glb": "glb",
    ".gltf": "gltf",
    ".vrm": "vrm",
    ".fbx": "fbx",
    ".obj": "obj",
    ".dae": "dae",
    ".ply": "ply",
    ".stl": "stl",
}

ALLOWED_UP_AXES = ("auto", "y", "z")

EXTRA_TEXTURE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".ktx2", ".tga", ".bmp", ".gif"})
EXTRA_MATERIAL_EXTS = frozenset({".mtl"})
EXTRA_BUFFER_EXTS = frozenset({".bin"})
EXTRA_ANIMATION_EXTS = frozenset({".bvh", ".glb", ".fbx"})
ALLOWED_EXTRA_EXTS = EXTRA_TEXTURE_EXTS | EXTRA_MATERIAL_EXTS | EXTRA_BUFFER_EXTS | EXTRA_ANIMATION_EXTS
THUMBNAIL_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp"})

# Built-in MetaHuman preset slugs that uploaded characters must never shadow.
RESERVED_CHARACTER_SLUGS = frozenset({
    "crypworld-guide-jia",
    "crypworld-guide-luna",
    "crypworld-guide-arin",
    "crypworld-guide-doyeon",
    "crypworld-guide-sera",
})

UNSUPPORTED_FORMAT_GUIDANCE: dict[str, str] = {
    ".blend": "Blender 원본 파일(.blend)은 웹 뷰어에서 바로 열 수 없습니다. Blender에서 GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
    ".max": "3ds Max 프로젝트 파일(.max)은 웹 뷰어에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
    ".ma": "Maya 프로젝트 파일(.ma)은 웹 뷰어에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
    ".mb": "Maya 프로젝트 파일(.mb)은 웹 뷰어에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
    ".c4d": "Cinema 4D 파일(.c4d)은 웹 뷰어에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
    ".zpr": "ZBrush 프로젝트 파일(.zpr)은 웹 뷰어에서 바로 열 수 없습니다. GLB(.glb) 또는 OBJ/FBX로 내보낸 뒤 등록해 주세요.",
    ".ztl": "ZBrush 툴 파일(.ztl)은 웹 뷰어에서 바로 열 수 없습니다. GLB(.glb) 또는 OBJ/FBX로 내보낸 뒤 등록해 주세요.",
    ".uasset": "언리얼 엔진 전용 자산(.uasset)은 웹 뷰어에서 열 수 없습니다. 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 등록해야 합니다.",
    ".umap": "언리얼 엔진 맵 파일(.umap)은 웹 뷰어에서 열 수 없습니다. 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 등록해야 합니다.",
    ".uproject": "언리얼 엔진 프로젝트 파일(.uproject)은 웹 뷰어에서 열 수 없습니다. 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 등록해야 합니다.",
    ".usd": "USD 형식(.usd)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb) 또는 FBX(.fbx)로 변환해 등록해 주세요.",
    ".usda": "USD 형식(.usda)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb) 또는 FBX(.fbx)로 변환해 등록해 주세요.",
    ".usdc": "USD 형식(.usdc)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb) 또는 FBX(.fbx)로 변환해 등록해 주세요.",
    ".usdz": "USDZ 형식(.usdz)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb)로 변환해 등록해 주세요.",
    ".zip": "압축 파일(.zip)은 바로 등록할 수 없습니다. 압축을 푼 뒤 모델 파일과 텍스처/MTL 파일을 함께 선택해 올려 주세요.",
    ".rar": "압축 파일(.rar)은 바로 등록할 수 없습니다. 압축을 푼 뒤 모델 파일을 올려 주세요.",
    ".7z": "압축 파일(.7z)은 바로 등록할 수 없습니다. 압축을 푼 뒤 모델 파일을 올려 주세요.",
}

_BINARY_BLACKLIST_PREFIXES = (
    b"MZ",              # Windows PE/EXE/DLL
    b"\x7fELF",         # Linux ELF
    b"\xca\xfe\xba\xbe",  # Mach-O / Java class
    b"\xcf\xfa\xed\xfe",  # Mach-O 64
    b"PK\x03\x04",      # ZIP / Office / JAR
    b"%PDF-",           # PDF
    b"\x89PNG\r\n\x1a\n",  # PNG
    b"\xff\xd8\xff",    # JPEG
    b"GIF8",            # GIF
)

_HTML_SCRIPT_RE = re.compile(rb"^\s*(?:<!doctype\s+html|<html\b|<script\b|<svg\b)", re.IGNORECASE)
_OBJ_LINE_RE = re.compile(
    rb"(?:^|[\r\n])\s*(?:#|v\s+|vt\s+|vn\s+|vp\s+|f\s+|l\s+|p\s+|o\s+|g\s+|s\s+|mtllib\s+|usemtl\s+)",
    re.IGNORECASE,
)


def unsupported_model_message(ext: str) -> str:
    lower = (ext or "").lower()
    if lower in UNSUPPORTED_FORMAT_GUIDANCE:
        return UNSUPPORTED_FORMAT_GUIDANCE[lower]
    supported = ", ".join(fmt.upper() for fmt in SUPPORTED_MODEL_FORMATS.values())
    if lower:
        return f"'{lower}' 형식은 지원하지 않습니다. 지원하는 3D 모델 형식({supported})으로 변환해 등록해 주세요."
    return f"파일 확장자를 확인할 수 없습니다. 지원하는 3D 모델 형식({supported}) 파일을 올려 주세요."


def sanitize_upload_filename(raw_name: str | None) -> str:
    """Validate and sanitize an uploaded filename.

    Explicit path traversal sequences ('..', '/', '\\', NUL, leading dot) are rejected with HTTP 400
    rather than silently rewritten so attacks fail loudly. Benign spaces or non-ASCII characters in
    regular filenames are normalized into safe ASCII characters while preserving extension.
    """
    if not isinstance(raw_name, str) or not raw_name.strip():
        raise HTTPException(status_code=400, detail="파일 이름이 비어 있습니다.")

    name = raw_name.strip()
    if "\x00" in name or "/" in name or "\\" in name or ".." in name:
        raise HTTPException(status_code=400, detail="허용되지 않는 경로 문자가 파일 이름에 포함되어 있습니다.")
    if name.startswith("."):
        raise HTTPException(status_code=400, detail="숨김 파일 이름(점 시작)은 등록할 수 없습니다.")

    p = Path(name)
    ext = p.suffix.lower()
    stem = p.stem

    # Keep ASCII characters intact so MTL/glTF/FBX relative texture references keep working.
    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._-")
    if not safe_stem:
        safe_stem = f"file_{secrets.token_hex(4)}"

    safe_ext = re.sub(r"[^a-z0-9.]", "", ext)
    if len(safe_stem) + len(safe_ext) > 155:
        safe_stem = safe_stem[: 155 - len(safe_ext)]

    candidate = f"{safe_stem}{safe_ext}"
    if not is_valid_character_filename(candidate):
        raise HTTPException(status_code=400, detail="파일 이름 형식이 올바르지 않습니다.")
    return candidate


def classify_extra_role(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext in EXTRA_TEXTURE_EXTS:
        return "texture"
    if ext in EXTRA_MATERIAL_EXTS:
        return "material"
    if ext in EXTRA_BUFFER_EXTS:
        return "buffer"
    if ext in EXTRA_ANIMATION_EXTS:
        return "animation"
    return "other"


def _strip_bom_ws(data: bytes) -> bytes:
    if data.startswith(b"\xef\xbb\xbf"):
        data = data[3:]
    return data.lstrip()


def _looks_like_text(header: bytes) -> bool:
    if not header or b"\x00" in header:
        return False
    for prefix in _BINARY_BLACKLIST_PREFIXES:
        if header.startswith(prefix):
            return False
    if _HTML_SCRIPT_RE.match(header):
        return False
    return True


def validate_model_magic(fmt: str, header: bytes, total_size: int) -> tuple[bool, str]:
    """Verify file header bytes match the declared 3D model format."""
    if total_size <= 0 or not header:
        return False, "비어 있는 파일은 등록할 수 없습니다."

    if fmt in ("glb", "vrm"):
        if len(header) >= 4 and header[:4] == b"glTF":
            return True, ""
        return False, f"{fmt.upper()} 파일 헤더(glTF 바이너리 서명)가 올바르지 않습니다. 파일이 손상되었거나 다른 형식입니다."

    if fmt == "gltf":
        stripped = _strip_bom_ws(header)
        if _looks_like_text(stripped) and stripped.startswith(b"{"):
            return True, ""
        return False, "glTF 파일은 유효한 JSON 텍스트 형식이어야 합니다."

    if fmt == "fbx":
        if header.startswith(b"Kaydara FBX Binary"):
            return True, ""
        stripped = _strip_bom_ws(header)
        if _looks_like_text(stripped) and (b"FBX" in stripped or b"fbx" in stripped.lower()):
            return True, ""
        return False, "FBX 파일 헤더가 올바르지 않습니다. 바이너리 또는 ASCII FBX 파일인지 확인해 주세요."

    if fmt == "obj":
        stripped = _strip_bom_ws(header)
        if _looks_like_text(stripped) and _OBJ_LINE_RE.search(stripped):
            return True, ""
        return False, "OBJ 파일 형식이 올바르지 않습니다. 정점(v) 또는 지오메트리 정보가 포함된 텍스트 OBJ 파일인지 확인해 주세요."

    if fmt == "dae":
        stripped = _strip_bom_ws(header)
        lower = stripped.lower()
        if _looks_like_text(stripped) and (lower.startswith(b"<?xml") or lower.startswith(b"<collada")) and b"collada" in lower:
            return True, ""
        return False, "DAE(Collada) XML 헤더가 올바르지 않습니다."

    if fmt == "ply":
        if header.startswith((b"ply\n", b"ply\r\n", b"ply ")):
            return True, ""
        return False, "PLY 파일 헤더('ply')가 올바르지 않습니다."

    if fmt == "stl":
        # Binary STL check first: 80-byte header + uint32 triangle count + 50 bytes per triangle.
        if total_size >= 84 and len(header) >= 84:
            tri_count = struct.unpack_from("<I", header, 80)[0]
            if 84 + 50 * tri_count == total_size:
                return True, ""
        stripped = _strip_bom_ws(header)
        lower = stripped.lower()
        if _looks_like_text(stripped) and lower.startswith(b"solid") and (b"facet" in lower or b"endsolid" in lower):
            return True, ""
        return False, "STL 파일 헤더(바이너리 삼각형 크기 또는 ASCII 'solid')가 올바르지 않습니다."

    return False, unsupported_model_message(f".{fmt}")


def validate_extra_magic(ext: str, header: bytes, total_size: int) -> tuple[bool, str]:
    """Verify companion file header bytes (textures, MTL, buffers, extra animations)."""
    lower = ext.lower()
    if total_size <= 0 or not header:
        return False, "비어 있는 추가 파일은 등록할 수 없습니다."

    if lower == ".png":
        return (header.startswith(b"\x89PNG\r\n\x1a\n"), "PNG 이미지 형식이 올바르지 않습니다.")
    if lower in (".jpg", ".jpeg"):
        return (header.startswith(b"\xff\xd8\xff"), "JPEG 이미지 형식이 올바르지 않습니다.")
    if lower == ".webp":
        return (len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP", "WebP 이미지 형식이 올바르지 않습니다.")
    if lower == ".gif":
        return (header.startswith((b"GIF87a", b"GIF89a")), "GIF 이미지 형식이 올바르지 않습니다.")
    if lower == ".bmp":
        return (header.startswith(b"BM"), "BMP 이미지 형식이 올바르지 않습니다.")
    if lower == ".ktx2":
        return (header.startswith(b"\xabKTX 20\xbb\r\n\x1a\n"), "KTX2 텍스처 헤더가 올바르지 않습니다.")
    if lower == ".tga":
        ok = len(header) >= 18 and header[2] in (1, 2, 3, 9, 10, 11)
        return (ok, "TGA 이미지 헤더가 올바르지 않습니다.")
    if lower == ".mtl":
        stripped = _strip_bom_ws(header)
        return (_looks_like_text(stripped), "MTL 재질 파일 형식이 올바르지 않습니다.")
    if lower == ".bin":
        return (True, "")
    if lower == ".bvh":
        stripped = _strip_bom_ws(header)
        ok = _looks_like_text(stripped) and b"hierarchy" in stripped.lower()
        return (ok, "BVH 모션 파일 헤더('HIERARCHY')가 올바르지 않습니다.")
    if lower == ".glb":
        return validate_model_magic("glb", header, total_size)
    if lower == ".fbx":
        return validate_model_magic("fbx", header, total_size)
    return False, f"추가 파일 형식 '{lower}'은 지원하지 않습니다."


def validate_thumbnail_magic(ext: str, header: bytes, total_size: int) -> tuple[bool, str]:
    lower = ext.lower()
    if lower not in THUMBNAIL_EXTS:
        return False, "썸네일은 PNG, JPEG, WebP 이미지 파일만 등록할 수 있습니다."
    return validate_extra_magic(lower, header, total_size)


def generate_unique_slug(
    name: str,
    model_filename: str,
    explicit_slug: str | None,
    existing_ids: Iterable[str],
) -> str:
    """Validate an explicit slug or derive a unique lowercase-hyphen slug."""
    taken = set(existing_ids) | set(RESERVED_CHARACTER_SLUGS)

    if explicit_slug is not None and explicit_slug.strip() != "":
        cleaned = explicit_slug.strip().lower()
        if not is_valid_preset_id(cleaned):
            raise HTTPException(
                status_code=400,
                detail="캐릭터 ID는 영문 소문자, 숫자, 하이픈(-)만 사용할 수 있습니다 (최대 80자).",
            )
        if cleaned in taken:
            raise HTTPException(status_code=409, detail="이미 같은 ID의 캐릭터가 등록되어 있습니다.")
        return cleaned

    def _slugify(text: str) -> str:
        raw = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
        raw = re.sub(r"-{2,}", "-", raw)
        return raw[:64].strip("-")

    base = _slugify(name) or _slugify(Path(model_filename).stem) or f"character-{secrets.token_hex(4)}"
    if not is_valid_preset_id(base):
        base = f"character-{secrets.token_hex(4)}"

    if base not in taken:
        return base

    for idx in range(2, 1000):
        candidate = f"{base[:72]}-{idx}"
        if candidate not in taken and is_valid_preset_id(candidate):
            return candidate
    return f"character-{secrets.token_hex(6)}"


def parse_tags_input(raw_tags: str | list[str] | None) -> list[str]:
    """Parse tags sent as JSON array string, comma-separated string, or list."""
    items: list[str] = []
    if isinstance(raw_tags, list):
        items = [str(t) for t in raw_tags]
    elif isinstance(raw_tags, str):
        text = raw_tags.strip()
        if text:
            if text.startswith("["):
                try:
                    parsed = json.loads(text)
                    if isinstance(parsed, list):
                        items = [str(t) for t in parsed]
                except json.JSONDecodeError:
                    items = text.split(",")
            else:
                items = text.split(",")
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in items:
        tag = item.strip()
        if not tag:
            continue
        tag = tag[:32]
        key = tag.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(tag)
        if len(cleaned) >= 16:
            break
    return cleaned


async def stream_upload_to_path(
    upload: UploadFile,
    dest_path: Path,
    *,
    max_file_bytes: int,
    running_total_bytes: int,
    max_total_bytes: int,
) -> tuple[int, bytes]:
    """Stream an UploadFile directly to disk in 1 MiB chunks without loading it all into memory.

    Returns `(bytes_written, header_peek_bytes)`.
    """
    written = 0
    header_buf = bytearray()
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    with open(dest_path, "wb") as out:
        while True:
            chunk = await upload.read(STREAM_CHUNK_SIZE)
            if not chunk:
                break
            written += len(chunk)
            if written > max_file_bytes:
                limit_mb = max(1, max_file_bytes // (1024 * 1024))
                raise HTTPException(
                    status_code=413,
                    detail=f"파일 크기가 단일 파일 제한({limit_mb}MB)을 초과했습니다.",
                )
            if running_total_bytes + written > max_total_bytes:
                limit_mb = max(1, max_total_bytes // (1024 * 1024))
                raise HTTPException(
                    status_code=413,
                    detail=f"캐릭터 전체 파일 크기가 제한({limit_mb}MB)을 초과했습니다.",
                )
            if len(header_buf) < HEADER_PEEK_BYTES:
                need = HEADER_PEEK_BYTES - len(header_buf)
                header_buf.extend(chunk[:need])
            out.write(chunk)
    return written, bytes(header_buf)
