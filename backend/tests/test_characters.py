"""Tests for administrator-managed 3D character assets (/api/characters).

Uses httpx.ASGITransport (consistent with test_preset_media.py and test_preset_source.py).
"""
import asyncio
import os
import struct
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
from routers import characters
from services import character_validation as cv
from services.auth_service import create_access_token, hash_password
from upload_paths import PRIVATE_SEGMENT, resolve_character_file, resolve_public_upload

# Minimal valid magic-byte payloads for unit & integration tests
VALID_GLB = b"glTF\x02\x00\x00\x00" + b"\x20\x00\x00\x00" + b"\x00" * 20
VALID_VRM = b"glTF\x02\x00\x00\x00" + b"\x20\x00\x00\x00" + b"\x00" * 20
VALID_GLTF = b'{"asset":{"version":"2.0"},"scenes":[{"nodes":[]}]}'
VALID_FBX_BIN = b"Kaydara FBX Binary  \x00\x1a\x00" + b"\x00" * 32
VALID_FBX_ASCII = b"; FBX 7.4.0 project file\nFBXHeaderExtension:  {\n}\n"
VALID_OBJ = b"# sample character\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"
VALID_DAE = b'<?xml version="1.0" encoding="utf-8"?><COLLADA version="1.4.1"></COLLADA>'
VALID_PLY = b"ply\nformat ascii 1.0\nelement vertex 1\nend_header\n0 0 0\n"
VALID_STL_ASCII = b"solid tri\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nendloop\nendfacet\nendsolid tri\n"
VALID_STL_BIN = b"\x00" * 80 + struct.pack("<I", 1) + b"\x00" * 50
VALID_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
VALID_JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 24
VALID_BVH = b"HIERARCHY\nROOT Hips\n{\n}\nMOTION\nFrames: 1\nFrame Time: 0.033\n"


@pytest.fixture()
def uploads(tmp_path, monkeypatch):
    root = tmp_path / "uploads"
    root.mkdir(parents=True)
    (tmp_path / "outside.glb").write_bytes(VALID_GLB)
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
    application.include_router(characters.router, prefix="/api/characters")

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
                username=f"{role}-char",
                email=f"{role}-char@example.com",
                hashed_password=hash_password("fixture password"),
                role=role,
            )
            s.add(u)
            s.commit()
            s.refresh(u)
            issued[role] = create_access_token({"sub": u.id})
    return issued


def _req(app, method, url, *, token=None, headers=None, files=None, data=None, json=None):
    merged = dict(headers or {})
    if token:
        merged["Authorization"] = f"Bearer {token}"

    async def go():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            return await client.request(method, url, headers=merged, files=files, data=data, json=json)

    return asyncio.run(go())


# ── Pure validation tests ─────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("fmt", "payload"),
    [
        ("glb", VALID_GLB),
        ("vrm", VALID_VRM),
        ("gltf", VALID_GLTF),
        ("fbx", VALID_FBX_BIN),
        ("fbx", VALID_FBX_ASCII),
        ("obj", VALID_OBJ),
        ("dae", VALID_DAE),
        ("ply", VALID_PLY),
        ("stl", VALID_STL_ASCII),
        ("stl", VALID_STL_BIN),
    ],
)
def test_validate_model_magic_accepts_all_supported_formats(fmt, payload):
    ok, msg = cv.validate_model_magic(fmt, payload, len(payload))
    assert ok is True, msg


@pytest.mark.parametrize(
    ("fmt", "payload"),
    [
        ("glb", b"NOT_GLTF_DATA"),
        ("vrm", b"<html><body>nope</body></html>"),
        ("gltf", b"not json at all"),
        ("fbx", b"\x89PNG\r\n\x1a\nfake"),
        ("obj", b"<html><script>alert(1)</script></html>"),
        ("dae", b"plain text without xml"),
        ("ply", b"not_ply\nheader"),
        ("stl", b"random garbage bytes"),
    ],
)
def test_validate_model_magic_rejects_mismatched_content(fmt, payload):
    ok, msg = cv.validate_model_magic(fmt, payload, len(payload))
    assert ok is False
    assert msg


# ── Access control (non-admin rejected) ───────────────────────────────────


