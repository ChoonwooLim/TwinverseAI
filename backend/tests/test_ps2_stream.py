"""Pixel-streaming proxy (/api/stream): JWT auth, upstream mapping, no network."""
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

import models  # noqa: F401  (registers every table on SQLModel.metadata)
from database import get_session
from models import User
from rate_limit import limiter
from routers import ps2_stream
from services.auth_service import create_access_token

SID = "session_0123456789ab"
PLAYER = f"https://ps2.twinverse.org?StreamerId={SID}"


def _record(status="starting"):
    return {"session_id": SID, "streamer_id": SID, "player_url": PLAYER, "status": status,
            "app": "shipyard", "owner": "secret-internal-field"}


class Upstream:
    """Records requests and answers with a configurable handler."""

    def __init__(self, handler=None):
        self.requests = []
        self.handler = handler or (lambda req: httpx.Response(200, json=_record()))

    def __call__(self, request):
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def upstream(monkeypatch):
    up = Upstream()
    monkeypatch.setattr(ps2_stream, "_TRANSPORT", httpx.MockTransport(up))
    return up


@pytest.fixture
def engine():
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(eng)
    with Session(eng) as s:
        s.add(User(id=42, username="shipwright", email="s@example.com", hashed_password="x"))
        s.add(User(id=43, username="gone", email="g@example.com", hashed_password="x", is_active=False))
        s.commit()
    return eng


def _auth(user_id=42):
    return {"Authorization": f"Bearer {create_access_token({'sub': user_id})}"}


@pytest.fixture
def client(monkeypatch, engine):
    monkeypatch.setenv("PS2_API_KEY", "test-service-key")
    monkeypatch.setenv("PS2_SVC_URL", "https://spawner.test")
    monkeypatch.delenv("PS2_STREAM_APPS", raising=False)
    limiter.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    app.include_router(ps2_stream.router, prefix="/api/stream")

    def _session():
        with Session(engine) as s:
            yield s

    app.dependency_overrides[get_session] = _session
    with TestClient(app) as c:
        c.headers.update(_auth())
        yield c
    limiter.reset()


LOGIN_MSG = "로그인한 사용자만 이용할 수 있습니다."


def test_missing_key_returns_503(client, upstream, monkeypatch):
    monkeypatch.delenv("PS2_API_KEY")
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 503
    assert r.json() == {"detail": "픽셀 스트리밍이 아직 설정되지 않았습니다."}
    assert upstream.requests == []
    h = client.get("/api/stream/health")
    assert h.status_code == 200 and h.json()["configured"] is False


def test_spawn_forwards_key_and_returns_only_public_fields(client, upstream):
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 200
    assert r.json() == {"session_id": SID, "player_url": PLAYER, "status": "starting", "app": "shipyard",
                        "user_name": "shipwright"}
    req = upstream.requests[0]
    assert str(req.url) == "https://spawner.test/api/ps2/svc/spawn"
    assert req.headers["X-PS2-Service-Key"] == "test-service-key"
    assert req.headers["X-PS2-External-User"] == "twinverseai:user:42"
    assert b'"app":"shipyard"' in req.content.replace(b" ", b"")
    assert b'"user_name":"shipwright"' in req.content.replace(b" ", b"")
    assert "test-service-key" not in r.text
    assert r.headers["cache-control"] == "no-store"


def test_requires_login_on_every_session_endpoint(client, upstream):
    client.headers.pop("Authorization")
    calls = [
        client.post("/api/stream/shipyard/spawn"),
        client.get(f"/api/stream/shipyard/status/{SID}"),
        client.post(f"/api/stream/shipyard/heartbeat/{SID}"),
        client.post(f"/api/stream/shipyard/terminate/{SID}"),
    ]
    for r in calls:
        assert r.status_code == 401
        assert r.json() == {"detail": LOGIN_MSG}
    assert upstream.requests == []


@pytest.mark.parametrize("headers", [
    {"Authorization": "Bearer not-a-jwt"},
    {"Authorization": f"Bearer {create_access_token({'sub': 999})}"},
    {"Authorization": f"Bearer {create_access_token({'sub': 43})}"},
])
def test_invalid_user_or_token_is_401(client, upstream, headers):
    client.headers.pop("Authorization")
    r = client.post("/api/stream/shipyard/spawn", headers=headers)
    assert r.status_code == 401 and r.json() == {"detail": LOGIN_MSG}
    assert upstream.requests == []


def test_health_stays_public(client, upstream):
    client.headers.pop("Authorization")
    upstream.handler = lambda req: httpx.Response(200, json={"available": True, "active_instances": 0,
                                                             "max_instances": 3})
    assert client.get("/api/stream/health").status_code == 200


def test_owner_is_user_id_and_no_cookie(client, upstream):
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 200
    assert upstream.requests[0].headers["X-PS2-External-User"] == "twinverseai:user:42"
    assert "set-cookie" not in r.headers
    client.get(f"/api/stream/shipyard/status/{SID}")
    assert upstream.requests[1].headers["X-PS2-External-User"] == "twinverseai:user:42"


