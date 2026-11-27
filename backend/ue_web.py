"""Static hosting for Unreal Engine 5.9 web (Wasm/WebGPU) builds.

    GET|HEAD /ue-web/{build}/{path}   ->  <UE_WEB_DIR>/<build>/<path>

Self-contained on purpose: the installed Starlette (0.35 in production) has a FileResponse without
Range support and would also buffer nothing useful for 400 MB .ucas files, so single byte-range
handling and chunked streaming are implemented here.

Header contract (UE 5.9 Wasm deploy docs):
  * every response: Cross-Origin-Resource-Policy: cross-origin, Cache-Control: no-cache,
    X-Content-Type-Options: nosniff
  * html and sw.js: Cross-Origin-Opener-Policy: same-origin + Cross-Origin-Embedder-Policy: require-corp
    (cross-origin isolation, required for SharedArrayBuffer/threads)
  * Range requests get raw bytes (206, no Content-Encoding); full requests get the pre-compressed
    `<file>.br` sibling when the client accepts brotli.
"""
import os
import re
from pathlib import Path
from typing import Iterator, Optional

from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse, Response, StreamingResponse

router = APIRouter()

DEFAULT_UE_WEB_DIR = "/app/data/ue-web"
BUILD_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
CHUNK_SIZE = 1024 * 1024

_MIME = {
    ".wasm": "application/wasm",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".json": "application/json",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".txt": "text/plain; charset=utf-8",
    ".ucas": "application/octet-stream",
    ".utoc": "application/octet-stream",
    ".pak": "application/octet-stream",
}
_OCTET = "application/octet-stream"
_DEBUG_SUFFIXES = (".pdb", ".sym", ".dwp")
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def get_ue_web_dir() -> Path:
    return Path(os.getenv("UE_WEB_DIR", "").strip() or DEFAULT_UE_WEB_DIR)


def _is_debug_name(name: str) -> bool:
    low = name.lower()
    if low.endswith(".br"):
        low = low[:-3]
    return "-debug" in low or low.endswith(_DEBUG_SUFFIXES)


def resolve_build_file(root: Path, build: str, rel: str) -> Optional[Path]:
    """Map a request to a regular file inside <root>/<build>, or None when it must not be served."""
    if not BUILD_RE.fullmatch(build):
        return None
    if "\x00" in rel or "\\" in rel or rel.startswith("/"):
        return None
    parts = [p for p in rel.split("/") if p != ""] if rel else []
    if not parts:
        parts = ["index.html"]
    for part in parts:
        if part in (".", "..") or part.startswith(".") or _is_debug_name(part):
            return None
    try:
        build_dir = (root / build).resolve(strict=True)
        candidate = build_dir.joinpath(*parts).resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        return None
    if not build_dir.is_dir() or candidate == build_dir or not candidate.is_relative_to(build_dir):
        return None
    if not candidate.is_file():
        return None
    # A symlink inside the build could point at a hidden or debug file.
    if any(p.startswith(".") or _is_debug_name(p) for p in candidate.relative_to(build_dir).parts):
        return None
    return candidate


def _base_headers(name: str) -> dict:
    headers = {
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
    }
    low = name.lower()
    if low.endswith((".html", ".htm")) or low == "sw.js":
        headers["Cross-Origin-Opener-Policy"] = "same-origin"
        headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    return headers


def _parse_range(header: str, size: int):
    """Return (start, end) inclusive, "invalid" for 416, or None to ignore the header (multi-range)."""
    value = header.strip()
    if "," in value:
        return None  # multiple ranges: answer with the whole file, which RFC 9110 allows
    m = _RANGE_RE.match(value)
    if not m:
        return "invalid"
    first, last = m.group(1), m.group(2)
    if not first and not last:
        return "invalid"
    if not first:  # suffix range: last N bytes
        n = int(last)
        if n == 0 or size == 0:
            return "invalid"
        return max(size - n, 0), size - 1
    start = int(first)
    end = int(last) if last else size - 1
    if start >= size or end < start:
        return "invalid"
    return start, min(end, size - 1)


def _iter_file(path: Path, start: int, length: int) -> Iterator[bytes]:
    remaining = length
    with open(path, "rb") as fh:
        fh.seek(start)
        while remaining > 0:
            chunk = fh.read(min(CHUNK_SIZE, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def _file_response(request: Request, path: Path) -> Response:
    headers = _base_headers(path.name)
    content_type = _MIME.get(path.suffix.lower(), _OCTET)
    headers["Accept-Ranges"] = "bytes"
    head = request.method == "HEAD"
    br_path = path.with_name(path.name + ".br")
    has_br = path.suffix.lower() != ".br" and br_path.is_file()
    if has_br:
        headers["Vary"] = "Accept-Encoding"

    size = path.stat().st_size
    range_header = request.headers.get("range")

    if range_header is not None:
        parsed = _parse_range(range_header, size)
        if parsed == "invalid":
            headers["Content-Range"] = f"bytes */{size}"
            return Response(status_code=416, headers=headers)
        if parsed is not None:
            start, end = parsed
            length = end - start + 1
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            headers["Content-Length"] = str(length)
            if head:
                return Response(status_code=206, headers=headers, media_type=content_type)
            return StreamingResponse(
                _iter_file(path, start, length), status_code=206, headers=headers, media_type=content_type
            )
        # multi-range -> fall through to a full raw response

    serve = path
    if has_br and range_header is None and "br" in _accepted_encodings(request):
        serve = br_path
        headers["Content-Encoding"] = "br"
        size = br_path.stat().st_size
    headers["Content-Length"] = str(size)
    if head:
        return Response(status_code=200, headers=headers, media_type=content_type)
    return StreamingResponse(_iter_file(serve, 0, size), headers=headers, media_type=content_type)


def _accepted_encodings(request: Request) -> set:
    out = set()
    for item in request.headers.get("accept-encoding", "").split(","):
        token, _, params = item.strip().partition(";")
        token = token.strip().lower()
        if not token:
            continue
        if params.replace(" ", "").lower() in ("q=0", "q=0.0", "q=0.00", "q=0.000"):
            continue
        out.add(token)
    return out


def _not_found() -> Response:
    return Response(
        content='{"detail":"Not found"}',
        status_code=404,
        media_type="application/json",
        headers={"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"},
    )


@router.api_route("/ue-web/{build}", methods=["GET", "HEAD"], include_in_schema=False)
def ue_web_redirect(build: str, request: Request):
    if not BUILD_RE.fullmatch(build) or not (get_ue_web_dir() / build).is_dir():
        return _not_found()
    target = f"/ue-web/{build}/"
    if request.url.query:
        target += "?" + request.url.query
    return RedirectResponse(target, status_code=308, headers={"Cache-Control": "no-cache"})


@router.api_route("/ue-web/{build}/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
def ue_web_file(build: str, path: str, request: Request):
    resolved = resolve_build_file(get_ue_web_dir(), build, path)
    if resolved is None:
        return _not_found()
    return _file_response(request, resolved)
