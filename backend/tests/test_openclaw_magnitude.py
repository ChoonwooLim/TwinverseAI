"""OpenClaw ↔ Magnitude: model discovery and `models.providers.magnitude` sync.

SSH/CLI are faked; nothing here touches twinverse-ai.
"""
import json

import pytest
from fastapi import HTTPException

from services import local_llm
from services import openclaw_cli as cli

KEY = "mag-" + "ab" * 32

MAG_MODELS = {
    "object": "list",
    "data": [
        {
            "id": "qwen4-35b-a3b:gguf:iq3",
            "name": "Qwen4 35B A3B",
            "context_length": 65536,
            "architecture": {"input_modalities": ["text", "image"]},
            "supported_parameters": ["tools", "response_format", "reasoning_effort"],
            "reasoning": {"supported_efforts": ["none", "low", "medium", "high"], "default_effort": "medium"},
            "top_provider": {"context_length": 65536, "max_completion_tokens": 16384},
        },
        {
            "id": "qwen3.5-4b:gguf:q4",
            "context_length": 32768,
            "architecture": {"input_modalities": ["text"]},
            "supported_parameters": [],
        },
    ],
}


class FakeServer:
    """Fakes ssh_run / openclaw_exec / config_get for openclaw_cli."""

    def __init__(self, *, magnitude=MAG_MODELS, providers=None, key_file=KEY, reject_extended=False):
        self.magnitude = magnitude
        self.providers = providers or {}
        self.key_file = key_file
        self.reject_extended = reject_extended
        self.applied = []
        self.dry_runs = []
        self.staged = ""
        self.commands = []

    def ssh_run(self, command, timeout=20):
        self.commands.append(command)
        if "10100/inference/v1/models" in command:
            if self.magnitude is None:
                return 7, "", "curl: (7) Failed to connect"
            return 0, json.dumps(self.magnitude), ""
        if "11434/api/tags" in command:
            return 0, json.dumps({"models": [{"name": "qwen2.5:7b", "details": {"family": "qwen2"}}]}), ""
        if "twinverse.env" in command:
            return (0, self.key_file + "\n", "") if self.key_file else (0, "", "")
        if command.startswith("umask 077; cat > "):
            self.staged = command
            return 0, "", ""
        return 0, "", ""

    def openclaw_exec(self, subcommand, timeout=20):
        assert subcommand.startswith("config set --batch-file")
        payload = self.staged.split("\n", 1)[1].rsplit("\n", 1)[0]
        # OpenClaw --batch-file takes a JSON array of {"path", "value"} operations.
        [operation] = json.loads(payload)
        key, value = operation["path"], operation["value"]
        if "--dry-run" in subcommand:
            self.dry_runs.append(value)
            if self.reject_extended and "compat" in value["models"][0]:
                return 1, "", "Config validation failed: models.providers.magnitude.models.0: unknown key compat"
            return 0, "dry-run ok", ""
        self.applied.append((key, value))
        return 0, f"applied {key}", ""

    def config_get(self, key, *, mask=True):
        assert key == "models.providers"
        return self.providers


@pytest.fixture
def server(monkeypatch):
    def install(**kwargs):
        fake = FakeServer(**kwargs)
        monkeypatch.setattr(cli, "ssh_run", fake.ssh_run)
        monkeypatch.setattr(cli, "openclaw_exec", fake.openclaw_exec)
        monkeypatch.setattr(cli, "config_get", fake.config_get)
        monkeypatch.setattr(cli, "ensure_configured", lambda: None)
        monkeypatch.delenv("MAGNITUDE_API_KEY", raising=False)
        monkeypatch.delenv("MAGNITUDE_OPENCLAW_BASE_URL", raising=False)
        return fake
    return install


def test_models_list_shows_unsynced_magnitude_models_first(server):
    server()
    models = cli.models_list()
    ids = [m["id"] for m in models]
    assert ids[0] == "magnitude/qwen4-35b-a3b:gguf:iq3"
    first = models[0]
    assert first["registered"] is False and first["cloud"] is False
    assert first["vision"] is True and first["contextWindow"] == 65536
    assert "ollama/qwen2.5:7b" in ids
    # no tools → sorted after every tool-capable model
    assert ids[-1] == "magnitude/qwen3.5-4b:gguf:q4"


def test_models_list_dedupes_synced_magnitude_models(server):
    server(providers={
        "magnitude": {"models": [{"id": "qwen4-35b-a3b:gguf:iq3", "compat": {"supportsTools": True}}]},
        "anthropic": {"models": [{"id": "claude-x"}]},
    })
    models = {m["id"]: m for m in cli.models_list()}
    assert list(models).count("magnitude/qwen4-35b-a3b:gguf:iq3") == 1
    synced = models["magnitude/qwen4-35b-a3b:gguf:iq3"]
    assert synced["registered"] is True and synced["cloud"] is False
    assert models["anthropic/claude-x"]["cloud"] is True


