"""Administrator-only preset source archive (/api/presets/source/*) tests.

Uses httpx.ASGITransport (same reason as test_preset_media.py / test_ue_web.py:
Starlette 0.35 TestClient is incompatible with httpx 0.28).
"""
import asyncio
import os
import time
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

import models  # noqa: F401
from database import get_session
from models import User
from routers import presets
from services.auth_service import create_access_token, hash_password
from upload_paths import PRIVATE_SEGMENT, resolve_private_source

PRESET_A = "crypworld-guide-jia"
PRESET_B = "crypworld-guide-luna"
ZIP_BYTES = b"PK\x03\x04" + bytes(range(256)) * 16  # 4100 bytes fake zip payload


@pytest.fixture()
def uploads(tmp_path, monkeypatch):
    root = tmp_path / "uploads"
    folder_a = root / PRIVATE_SEGMENT / "presets" / PRESET_A
    folder_a.mkdir(parents=True)
    (folder_a / "source.zip").write_bytes(ZIP_BYTES)
    # Second preset exists as a folder but has no source.zip yet.
    (root / PRIVATE_SEGMENT / "presets" / PRESET_B).mkdir(parents=True)
    # File outside uploads root for traversal / symlink escape tests.
    (tmp_path / "outside.zip").write_bytes(b"SECRET-OUTSIDE-ARCHIVE")
    monkeypatch.setenv("UPLOAD_DIR", str(root))
    return root


@pytest.fixture()
def engine():
    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(eng)
    return eng


@pytest.fixture()
def app(engine):
    application = FastAPI()
    application.include_router(presets.router, prefix="/api/presets")

    def _session():
        with Session(engine) as s:
            yield s

    application.dependency_overrides[get_session] = _session
    return application


@pytest.fixture()
def tokens(engine):
    issued = {}
    with Session(engine) as s:
        for role in ("user", "admin", "superadmin"):
            u = User(
                username=f"{role}-src",
                email=f"{role}-src@example.com",
                hashed_password=hash_password("fixture password"),
                role=role,
            )
            s.add(u)
            s.commit()
            s.refresh(u)
            issued[role] = create_access_token({"sub": u.id})
    return issued


def _req(app, method, url, *, token=None, headers=None):
    merged = dict(headers or {})
    if token:
        merged["Authorization"] = f"Bearer {token}"

    async def go():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            return await client.request(method, url, headers=merged)

    return asyncio.run(go())


def _extract_token(download_url: str) -> str:
    return parse_qs(urlparse(download_url).query)["token"][0]


# ── Access control (non-admin rejected) ───────────────────────────────────


def test_info_and_link_refuse_anonymous_and_regular_user(app, uploads, tokens):
    for method, url in (
        ("GET", f"/api/presets/source/{PRESET_A}/info"),
        ("POST", f"/api/presets/source/{PRESET_A}/link"),
    ):
        anon = _req(app, method, url)
        assert anon.status_code in (401, 403)
        regular = _req(app, method, url, token=tokens["user"])
        assert regular.status_code == 403
        bad = _req(app, method, url, token="not-a-jwt")
        assert bad.status_code in (401, 403)


# ── Info endpoint ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("role", ["admin", "superadmin"])
def test_info_reports_existing_and_missing_source(app, uploads, tokens, role):
    r_ok = _req(app, "GET", f"/api/presets/source/{PRESET_A}/info", token=tokens[role])
    assert r_ok.status_code == 200
    assert r_ok.json() == {
        "exists": True,
        "size_bytes": len(ZIP_BYTES),
        "filename": f"{PRESET_A}-ue58-source.zip",
    }
    assert "private" in r_ok.headers["cache-control"]
    assert "no-store" in r_ok.headers["cache-control"]

    r_missing = _req(app, "GET", f"/api/presets/source/{PRESET_B}/info", token=tokens[role])
    assert r_missing.status_code == 200
    assert r_missing.json() == {
        "exists": False,
        "size_bytes": None,
        "filename": f"{PRESET_B}-ue58-source.zip",
    }


def test_link_returns_404_when_source_missing(app, uploads, tokens):
    r = _req(app, "POST", f"/api/presets/source/{PRESET_B}/link", token=tokens["admin"])
    assert r.status_code == 404


# ── Signed download link & headers ────────────────────────────────────────


