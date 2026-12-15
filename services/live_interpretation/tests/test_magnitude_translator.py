from __future__ import annotations

import json
from dataclasses import replace

import httpx
import pytest

from app.config import Settings
from app.interfaces import DependencyError, DependencyProtocolError
from app.translator import (
    FailoverTranslator,
    MagnitudeTranslator,
    OllamaTranslator,
    build_translator,
)

MODELS = [
    {
        "id": "qwen4-35b-a3b:gguf:iq3",
        "supported_parameters": ["tools", "response_format", "reasoning_effort"],
        "reasoning": {"supported_efforts": ["none", "low", "high"]},
    },
    {"id": "qwen3.5-4b:gguf:q4", "supported_parameters": []},
]


def _transport(
    *,
    content: object = None,
    status_code: int = 200,
    observed: list[dict[str, object]] | None = None,
    models: list[dict[str, object]] = MODELS,
    choice: dict[str, object] | None = None,
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/inference/v1/models":
            return httpx.Response(200, json={"object": "list", "data": models})
        assert request.url.path == "/inference/v1/chat/completions"
        body = json.loads(request.content)
        assert body["stream"] is False
        assert "tools" not in body
        if observed is not None:
            observed.append(body)
        payload = choice or {
            "index": 0,
            "finish_reason": "stop",
            "message": {"role": "assistant", "content": content},
        }
        return httpx.Response(status_code, json={"choices": [payload]})

    return httpx.MockTransport(handler)


async def _translate(settings: Settings, transport: httpx.MockTransport, **kwargs):  # type: ignore[no-untyped-def]
    async with httpx.AsyncClient(base_url="http://mag.invalid", transport=transport) as client:
        translator = MagnitudeTranslator(settings, client=client)
        await translator.start()
        return await translator.translate(
            kwargs.get("text", "안녕하세요"), "ko", kwargs.get("targets", ["ja", "en"])
        )


@pytest.mark.asyncio
async def test_magnitude_resolves_catalog_id_and_constrains_output(settings: Settings) -> None:
    observed: list[dict[str, object]] = []
    content = json.dumps({"translations": {"ja": "こんにちは", "en": "Hello"}})
    result = await _translate(settings, _transport(content=content, observed=observed))

    assert result == {"ja": "こんにちは", "en": "Hello"}
    [body] = observed
    assert body["model"] == "qwen4-35b-a3b:gguf:iq3"
    assert body["temperature"] == 0
    assert body["reasoning_effort"] == "none"
    response_format = body["response_format"]
    assert isinstance(response_format, dict)
    assert response_format["type"] == "json_schema"
    schema = response_format["json_schema"]["schema"]
    assert schema["properties"]["translations"]["required"] == ["ja", "en"]
    assert schema["additionalProperties"] is False
    user = body["messages"][1]["content"]
    assert json.loads(user)["transcript"] == "안녕하세요"


@pytest.mark.asyncio
async def test_magnitude_strips_leading_think_block(settings: Settings) -> None:
    content = "<think>plan</think>" + json.dumps({"translations": {"en": "Hi"}})
    assert await _translate(settings, _transport(content=content), targets=["en"]) == {"en": "Hi"}


@pytest.mark.asyncio
async def test_magnitude_start_fails_closed(settings: Settings) -> None:
    missing = replace(settings, magnitude_model="gemma-4-12b-it-qat")
    with pytest.raises(DependencyError, match="unavailable"):
        await _translate(missing, _transport(content="{}"))

    no_structured = replace(settings, magnitude_model="qwen3.5-4b")
    with pytest.raises(DependencyError, match="structured output"):
        await _translate(no_structured, _transport(content="{}"))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "choice",
    [
        {"finish_reason": "length", "message": {"content": '{"translations":{"en":"Hi"}}'}},
        {"finish_reason": "stop", "message": {"content": None, "tool_calls": [{"id": "x"}]}},
        {"finish_reason": "stop", "message": {"content": '{"translations":{"en":"Hi","ja":"x"}}'}},
        {"finish_reason": "stop", "message": {"content": '{"en":"Hi"}'}},
    ],
)
async def test_magnitude_rejects_out_of_contract_responses(
    settings: Settings, choice: dict[str, object]
) -> None:
    with pytest.raises(DependencyProtocolError):
        await _translate(settings, _transport(choice=choice), targets=["en"])