def test_models_list_survives_magnitude_not_installed(server):
    server(magnitude=None)
    ids = [m["id"] for m in cli.models_list()]
    assert ids == ["ollama/qwen2.5:7b"]


def test_sync_writes_extended_provider_with_key_from_server_file(server):
    fake = server()
    result = cli.magnitude_provider_sync()
    assert result["ok"] is True and result["schema"] == "extended"
    assert result["models"] == ["magnitude/qwen4-35b-a3b:gguf:iq3", "magnitude/qwen3.5-4b:gguf:q4"]
    assert KEY not in json.dumps(result)

    [(key, value)] = fake.applied
    assert key == "models.providers.magnitude"
    assert value["baseUrl"] == "http://192.168.219.117:10100/inference/v1"
    assert value["apiKey"] == KEY
    assert value["api"] == "openai-completions"
    big, small = value["models"]
    assert big["input"] == ["text", "image"] and big["maxTokens"] == 16384
    assert big["reasoning"] is True
    assert big["thinkingLevelMap"]["off"] == "none" and big["thinkingLevelMap"]["xhigh"] is None
    assert big["compat"]["supportsTools"] is True
    assert small["reasoning"] is False and small["maxTokens"] == 32768
    assert small["cost"] == {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}
    # staged batch file is private and the in-container copy is removed
    assert fake.staged.startswith("umask 077; ")
    assert any("rm -f /tmp/openclaw-batch.json" in c for c in fake.commands)


def test_sync_prefers_env_key_and_base_url(server, monkeypatch):
    fake = server(key_file="")
    monkeypatch.setenv("MAGNITUDE_API_KEY", "env-key-" + "c" * 24)
    monkeypatch.setenv("MAGNITUDE_OPENCLAW_BASE_URL", "http://host.docker.internal:10100/inference/v1/")
    cli.magnitude_provider_sync()
    value = fake.applied[0][1]
    assert value["apiKey"] == "env-key-" + "c" * 24
    assert value["baseUrl"] == "http://host.docker.internal:10100/inference/v1"


def test_sync_falls_back_to_minimal_schema(server):
    fake = server(reject_extended=True)
    result = cli.magnitude_provider_sync()
    assert result["schema"] == "minimal"
    value = fake.applied[0][1]
    assert "compat" not in value["models"][0] and "thinkingLevelMap" not in value["models"][0]
    assert len(fake.dry_runs) == 2


def test_sync_errors_are_explicit_and_keyless(server):
    server(magnitude=None)
    with pytest.raises(HTTPException) as exc:
        cli.magnitude_provider_sync()
    assert exc.value.status_code == 502

    server(magnitude={"object": "list", "data": []})
    with pytest.raises(HTTPException) as exc:
        cli.magnitude_provider_sync()
    assert exc.value.status_code == 409

    server(key_file="")
    with pytest.raises(HTTPException) as exc:
        cli.magnitude_provider_sync()
    assert exc.value.status_code == 503


def test_thinking_map_single_enabled_effort_maps_to_high():
    [entry] = local_llm.openclaw_provider_models([
        {"id": "m", "reasoning": {"supported_efforts": ["adaptive"]}},
    ])
    assert entry["thinkingLevelMap"]["medium"] == "adaptive"
    assert entry["thinkingLevelMap"]["off"] is None
    assert entry["reasoning"] is True


@pytest.mark.asyncio
async def test_local_llm_status_endpoint_never_500s(monkeypatch):
    from routers import admin_openclaw_console as console

    async def fake_status():
        return {"backends": ["magnitude", "ollama"], "magnitude": {"ok": False}, "ollama": {"ok": True}}

    def boom():
        raise OSError("ssh down")

    monkeypatch.setattr(console.local_llm, "status", fake_status)
    monkeypatch.setattr(console, "ensure_configured", lambda: None)
    monkeypatch.setattr(console.cli, "magnitude_models_remote", boom)
    out = await console.local_llm_status_endpoint(None)
    assert out["direct"]["ollama"]["ok"] is True
    assert out["viaSsh"] == {"ok": False, "models": [], "error": {"code": "ssh", "detail": "OSError"}}

    def not_configured():
        raise HTTPException(status_code=503, detail="OpenClaw SSH not configured")

    monkeypatch.setattr(console, "ensure_configured", not_configured)
    out = await console.local_llm_status_endpoint(None)
    assert out["viaSsh"]["error"]["detail"] == "OpenClaw SSH not configured"


def test_openclaw_cli_runs_as_gateway_user(monkeypatch):
    # Root-run config writes break the gateway's config watcher (EACCES).
    from services import openclaw_ssh

    seen = []
    monkeypatch.setattr(openclaw_ssh, "ssh_run", lambda cmd, timeout=20: (seen.append(cmd), (0, "", ""))[1])
    openclaw_ssh.openclaw_exec("config get gateway.port")

    assert seen == [f"docker exec -u node {openclaw_ssh.CONTAINER} openclaw config get gateway.port"]