def test_mutations_refuse_anonymous_and_regular_user(app, uploads, tokens):
    files = [("model", ("hero.glb", VALID_GLB, "model/gltf-binary"))]
    data = {"name": "테스트 캐릭터", "summary": "설명"}

    r_anon = _req(app, "POST", "/api/characters", files=files, data=data)
    assert r_anon.status_code in (401, 403)

    r_user = _req(app, "POST", "/api/characters", token=tokens["user"], files=files, data=data)
    assert r_user.status_code == 403

    # Create one character as admin so we can verify PATCH/DELETE/thumbnail/download-link guards.
    created = _req(app, "POST", "/api/characters", token=tokens["admin"], files=files, data=data)
    assert created.status_code == 201
    cid = created.json()["id"]

    assert _req(app, "PATCH", f"/api/characters/{cid}", token=tokens["user"], json={"name": "변경"}).status_code == 403
    assert _req(app, "DELETE", f"/api/characters/{cid}", token=tokens["user"]).status_code == 403
    assert _req(app, "POST", f"/api/characters/{cid}/download-link", token=tokens["user"]).status_code == 403
    assert (
        _req(
            app,
            "POST",
            f"/api/characters/{cid}/thumbnail",
            token=tokens["user"],
            files=[("file", ("thumb.png", VALID_PNG, "image/png"))],
        ).status_code
        == 403
    )


# ── Format, size, and path-traversal rejection ────────────────────────────


@pytest.mark.parametrize("ext", [".blend", ".max", ".ma", ".uasset", ".zip", ".exe"])
def test_unsupported_extensions_rejected_with_korean_guidance(app, uploads, tokens, ext):
    resp = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", (f"character{ext}", b"dummy bytes", "application/octet-stream"))],
        data={"name": "미지원 모델"},
    )
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert any("가" <= ch <= "힣" for ch in detail)
    if ext == ".uasset":
        assert "메타휴먼" in detail
    elif ext in (".blend", ".max", ".ma"):
        assert "GLB" in detail or "FBX" in detail


def test_fake_magic_bytes_are_rejected(app, uploads, tokens):
    resp = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", ("fake.glb", b"<html>not a glb</html>", "model/gltf-binary"))],
        data={"name": "위장 GLB"},
    )
    assert resp.status_code == 400
    assert "헤더" in resp.json()["detail"]


def test_size_limits_reject_oversized_single_and_total_uploads(app, uploads, tokens, monkeypatch):
    monkeypatch.setattr(cv, "MAX_FILE_BYTES", 256)
    monkeypatch.setattr(cv, "MAX_TOTAL_BYTES", 320)

    big_glb = b"glTF" + b"\x00" * 300
    r_single = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", ("big.glb", big_glb, "model/gltf-binary"))],
        data={"name": "초과 파일"},
    )
    assert r_single.status_code == 413

    ok_glb = b"glTF" + b"\x00" * 200
    extra_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200  # 204 + 208 > 320
    r_total = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[
            ("model", ("ok.glb", ok_glb, "model/gltf-binary")),
            ("extra_files", ("tex.png", extra_png, "image/png")),
        ],
        data={"name": "총합 초과"},
    )
    assert r_total.status_code == 413

    # Verify nothing leaked into the DB
    listed = _req(app, "GET", "/api/characters", token=tokens["admin"]).json()["items"]
    assert listed == []


@pytest.mark.parametrize("bad_name", ["../escape.glb", "..\\escape.glb", "dir/model.glb", ".hidden.glb"])
def test_path_traversal_filenames_are_rejected(app, uploads, tokens, bad_name):
    resp = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", (bad_name, VALID_GLB, "model/gltf-binary"))],
        data={"name": "경로 탈출 시도"},
    )
    assert resp.status_code == 400


def test_symlink_escape_inside_character_dir_is_blocked(uploads, tmp_path):
    char_dir = uploads / "characters" / "hero-link"
    char_dir.mkdir(parents=True)
    link = char_dir / "leak.glb"
    try:
        os.symlink(tmp_path / "outside.glb", link)
    except (OSError, NotImplementedError) as exc:
        pytest.skip(f"symlinks unavailable: {exc}")
    assert resolve_character_file(uploads, "hero-link", "leak.glb", is_public=True) is None