@pytest.mark.asyncio
async def test_magnitude_upstream_failure_is_sanitized(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    content = json.dumps({"translations": {"en": "private translated value"}})
    with pytest.raises(DependencyError) as excinfo:
        await _translate(
            settings,
            _transport(content=content, status_code=500),
            text="private transcript",
            targets=["en"],
        )
    assert not isinstance(excinfo.value, DependencyProtocolError)
    assert "private transcript" not in caplog.text
    assert "private translated value" not in caplog.text


def test_magnitude_api_key_is_sent_only_when_configured(settings: Settings) -> None:
    keyed = MagnitudeTranslator(replace(settings, magnitude_api_key="k" * 40))
    assert keyed._client.headers["Authorization"] == "Bearer " + "k" * 40
    anonymous = MagnitudeTranslator(settings)
    assert "Authorization" not in anonymous._client.headers
    assert "k" * 40 not in repr(replace(settings, magnitude_api_key="k" * 40))


class _Fake:
    def __init__(self, name: str, *, start_failures: int = 0, fail_translate: bool = False) -> None:
        self.name = name
        self.start_failures = start_failures
        self.fail_translate = fail_translate
        self.starts = 0
        self.closed = False

    async def start(self) -> None:
        self.starts += 1
        if self.start_failures:
            self.start_failures -= 1
            raise DependencyError("down")

    async def close(self) -> None:
        self.closed = True

    async def translate(self, text, source_language, target_languages):  # type: ignore[no-untyped-def]
        if self.fail_translate:
            raise DependencyError("translation failed")
        return {target: f"{self.name}:{text}" for target in target_languages}


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.mark.asyncio
async def test_failover_prefers_primary_and_falls_back_per_request() -> None:
    primary, secondary = _Fake("mag"), _Fake("ollama")
    translator = FailoverTranslator(primary, secondary)
    await translator.start()
    assert translator.active_engine == "primary"
    assert await translator.translate("hi", "ko", ["en"]) == {"en": "mag:hi"}

    primary.fail_translate = True
    assert await translator.translate("hi", "ko", ["en"]) == {"en": "ollama:hi"}

    await translator.close()
    assert primary.closed and secondary.closed


@pytest.mark.asyncio
async def test_failover_retries_late_primary_with_cooldown() -> None:
    clock = _Clock()
    primary, secondary = _Fake("mag", start_failures=2), _Fake("ollama")
    translator = FailoverTranslator(primary, secondary, retry_seconds=60, clock=clock)
    await translator.start()
    assert translator.active_engine == "secondary"

    assert await translator.translate("a", "ko", ["en"]) == {"en": "ollama:a"}
    assert primary.starts == 1  # still cooling down

    clock.now = 61
    assert await translator.translate("b", "ko", ["en"]) == {"en": "ollama:b"}
    assert primary.starts == 2  # retried, failed again

    clock.now = 200
    assert await translator.translate("c", "ko", ["en"]) == {"en": "mag:c"}
    assert translator.active_engine == "primary"


@pytest.mark.asyncio
async def test_failover_needs_at_least_one_engine() -> None:
    translator = FailoverTranslator(_Fake("mag", start_failures=1), _Fake("ollama", start_failures=1))
    with pytest.raises(DependencyError):
        await translator.start()


@pytest.mark.asyncio
async def test_failover_without_secondary_propagates_primary_error() -> None:
    primary = _Fake("mag", fail_translate=True)
    translator = FailoverTranslator(primary, _Fake("ollama", start_failures=1))
    await translator.start()
    with pytest.raises(DependencyError):
        await translator.translate("hi", "ko", ["en"])


def test_build_translator_follows_backend_setting(settings: Settings) -> None:
    assert isinstance(build_translator(settings), FailoverTranslator)
    assert isinstance(build_translator(replace(settings, translation_backend="magnitude")), MagnitudeTranslator)
    assert isinstance(build_translator(replace(settings, translation_backend="ollama")), OllamaTranslator)


def test_translation_backend_setting_is_validated(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(ValueError, match="TRANSLATION_BACKEND"):
        replace(settings, translation_backend="vllm").validate()
    with pytest.raises(ValueError, match="MAGNITUDE_URL"):
        replace(settings, magnitude_url="ftp://x").validate()
    replace(settings, translation_backend="ollama", magnitude_url="ftp://x").validate()

    monkeypatch.setenv("INTERPRETATION_SERVICE_TOKEN", "test-token-0123456789-abcdefghijklmnop")
    monkeypatch.setenv("INTERPRETATION_TRANSLATION_BACKEND", " Magnitude ")
    monkeypatch.setenv("MAGNITUDE_URL", "http://127.0.0.1:10100/")
    configured = Settings.from_env()
    assert configured.translation_backend == "magnitude"
    assert configured.magnitude_url == "http://127.0.0.1:10100"
    configured.validate()


@pytest.mark.asyncio
async def test_magnitude_resolves_file_path_id_by_display_name(settings: Settings) -> None:
    # Magnitude 0.3.31 registers `magnitude models pull qwen4-35b-a3b` under the
    # file path, so only the display name ties it back to the catalog id.
    hf_id = "hf:ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/Qwen4-35B-A3B-GSQ-RCO-IQ2_S-00001-of-00002.gguf"
    models = [{**MODELS[0], "id": hf_id, "name": "Qwen4 35B-A3B (IQ2)"}, MODELS[1]]
    observed: list[dict[str, object]] = []
    content = json.dumps({"translations": {"ja": "こんにちは", "en": "Hello"}})
    await _translate(settings, _transport(content=content, observed=observed, models=models))

    [body] = observed
    assert body["model"] == hf_id
