"""services.local_llm — Magnitude 우선, Ollama 폴백 클라이언트."""

import asyncio
import json

import httpx
import pytest

from services import local_llm
from services.local_llm import LocalLLMConfig, LocalLLMError

MAG = "http://mag.test:10100"
OLL = "http://ollama.test:11434"
KEY = "mag-" + "a" * 64


def _model(model_id="qwen4-35b-a3b:gguf:iq3", *, efforts=("none", "high"), mandatory=False, structured=True):
    params = ["max_tokens", "tools", "tool_choice"]
    if structured:
        params += ["structured_outputs", "response_format"]
    model = {
        "id": model_id,
        "object": "model",
        "context_length": 65536,
        "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
        "supported_parameters": params,
        "top_provider": {"context_length": 65536, "max_completion_tokens": 16384},
    }
    if efforts is not None:
        model["supported_parameters"] += ["reasoning", "reasoning_effort"]
        model["reasoning"] = {
            "supported_efforts": list(efforts),
            "default_effort": "high",
            "default_enabled": True,
            "mandatory": mandatory,
        }
    return model


class Fake:
    """Magnitude + Ollama 를 흉내 내는 MockTransport."""

    def __init__(self, *, models=None, mag_down=False, completion="안녕하세요", reject_reasoning=False):
        self.models = [_model()] if models is None else models
        self.mag_down = mag_down
        self.completion = completion
        self.reject_reasoning = reject_reasoning
        self.requests: list[tuple[str, str, dict, dict]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        self.requests.append((request.url.host, request.url.path, body, dict(request.headers)))
        if request.url.host == "mag.test":
            if self.mag_down:
                raise httpx.ConnectError("refused", request=request)
            if request.url.path == "/health":
                return httpx.Response(200, json={"ok": True})
            if request.url.path == "/inference/v1/models":
                return httpx.Response(200, json={"object": "list", "data": self.models})
            if request.url.path == "/inference/v1/chat/completions":
                if self.reject_reasoning and "reasoning_effort" in body:
                    return httpx.Response(400, json={"error": {"message": "reasoning effort none is unsupported"}})
                return httpx.Response(
                    200,
                    json={"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": self.completion}}]},
                )
        if request.url.host == "ollama.test":
            if request.url.path == "/api/tags":
                return httpx.Response(200, json={"models": [{"name": "gemma3:12b"}]})
            if request.url.path == "/api/chat":
                return httpx.Response(200, json={"message": {"role": "assistant", "content": "ollama 답변"}, "done": True})
        return httpx.Response(404, json={"error": "not found"})

    def bodies(self, path):
        return [body for _, p, body, _ in self.requests if p == path]


@pytest.fixture(autouse=True)
def _fresh_cache():
    local_llm.clear_model_cache()
    yield
    local_llm.clear_model_cache()


def _cfg(**overrides):
    base = dict(magnitude_url=MAG, magnitude_api_key=KEY, ollama_url=OLL)
    base.update(overrides)
    return LocalLLMConfig(**base)


def _chat(fake, **kwargs):
    kwargs.setdefault("config", _cfg())
    return asyncio.run(
        local_llm.chat([{"role": "user", "content": "hi"}], transport=httpx.MockTransport(fake), **kwargs)
    )


def test_magnitude_resolves_catalog_prefix_and_disables_reasoning():
    fake = Fake()
    result = _chat(fake, ollama_model="gemma3:12b", max_tokens=64, temperature=0.2)

    assert result.text == "안녕하세요"
    assert result.engine == "magnitude:qwen4-35b-a3b:gguf:iq3"
    (body,) = fake.bodies("/inference/v1/chat/completions")
    assert body["model"] == "qwen4-35b-a3b:gguf:iq3"
    assert body["reasoning_effort"] == "none"
    assert body["max_tokens"] == 64
    assert body["temperature"] == 0.2
    assert "response_format" not in body
    headers = [h for host, _, _, h in fake.requests if host == "mag.test"]
    assert all(h["authorization"] == f"Bearer {KEY}" for h in headers)
    assert not fake.bodies("/api/chat"), "Ollama must not be called when Magnitude answers"



def test_magnitude_resolves_file_path_id_by_display_name():
    # Magnitude 0.3.31 registers `magnitude models pull qwen4-35b-a3b` under the
    # file path, so only the display name ties it back to the catalog id.
    hf_id = "hf:ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/Qwen4-35B-A3B-GSQ-RCO-IQ2_S-00001-of-00002.gguf"
    fake = Fake(models=[{**_model(hf_id), "name": "Qwen4 35B-A3B (IQ2)"}])
    result = _chat(fake, magnitude_model="qwen4-35b-a3b")

    assert result.engine == f"magnitude:{hf_id}"
    (body,) = fake.bodies("/inference/v1/chat/completions")
    assert body["model"] == hf_id


def test_ollama_request_turns_thinking_off_when_reasoning_is_none():
    fake = Fake(models=[])
    _chat(fake, ollama_model="gemma3:12b", magnitude_model="missing-model")

    (body,) = fake.bodies("/api/chat")
    assert body["think"] is False

def test_json_schema_uses_constrained_response_format():
    fake = Fake(completion='{"ok": true}')
    schema = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}
    _chat(fake, json_schema=schema, schema_name="check")

    (body,) = fake.bodies("/inference/v1/chat/completions")
    assert body["response_format"] == {
        "type": "json_schema",
        "json_schema": {"name": "check", "schema": schema, "strict": True},
    }