# ── Private visibility & signed viewing ───────────────────────────────────


def test_private_character_hidden_from_non_admins_and_served_only_via_signed_url(app, uploads, tokens):
    resp = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", ("secret.vrm", VALID_VRM, "application/octet-stream"))],
        data={"name": "비공개 아바타", "summary": "내부 검토용", "is_public": "false"},
    )
    assert resp.status_code == 201
    created = resp.json()
    cid = created["id"]
    assert created["is_public"] is False
    assert created["format"] == "vrm"
    assert created["model_url"].startswith(f"/api/characters/{cid}/files/secret.vrm?token=")
    assert created["file_token"]

    # Stored strictly under _private, never accessible via public /uploads resolver
    assert (uploads / PRIVATE_SEGMENT / "characters" / cid / "secret.vrm").is_file()
    assert not (uploads / "characters" / cid).exists()
    assert resolve_public_upload(uploads, f"{PRIVATE_SEGMENT}/characters/{cid}/secret.vrm") is None

    # Anonymous and regular user cannot list or fetch detail
    assert _req(app, "GET", "/api/characters").json()["items"] == []
    assert _req(app, "GET", "/api/characters", token=tokens["user"]).json()["items"] == []
    assert _req(app, "GET", f"/api/characters/{cid}").status_code == 404
    assert _req(app, "GET", f"/api/characters/{cid}", token=tokens["user"]).status_code == 404

    # Private file endpoint rejects unauthenticated & regular user, accepts signed URL & admin token
    assert _req(app, "GET", f"/api/characters/{cid}/files/secret.vrm").status_code == 403
    assert _req(app, "GET", f"/api/characters/{cid}/files/secret.vrm", token=tokens["user"]).status_code == 403
    assert _req(app, "GET", f"/api/characters/{cid}/files/secret.vrm?token=bad.tok.sig").status_code == 403

    signed_resp = _req(app, "GET", created["model_url"])
    assert signed_resp.status_code == 200
    assert signed_resp.content == VALID_VRM
    assert "no-store" in signed_resp.headers["cache-control"]
    assert "private" in signed_resp.headers["cache-control"]

    # Admin sees it in list and detail
    admin_list = _req(app, "GET", "/api/characters", token=tokens["admin"]).json()["items"]
    assert [item["id"] for item in admin_list] == [cid]


# ── Full lifecycle: register, slug collision, update, thumbnail, download, delete ──


