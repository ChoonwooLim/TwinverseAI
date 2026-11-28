"""Byte-range (206/416) and chunked file streaming helpers.

Shared by UE web build hosting (`ue_web.py`) and large administrator source archive
downloads (`routers/presets.py`). Needed because Starlette 0.35's `FileResponse` does
not implement HTTP Range requests.
"""
import re
from pathlib import Path
from typing import Iterator

from fastapi import Request
from fastapi.responses import Response, StreamingResponse

CHUNK_SIZE = 1024 * 1024  # 1 MiB
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def parse_range(header: str, size: int):
    """Return (start, end) inclusive, "invalid" for 416, or None to ignore (multi-range)."""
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


def iter_file(path: Path, start: int, length: int, chunk_size: int = CHUNK_SIZE) -> Iterator[bytes]:
    remaining = length
    with open(path, "rb") as fh:
        fh.seek(start)
        while remaining > 0:
            chunk = fh.read(min(chunk_size, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def build_range_file_response(
    request: Request,
    path: Path,
    *,
    media_type: str,
    headers: dict[str, str],
) -> Response:
    """Serve `path` with GET/HEAD and single byte-range (206/416) support."""
    resp_headers = dict(headers)
    resp_headers["Accept-Ranges"] = "bytes"
    head = request.method == "HEAD"
    size = path.stat().st_size
    range_header = request.headers.get("range")

    if range_header is not None:
        parsed = parse_range(range_header, size)
        if parsed == "invalid":
            resp_headers["Content-Range"] = f"bytes */{size}"
            return Response(status_code=416, headers=resp_headers)
        if parsed is not None:
            start, end = parsed
            length = end - start + 1
            resp_headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            resp_headers["Content-Length"] = str(length)
            if head:
                return Response(status_code=206, headers=resp_headers, media_type=media_type)
            return StreamingResponse(
                iter_file(path, start, length),
                status_code=206,
                headers=resp_headers,
                media_type=media_type,
            )
        # multi-range -> fall through to full file response

    resp_headers["Content-Length"] = str(size)
    if head:
        return Response(status_code=200, headers=resp_headers, media_type=media_type)
    return StreamingResponse(
        iter_file(path, 0, size),
        headers=resp_headers,
        media_type=media_type,
    )