def test_json_mode_and_no_structured_output_support():
    fake = Fake(models=[_model(structured=False)])
    _chat(fake, json_mode=True)
    (body,) = fake.bodies("/inference/v1/chat/completions")
    assert "response_format" not in body

    local_llm.clear_model_cache()
    fake2 = Fake()
    _chat(fake2, json_mode=True)
    (body2,) = fake2.bodies("/inference/v1/chat/completions")
    assert body2["response_format"] == {"type": "json_object"}


def test_mandatory_reasoning_uses_lightest_effort_and_plain_model_sends_none():
    fake = Fake(models=[_model(efforts=("low", "high"), mandatory=True)])
    _chat(fake)
    assert fake.bodies("/inference/v1/chat/completions")[0]["reasoning_effort"] == "low"

    local_llm.clear_model_cache()
    fake2 = Fake(models=[_model(efforts=None)])
    _chat(fake2)
    assert "reasoning_effort" not in fake2.bodies("/inference/v1/chat/completions")[0]


def test_reasoning_rejection_retries_once_without_effort():
    fake = Fake(reject_reasoning=True)
    result = _chat(fake)
    bodies = fake.bodies("/inference/v1/chat/completions")
    assert len(bodies) == 2
    assert "reasoning_effort" in bodies[0]
    assert "reasoning_effort" not in bodies[1]
    assert result.backend == "magnitude"


def test_falls_back_to_ollama_when_magnitude_is_down():
    fake = Fake(mag_down=True)
    result = _chat(fake, ollama_model="gemma3:12b", json_mode=True, num_ctx=16384, max_tokens=99)

    assert result.engine == "ollama:gemma3:12b"
    assert result.text == "ollama 답변"
    (body,) = fake.bodies("/api/chat")
    assert body["model"] == "gemma3:12b"
    assert body["format"] == "json"
    assert body["stream"] is False
    assert body["options"] == {"num_predict": 99, "num_ctx": 16384}


def test_missing_model_falls_back_and_reports_available_ids():
    fake = Fake()
    result = _chat(fake, magnitude_model="does-not-exist", ollama_model="gemma3:12b")
    assert result.backend == "ollama"

    with pytest.raises(LocalLLMError) as caught:
        _chat(Fake(), magnitude_model="does-not-exist")
    message = str(caught.value)
    assert "qwen4-35b-a3b:gguf:iq3" in message
    assert "ollama: no model configured" in message


def test_all_backends_failing_raises_without_leaking_prompt():
    fake = Fake(mag_down=True)
    with pytest.raises(LocalLLMError) as caught:
        asyncio.run(
            local_llm.chat(
                [{"role": "user", "content": "private meeting text"}],
                config=_cfg(backends=("magnitude",)),
                transport=httpx.MockTransport(fake),
            )
        )
    assert "private meeting text" not in str(caught.value)
    assert caught.value.failures[0][0] == "magnitude"


def test_think_blocks_are_stripped():
    assert local_llm.strip_reasoning("<think>숨은 추론</think>\n답변") == "답변"
    assert local_llm.strip_reasoning("<think>잘린 추론") == ""
    fake = Fake(completion="<think>abc</think>최종")
    assert _chat(fake).text == "최종"


def test_config_from_env(monkeypatch):
    monkeypatch.setenv("LOCAL_LLM_BACKENDS", " Ollama , bogus, magnitude, ollama ")
    monkeypatch.setenv("MAGNITUDE_URL", "http://10.0.0.5:10100/inference/v1/")
    monkeypatch.setenv("MAGNITUDE_API_KEY", " secret-key ")
    monkeypatch.setenv("MAGNITUDE_MODEL", "")
    monkeypatch.setenv("MAGNITUDE_TIMEOUT", "not-a-number")
    cfg = LocalLLMConfig.from_env()
    assert cfg.backends == ("ollama", "magnitude")
    assert cfg.magnitude_url == "http://10.0.0.5:10100"
    assert cfg.magnitude_api_key == "secret-key"
    assert cfg.magnitude_model == "qwen4-35b-a3b"
    assert cfg.magnitude_timeout == 60.0
    assert "secret-key" not in repr(cfg)


def test_status_summarizes_models_without_exposing_key():
    fake = Fake()
    report = asyncio.run(local_llm.status(_cfg(), transport=httpx.MockTransport(fake)))

    assert report["magnitude"]["ok"] is True
    assert report["magnitude"]["apiKeyConfigured"] is True
    assert report["magnitude"]["resolvedModel"] == "qwen4-35b-a3b:gguf:iq3"
    (summary,) = report["magnitude"]["models"]
    assert summary["vision"] is True and summary["structuredOutput"] is True
    assert summary["reasoningEfforts"] == ["none", "high"]
    assert report["ollama"] == {"url": OLL, "ok": True, "models": ["gemma3:12b"], "error": None}
    assert KEY not in json.dumps(report)


def test_status_reports_unreachable_magnitude():
    report = asyncio.run(local_llm.status(_cfg(), transport=httpx.MockTransport(Fake(mag_down=True))))
    assert report["magnitude"]["ok"] is False
    assert "unreachable" in report["magnitude"]["error"]
