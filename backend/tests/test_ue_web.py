"""UE 5.9 web build hosting: /ue-web/{build}/{path}.

HTTP checks use httpx.ASGITransport (see test_preset_media.py for why not TestClient).
"""
import asyncio

import httpx
import pytest
from fastapi import FastAPI

import ue_web

BUILD = "shipyard-1"
INDEX = b"<html>ue</html>"
JS = b"console.log(1)"
WASM = b"\x00asm" + bytes(range(256)) * 4
WASM_BR = b"BROTLI-FAKE-BYTES"
UCAS = bytes(range(256)) * 40  # 10240 bytes


@pytest.fixture()
def app(tmp_path, monkeypatch):
    root = tmp_path / "ue-web"
    b = root / BUILD
    (b / "sub").mkdir(parents=True)
    (b / "index.html").write_bytes(INDEX)
    (b / "sw.js").write_bytes(JS)
    (b / "Game.js").write_bytes(JS)
    (b / "Game.wasm").write_bytes(WASM)
    (b / "Game.wasm.br").write_bytes(WASM_BR)
    (b / "Game.ucas").write_bytes(UCAS)
    (b / "style.css").write_bytes(b"a{}")
    (b / "data.json").write_bytes(b"{}")
    (b / "sub" / "x.bin").write_bytes(b"xyz")
    (b / "Game-Debug.wasm").write_bytes(b"dbg")
    (b / "Game.pdb").write_bytes(b"pdb")
    (b / ".secret").write_bytes(b"s")
    (b / "blob.unknown").write_bytes(b"q")
    (root / "outside.txt").write_bytes(b"outside")
    (root / "Wasm-Debug").mkdir()
    monkeypatch.setenv("UE_WEB_DIR", str(root))

    a = FastAPI()
    a.include_router(ue_web.router)  # registered before the catch-all, as in main.py

    @a.api_route("/{full_path:path}", methods=["GET", "HEAD"])
    def spa(full_path: str):
        return {"spa": full_path}

    return a


def req(app, method, url, **kw):
    async def go():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            return await c.request(method, url, **kw)

    return asyncio.run(go())


def get(app, url, **kw):
    return req(app, "GET", url, **kw)


def test_index_served_with_isolation_headers(app):
    for url in (f"/ue-web/{BUILD}/", f"/ue-web/{BUILD}/index.html"):
        r = get(app, url)
        assert r.status_code == 200
        assert r.content == INDEX
        assert r.headers["content-type"].startswith("text/html")
        assert r.headers["cross-origin-opener-policy"] == "same-origin"
        assert r.headers["cross-origin-embedder-policy"] == "require-corp"
        assert r.headers["cross-origin-resource-policy"] == "cross-origin"
        assert r.headers["cache-control"] == "no-cache"
        assert r.headers["x-content-type-options"] == "nosniff"


def test_sw_js_has_isolation_headers_but_game_js_only_corp(app):
    sw = get(app, f"/ue-web/{BUILD}/sw.js")
    assert sw.headers["cross-origin-opener-policy"] == "same-origin"
    assert sw.headers["cross-origin-embedder-policy"] == "require-corp"
    g = get(app, f"/ue-web/{BUILD}/Game.js")
    assert "cross-origin-opener-policy" not in g.headers
    assert g.headers["cross-origin-resource-policy"] == "cross-origin"


@pytest.mark.parametrize(
    "name,mime",
    [
        ("Game.js", "text/javascript"),
        ("Game.wasm", "application/wasm"),
        ("data.json", "application/json"),
        ("Game.ucas", "application/octet-stream"),
        ("style.css", "text/css"),
        ("blob.unknown", "application/octet-stream"),
        ("Game.wasm.br", "application/octet-stream"),
    ],
)
def test_mime(app, name, mime):
    r = get(app, f"/ue-web/{BUILD}/{name}", headers={"Accept-Encoding": "identity"})
    assert r.status_code == 200
    assert r.headers["content-type"].split(";")[0] == mime


def test_range_returns_206_raw_even_with_br_sibling(app):
    r = get(app, f"/ue-web/{BUILD}/Game.wasm", headers={"Range": "bytes=4-19", "Accept-Encoding": "br"})
    assert r.status_code == 206
    assert r.content == WASM[4:20]
    assert r.headers["content-range"] == f"bytes 4-19/{len(WASM)}"
    assert r.headers["content-length"] == "16"
    assert r.headers["accept-ranges"] == "bytes"
    assert "content-encoding" not in r.headers
    assert r.headers["content-type"] == "application/wasm"


def test_range_open_ended_and_suffix(app):
    r = get(app, f"/ue-web/{BUILD}/Game.ucas", headers={"Range": "bytes=10000-"})
    assert r.status_code == 206 and r.content == UCAS[10000:]
    r = get(app, f"/ue-web/{BUILD}/Game.ucas", headers={"Range": "bytes=-100"})
    assert r.status_code == 206 and r.content == UCAS[-100:]
    assert r.headers["content-range"] == f"bytes {len(UCAS) - 100}-{len(UCAS) - 1}/{len(UCAS)}"