def test_link_and_download_succeed_with_expected_headers(app, uploads, tokens):
    issued = _req(app, "POST", f"/api/presets/source/{PRESET_A}/link", token=tokens["admin"])
    assert issued.status_code == 200
    payload = issued.json()
    assert payload["expires_in"] == presets.SOURCE_LINK_TTL_SECONDS
    assert payload["size_bytes"] == len(ZIP_BYTES)
    assert payload["filename"] == f"{PRESET_A}-ue58-source.zip"
    assert payload["url"].startswith(f"/api/presets/source/{PRESET_A}/download?token=")
    assert "no-store" in issued.headers["cache-control"]

    # Browser native download carries no Authorization header — only the signed query token.
    dl = _req(app, "GET", payload["url"])
    assert dl.status_code == 200
    assert dl.content == ZIP_BYTES
    assert dl.headers["content-type"] == "application/zip"
    assert dl.headers["content-disposition"] == f'attachment; filename="{PRESET_A}-ue58-source.zip"'
    assert dl.headers["accept-ranges"] == "bytes"
    assert dl.headers["content-length"] == str(len(ZIP_BYTES))
    assert "private" in dl.headers["cache-control"]
    assert "no-store" in dl.headers["cache-control"]
    assert dl.headers["x-content-type-options"] == "nosniff"


def test_download_supports_range_resume_and_head(app, uploads, tokens):
    url = _req(app, "POST", f"/api/presets/source/{PRESET_A}/link", token=tokens["admin"]).json()["url"]

    head = _req(app, "HEAD", url)
    assert head.status_code == 200
    assert head.content == b""
    assert head.headers["content-length"] == str(len(ZIP_BYTES))
    assert head.headers["accept-ranges"] == "bytes"

    partial = _req(app, "GET", url, headers={"Range": "bytes=100-299"})
    assert partial.status_code == 206
    assert partial.content == ZIP_BYTES[100:300]
    assert partial.headers["content-range"] == f"bytes 100-299/{len(ZIP_BYTES)}"
    assert partial.headers["content-length"] == "200"
    assert partial.headers["accept-ranges"] == "bytes"

    open_end = _req(app, "GET", url, headers={"Range": "bytes=4000-"})
    assert open_end.status_code == 206
    assert open_end.content == ZIP_BYTES[4000:]

    bad_range = _req(app, "GET", url, headers={"Range": "bytes=999999-"})
    assert bad_range.status_code == 416
    assert bad_range.headers["content-range"] == f"bytes */{len(ZIP_BYTES)}"


# ── Token tampering, expiry & cross-preset rejection (all uniform 403) ────


def test_download_rejects_missing_tampered_expired_and_wrong_preset_tokens_with_same_403(
    app, uploads, tokens
):
    url_a = _req(app, "POST", f"/api/presets/source/{PRESET_A}/link", token=tokens["admin"]).json()["url"]
    good_token = _extract_token(url_a)
    exp_str, nonce, sig = good_token.split(".")
    flipped_sig = ("0" if sig[0] != "0" else "1") + sig[1:]
    tampered_token = f"{exp_str}.{nonce}.{flipped_sig}"
    expired_token = presets._sign_source_token(PRESET_A, int(time.time()) - 10, "expirednonce")

    # Give PRESET_B a real zip too so we prove wrong-preset token fails on auth, not 404.
    (uploads / PRIVATE_SEGMENT / "presets" / PRESET_B / "source.zip").write_bytes(b"PK\x03\x04other")

    cases = [
        f"/api/presets/source/{PRESET_A}/download",
        f"/api/presets/source/{PRESET_A}/download?token=",
        f"/api/presets/source/{PRESET_A}/download?token=bogus",
        f"/api/presets/source/{PRESET_A}/download?token={tampered_token}",
        f"/api/presets/source/{PRESET_A}/download?token={expired_token}",
        f"/api/presets/source/{PRESET_B}/download?token={good_token}",
    ]
    bodies = []
    for case_url in cases:
        r = _req(app, "GET", case_url)
        assert r.status_code == 403, f"expected 403 for {case_url}, got {r.status_code}"
        assert ZIP_BYTES not in r.content
        bodies.append(r.json())
    assert all(b == bodies[0] for b in bodies)


# ── Path traversal & symlink escape defense ───────────────────────────────


@pytest.mark.parametrize(
    "bad_id",
    [
        "%2e%2e",
        "%2e%2e%2f%2e%2e",
        "UPPERCASE",
        "bad_underscore",
        "a--b",
        "-leading",
    ],
)
def test_traversal_preset_ids_are_rejected(app, uploads, tokens, bad_id):
    r_info = _req(app, "GET", f"/api/presets/source/{bad_id}/info", token=tokens["admin"])
    assert r_info.status_code in (404, 422)
    r_link = _req(app, "POST", f"/api/presets/source/{bad_id}/link", token=tokens["admin"])
    assert r_link.status_code in (404, 422)
    r_dl = _req(app, "GET", f"/api/presets/source/{bad_id}/download?token=1.n.s")
    assert r_dl.status_code in (403, 404, 422)
    assert b"SECRET-OUTSIDE-ARCHIVE" not in r_dl.content


def test_symlink_escape_is_blocked(uploads, tmp_path):
    link = uploads / PRIVATE_SEGMENT / "presets" / PRESET_B / "source.zip"
    try:
        os.symlink(tmp_path / "outside.zip", link)
    except (OSError, NotImplementedError) as exc:
        pytest.skip(f"symlinks unavailable: {exc}")
    assert resolve_private_source(uploads, PRESET_B) is None
