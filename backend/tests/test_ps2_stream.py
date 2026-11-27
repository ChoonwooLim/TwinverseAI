"""Public pixel-streaming proxy (/api/stream): visitor cookie, upstream mapping, no network."""
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from rate_limit import limiter
from routers import ps2_stream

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
def client(monkeypatch):
    monkeypatch.setenv("PS2_API_KEY", "test-service-key")
    monkeypatch.setenv("PS2_SVC_URL", "https://spawner.test")
    monkeypatch.delenv("PS2_STREAM_APPS", raising=False)
    # Secure cookies are not sent back over the test client's http:// origin.
    monkeypatch.setenv("FRONTEND_URL", "http://localhost:5173")
    limiter.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    app.include_router(ps2_stream.router, prefix="/api/stream")
    with TestClient(app) as c:
        yield c
    limiter.reset()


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
    assert r.json() == {"session_id": SID, "player_url": PLAYER, "status": "starting", "app": "shipyard"}
    req = upstream.requests[0]
    assert str(req.url) == "https://spawner.test/api/ps2/svc/spawn"
    assert req.headers["X-PS2-Service-Key"] == "test-service-key"
    assert req.headers["X-PS2-External-User"].startswith("twinverseai:visitor:")
    assert b'"app":"shipyard"' in req.content.replace(b" ", b"")
    assert "test-service-key" not in r.text
    assert r.headers["cache-control"] == "no-store"


def test_cookie_issued_once_and_reused(client, upstream):
    r1 = client.post("/api/stream/shipyard/spawn")
    set_cookie = r1.headers["set-cookie"]
    assert "tv_stream_visitor=" in set_cookie
    assert "HttpOnly" in set_cookie and "samesite=lax" in set_cookie.lower()
    assert "Path=/api/stream" in set_cookie
    assert "Secure" not in set_cookie  # FRONTEND_URL is http://localhost in this fixture

    r2 = client.get(f"/api/stream/shipyard/status/{SID}")
    assert r2.status_code == 200
    assert "set-cookie" not in r2.headers
    users = {req.headers["X-PS2-External-User"] for req in upstream.requests}
    assert len(users) == 1


def test_cookie_is_secure_in_production(client, upstream, monkeypatch):
    monkeypatch.setenv("FRONTEND_URL", "https://twinverseai.twinverse.org")
    r = client.post("/api/stream/shipyard/spawn")
    assert "Secure" in r.headers["set-cookie"]


def test_tampered_cookie_is_replaced(client, upstream):
    visitor = "a" * 32
    client.cookies.set("tv_stream_visitor", f"{visitor}.{'0' * 64}", path="/api/stream")
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 200
    assert "tv_stream_visitor=" in r.headers["set-cookie"]
    sent = upstream.requests[0].headers["X-PS2-External-User"]
    assert sent != f"twinverseai:visitor:{visitor}"

    client.cookies.clear()
    client.cookies.set("tv_stream_visitor", "garbage", path="/api/stream")
    r = client.post("/api/stream/shipyard/spawn")
    assert "tv_stream_visitor=" in r.headers["set-cookie"]


def test_valid_signed_cookie_is_accepted(client, upstream):
    visitor = "b" * 32
    client.cookies.set("tv_stream_visitor", f"{visitor}.{ps2_stream._sign(visitor)}", path="/api/stream")
    r = client.post("/api/stream/shipyard/spawn")
    assert "set-cookie" not in r.headers
    assert upstream.requests[0].headers["X-PS2-External-User"] == f"twinverseai:visitor:{visitor}"


def test_max_instances_maps_to_korean_503(client, upstream):
    upstream.handler = lambda req: httpx.Response(
        503, json={"detail": "Maximum instances reached (3). Try again later."})
    r = client.post("/api/stream/shipyard/spawn")
    assert r.status_code == 503
    assert r.json()["detail"] == "지금은 동시 접속이 모두 사용 중입니다(최대 3). 잠시 후 다시 시도해 주세요."
    # The visitor cookie is still issued so the retry keeps the same identity.
    assert "tv_stream_visitor=" in r.headers["set-cookie"]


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