def test_range_end_clamped(app):
    r = get(app, f"/ue-web/{BUILD}/Game.ucas", headers={"Range": "bytes=10200-999999"})
    assert r.status_code == 206 and r.content == UCAS[10200:]


def test_br_served_for_full_request(app):
    async def go():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            async with c.stream("GET", f"/ue-web/{BUILD}/Game.wasm", headers={"Accept-Encoding": "gzip, br"}) as r:
                return r, b"".join([x async for x in r.aiter_raw()])

    r, raw = asyncio.run(go())
    assert r.status_code == 200
    assert r.headers["content-encoding"] == "br"
    assert r.headers["content-type"] == "application/wasm"
    assert r.headers["vary"] == "Accept-Encoding"
    assert r.headers["content-length"] == str(len(WASM_BR))
    assert raw == WASM_BR


def test_raw_served_without_br_accept(app):
    r = get(app, f"/ue-web/{BUILD}/Game.wasm", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert "content-encoding" not in r.headers
    assert r.content == WASM
    assert r.headers["vary"] == "Accept-Encoding"
    assert "vary" not in get(app, f"/ue-web/{BUILD}/Game.js").headers


@pytest.mark.parametrize("rng", ["bytes=99999-", "bytes=5-2", "bytes=abc", "bytes=-0"])
def test_bad_range_416(app, rng):
    r = get(app, f"/ue-web/{BUILD}/Game.ucas", headers={"Range": rng})
    assert r.status_code == 416
    assert r.headers["content-range"] == f"bytes */{len(UCAS)}"


@pytest.mark.parametrize(
    "path",
    [
        "../outside.txt",
        "%2e%2e/outside.txt",
        "sub/../../outside.txt",
        "..%2foutside.txt",
        ".secret",
        "Game-Debug.wasm",
        "Game.pdb",
        "sub",
        "nope.js",
        "..%5coutside.txt",
    ],
)
def test_blocked_paths_404(app, path):
    r = get(app, f"/ue-web/{BUILD}/{path}")
    assert r.status_code == 404
    assert "spa" not in r.text


def test_symlink_escape_blocked(app, tmp_path):
    link = tmp_path / "ue-web" / BUILD / "link.txt"
    try:
        link.symlink_to(tmp_path / "ue-web" / "outside.txt")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    assert get(app, f"/ue-web/{BUILD}/link.txt").status_code == 404


@pytest.mark.parametrize("build", ["Bad", "-x", "a_b", "x" * 42, "missing"])
def test_bad_or_missing_build_404(app, build):
    assert get(app, f"/ue-web/{build}/index.html").status_code == 404
    assert get(app, f"/ue-web/{build}").status_code == 404


def test_no_slash_redirects(app):
    r = get(app, f"/ue-web/{BUILD}?x=1", follow_redirects=False)
    assert r.status_code in (301, 302, 307, 308)
    assert r.headers["location"] == f"/ue-web/{BUILD}/?x=1"


def test_head(app):
    r = req(app, "HEAD", f"/ue-web/{BUILD}/Game.ucas")
    assert r.status_code == 200
    assert r.content == b""
    assert r.headers["content-length"] == str(len(UCAS))
    assert r.headers["accept-ranges"] == "bytes"
    r = req(app, "HEAD", f"/ue-web/{BUILD}/Game.ucas", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and r.headers["content-length"] == "10"
    r = req(app, "HEAD", f"/ue-web/{BUILD}/index.html")
    assert r.headers["cross-origin-embedder-policy"] == "require-corp"


def test_spa_catch_all_does_not_intercept_but_still_works(app):
    assert get(app, f"/ue-web/{BUILD}/Game.js").content == JS
    assert get(app, "/some/page").json() == {"spa": "some/page"}


def test_large_file_streams_in_chunks(tmp_path):
    f = tmp_path / "big.bin"
    f.write_bytes(b"a" * (ue_web.CHUNK_SIZE * 2 + 5))
    chunks = list(ue_web._iter_file(f, 10, ue_web.CHUNK_SIZE + 7))
    assert len(chunks) == 2 and sum(map(len, chunks)) == ue_web.CHUNK_SIZE + 7


def test_main_registers_ue_web_before_spa_catch_all(tmp_path, monkeypatch):
    from pathlib import Path

    src = (Path(__file__).resolve().parent.parent / "main.py").read_text(encoding="utf-8")
    assert src.index("include_router(ue_web_router)") < src.index('"/{full_path:path}"')

    root = tmp_path / "ue-web" / "b1"
    root.mkdir(parents=True)
    (root / "index.html").write_bytes(INDEX)
    monkeypatch.setenv("UE_WEB_DIR", str(tmp_path / "ue-web"))
    import main

    r = get(main.app, "/ue-web/b1/")
    assert r.status_code == 200 and r.content == INDEX
    assert r.headers["cross-origin-embedder-policy"] == "require-corp"