def test_terminate_with_beacon_body_token(client, upstream):
    upstream.handler = lambda req: httpx.Response(200, json=_record("stopped"))
    client.headers.pop("Authorization")
    token = create_access_token({"sub": 42})
    url = f"/api/stream/shipyard/terminate/{SID}"
    for kwargs in (
        {"content": f'{{"token": "{token}"}}', "headers": {"Content-Type": "text/plain;charset=UTF-8"}},
        {"json": {"token": token}},
        {"content": f"token={token}", "headers": {"Content-Type": "application/x-www-form-urlencoded"}},
    ):
        r = client.post(url, **kwargs)
        assert r.status_code == 200 and r.json()["status"] == "stopped"
    assert all(req.headers["X-PS2-External-User"] == "twinverseai:user:42" for req in upstream.requests)


def test_terminate_with_bad_beacon_token_is_401(client, upstream):
    client.headers.pop("Authorization")
    url = f"/api/stream/shipyard/terminate/{SID}"
    for body in ('{"token": "bogus"}', "bye", "", '{"token": 5}', "token="):
        r = client.post(url, content=body, headers={"Content-Type": "text/plain"})
        assert r.status_code == 401 and r.json() == {"detail": LOGIN_MSG}
    assert upstream.requests == []


def test_beacon_token_not_accepted_on_other_endpoints(client, upstream):
    client.headers.pop("Authorization")
    token = create_access_token({"sub": 42})
    r = client.post("/api/stream/shipyard/spawn", json={"token": token})
    assert r.status_code == 401
    assert upstream.requests == []


def test_spawn_returns_user_name_only_on_spawn(client, upstream):
    assert client.post("/api/stream/shipyard/spawn").json()["user_name"] == "shipwright"
    assert "user_name" not in client.get(f"/api/stream/shipyard/status/{SID}").json()


def test_max_instances_maps_to_korean_503(client, upstream):
    upstream.handler = lambda req: httpx.Response(
        503, json={"detail": "Maximum instances reached (3). Try again later."})
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 503
    assert r.json()["detail"] == "지금은 동시 접속이 모두 사용 중입니다(최대 3). 잠시 후 다시 시도해 주세요."


def test_other_upstream_503_is_502(client, upstream):
    upstream.handler = lambda req: httpx.Response(503, json={"detail": "Unknown app: shipyard"})
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 502


def test_unknown_app_is_404(client, upstream, monkeypatch):
    r = client.post("/api/stream/other/spawn")
    assert r.status_code == 404
    assert upstream.requests == []
    monkeypatch.setenv("PS2_STREAM_APPS", "shipyard, other")
    assert client.post("/api/stream/other/spawn").status_code == 200


def test_mhshowroom_allowed_by_default_and_overridable(client, upstream, monkeypatch):
    r = client.post("/api/stream/mhshowroom/spawn")
    assert r.status_code == 200
    assert r.json()["app"] == "mhshowroom"
    assert b'"app":"mhshowroom"' in upstream.requests[0].content.replace(b" ", b"")
    monkeypatch.setenv("PS2_STREAM_APPS", "shipyard")
    assert client.post("/api/stream/mhshowroom/spawn").status_code == 404


@pytest.mark.parametrize("bad", ["session_XYZ", "session_0123456789abc", "abc", "session_0123456789AB"])
def test_bad_session_id_is_rejected(client, upstream, bad):
    r = client.get(f"/api/stream/shipyard/status/{bad}")
    assert r.status_code in (404, 422)
    assert upstream.requests == []


def test_upstream_404_maps_to_404(client, upstream):
    upstream.handler = lambda req: httpx.Response(404, json={"detail": "Session not found"})
    r = client.post(f"/api/stream/shipyard/heartbeat/{SID}")
    assert r.status_code == 404


def test_terminate_accepts_empty_and_text_body(client, upstream):
    upstream.handler = lambda req: httpx.Response(200, json=_record("stopped"))
    r = client.post(f"/api/stream/shipyard/terminate/{SID}")
    assert r.status_code == 200 and r.json()["status"] == "stopped"
    r = client.post(f"/api/stream/shipyard/terminate/{SID}", content=b"",
                    headers={"Content-Type": "text/plain;charset=UTF-8"})
    assert r.status_code == 200
    r = client.post(f"/api/stream/shipyard/terminate/{SID}", content="bye",
                    headers={"Content-Type": "text/plain"})
    assert r.status_code == 200
    assert all(str(req.url).endswith(f"/api/ps2/svc/terminate/{SID}") for req in upstream.requests)


def test_upstream_timeout_is_502(client, upstream):
    def boom(req):
        raise httpx.ReadTimeout("timed out", request=req)
    upstream.handler = boom
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 502
    assert "연결하지 못했습니다" in r.json()["detail"]


def test_unexpected_player_url_is_rejected(client, upstream):
    upstream.handler = lambda req: httpx.Response(200, json={**_record(), "player_url": "javascript:alert(1)"})
    assert client.post("/api/stream/shipyard/spawn").status_code == 502


def test_health_proxies_public_fields(client, upstream):
    upstream.handler = lambda req: httpx.Response(200, json={
        "available": True, "active_instances": 1, "max_instances": 3, "gpu_server": "10.0.0.5"})
    r = client.get("/api/stream/health")
    assert r.status_code == 200
    assert r.json() == {"configured": True, "available": True, "active_instances": 1, "max_instances": 3}
    assert str(upstream.requests[0].url) == "https://spawner.test/api/ps2/health"
    assert "X-PS2-Service-Key" not in upstream.requests[0].headers


def test_spawn_rate_limit(client, upstream):
    codes = [client.post("/api/stream/shipyard/spawn").status_code for _ in range(4)]
    assert codes[:3] == [200, 200, 200] and codes[3] == 429