def test_full_character_lifecycle_and_signed_range_download(app, uploads, tokens):
    # 1. Register public character with extra texture and extra BVH motion
    create_resp = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[
            ("model", ("cyber_knight.glb", VALID_GLB, "model/gltf-binary")),
            ("extra_files", ("armor_albedo.png", VALID_PNG, "image/png")),
            ("extra_files", ("idle_motion.bvh", VALID_BVH, "text/plain")),
        ],
        data={
            "name": "Cyber Knight",
            "summary": "전신 아머 캐릭터",
            "tags": '["로봇", "GLB"]',
            "up_axis": "y",
            "is_public": "true",
        },
    )
    assert create_resp.status_code == 201
    item = create_resp.json()
    cid = item["id"]
    assert cid == "cyber-knight"
    assert item["viewer"] == "web3d"
    assert item["format"] == "glb"
    assert item["model_url"] == f"/uploads/characters/{cid}/cyber_knight.glb"
    assert item["size_bytes"] == len(VALID_GLB) + len(VALID_PNG) + len(VALID_BVH)
    assert item["tags"] == ["로봇", "GLB"]
    assert {e["filename"]: e["role"] for e in item["extra_files"]} == {
        "armor_albedo.png": "texture",
        "idle_motion.bvh": "animation",
    }

    # Public users can list & fetch it
    pub_list = _req(app, "GET", "/api/characters").json()["items"]
    assert len(pub_list) == 1
    assert pub_list[0]["id"] == cid
    pub_detail = _req(app, "GET", f"/api/characters/{cid}")
    assert pub_detail.status_code == 200
    assert pub_detail.json()["name"] == "Cyber Knight"

    # 2. Auto slug collision gets -2; explicit collision and reserved MetaHuman slug return 409
    dup_auto = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", ("cyber_knight.glb", VALID_GLB, "model/gltf-binary"))],
        data={"name": "Cyber Knight"},
    )
    assert dup_auto.status_code == 201
    assert dup_auto.json()["id"] == "cyber-knight-2"

    dup_explicit = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", ("x.glb", VALID_GLB, "model/gltf-binary"))],
        data={"name": "Conflict", "slug": "cyber-knight"},
    )
    assert dup_explicit.status_code == 409

    reserved = _req(
        app,
        "POST",
        "/api/characters",
        token=tokens["admin"],
        files=[("model", ("jia.glb", VALID_GLB, "model/gltf-binary"))],
        data={"name": "Fake Jia", "slug": "crypworld-guide-jia"},
    )
    assert reserved.status_code == 409

    # 3. Upload thumbnail
    thumb_resp = _req(
        app,
        "POST",
        f"/api/characters/{cid}/thumbnail",
        token=tokens["admin"],
        files=[("file", ("capture.jpg", VALID_JPG, "image/jpeg"))],
    )
    assert thumb_resp.status_code == 200
    assert thumb_resp.json()["thumbnail_file"] == "thumbnail.jpg"
    assert (uploads / "characters" / cid / "thumbnail.jpg").is_file()

    # 4. PATCH metadata and move public -> private -> public
    patch_priv = _req(
        app,
        "PATCH",
        f"/api/characters/{cid}",
        token=tokens["admin"],
        json={"name": "사이버 나이트", "summary": "업데이트된 설명", "up_axis": "z", "is_public": False},
    )
    assert patch_priv.status_code == 200
    patched = patch_priv.json()
    assert patched["name"] == "사이버 나이트"
    assert patched["up_axis"] == "z"
    assert patched["is_public"] is False
    assert (uploads / PRIVATE_SEGMENT / "characters" / cid / "cyber_knight.glb").is_file()
    assert not (uploads / "characters" / cid).exists()

    # 5. Admin signed download link + Range (206/416) + token tampering defense
    link_resp = _req(app, "POST", f"/api/characters/{cid}/download-link", token=tokens["admin"])
    assert link_resp.status_code == 200
    link_data = link_resp.json()
    dl_url = link_data["url"]
    assert link_data["filename"] == "cyber_knight.glb"
    assert link_data["size_bytes"] == len(VALID_GLB)

    full_dl = _req(app, "GET", dl_url)
    assert full_dl.status_code == 200
    assert full_dl.content == VALID_GLB
    assert full_dl.headers["content-disposition"] == 'attachment; filename="cyber_knight.glb"'
    assert full_dl.headers["accept-ranges"] == "bytes"

    partial = _req(app, "GET", dl_url, headers={"Range": "bytes=0-7"})
    assert partial.status_code == 206
    assert partial.content == VALID_GLB[:8]
    assert partial.headers["content-range"] == f"bytes 0-7/{len(VALID_GLB)}"

    bad_range = _req(app, "GET", dl_url, headers={"Range": "bytes=99999-"})
    assert bad_range.status_code == 416

    # Tampered / expired / wrong-file tokens rejected with 403
    parsed_qs = parse_qs(urlparse(dl_url).query)
    good_tok = parsed_qs["token"][0]
    expired_tok = characters._sign_token(
        characters._TOKEN_PURPOSE_DOWNLOAD,
        cid,
        int(time.time()) - 10,
        "expired",
        filename="cyber_knight.glb",
    )
    assert _req(app, "GET", f"/api/characters/{cid}/download?file=cyber_knight.glb&token={expired_tok}").status_code == 403
    assert _req(app, "GET", f"/api/characters/{cid}/download?file=armor_albedo.png&token={good_tok}").status_code == 403

    # 6. Delete removes DB record and folder on disk
    del_resp = _req(app, "DELETE", f"/api/characters/{cid}", token=tokens["admin"])
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "id": cid}
    assert not (uploads / PRIVATE_SEGMENT / "characters" / cid).exists()
    assert not (uploads / "characters" / cid).exists()
    assert _req(app, "GET", f"/api/characters/{cid}", token=tokens["admin"]).status_code == 404
