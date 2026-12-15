"""로컬 오픈소스 LLM 클라이언트 — twinverse-ai (192.168.219.117) 공용.

호출 순서 (LOCAL_LLM_BACKENDS, 기본 "magnitude,ollama"):
  1. Magnitude — OpenAI 호환 API (:10100/inference/v1). MoE 모델을 GPU·RAM·SSD 에
     나눠 올려 RTX 3090 한 장에서 Qwen4-35B-A3B 급을 돌린다. 네트워크 키 필수.
  2. Ollama   — 기존 엔진 (:11434). Magnitude 가 꺼져 있거나 실패하면 폴백.

호출하는 쪽(NPC 대화, 뉴스 분석 등)은 `chat()` 하나만 쓴다. 어느 엔진이 답했는지는
`ChatResult.engine` ("magnitude:<model>" / "ollama:<model>") 으로 남긴다.

환경변수 (값은 C:\\WORK\\infra-docs\\ai-shared-registry.md 가 SSOT):
  LOCAL_LLM_BACKENDS   magnitude,ollama  (순서대로 시도, 하나만 적으면 그것만 사용)
  MAGNITUDE_URL        http://192.168.219.117:10100
  MAGNITUDE_API_KEY    Magnitude 네트워크 키 (Orbitron 시크릿, 서버 안 127.0.0.1 호출은 불필요)
  MAGNITUDE_MODEL      qwen4-35b-a3b  (정확한 ID 또는 카탈로그 ID 접두어, auto = 첫 모델)
  MAGNITUDE_TIMEOUT    60
  OLLAMA_URL           http://192.168.219.117:11434
  OLLAMA_TIMEOUT       60

설정은 호출할 때마다 읽는다. .env 를 모듈 import 뒤에 읽는 CLI/테스트도 같은 값을 본다.
"""

from __future__ import annotations

import logging
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

import httpx

logger = logging.getLogger("twinverse.local_llm")

DEFAULT_MAGNITUDE_URL = "http://192.168.219.117:10100"
DEFAULT_OLLAMA_URL = "http://192.168.219.117:11434"
DEFAULT_MAGNITUDE_MODEL = "qwen4-35b-a3b"
KNOWN_BACKENDS = ("magnitude", "ollama")

_MODEL_CACHE_TTL = 60.0
_ERROR_MAX = 200
_EFFORT_ORDER = ("minimal", "low", "medium", "high", "xhigh", "max")
_THINK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL)

# base_url -> (fetched_at, models)
_model_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}


class BackendError(RuntimeError):
    """한 엔진의 실패. 메시지에는 상태 코드와 짧은 원인만 담는다 (프롬프트·응답 본문 금지)."""


class LocalLLMError(RuntimeError):
    """설정된 모든 로컬 엔진이 실패했다."""

    def __init__(self, failures: Sequence[tuple[str, str]]):
        self.failures = list(failures)
        detail = "; ".join(f"{name}: {reason}" for name, reason in self.failures) or "no backend configured"
        super().__init__(f"all local LLM backends failed ({detail})")


@dataclass(frozen=True)
class LocalLLMConfig:
    backends: tuple[str, ...] = ("magnitude", "ollama")
    magnitude_url: str = DEFAULT_MAGNITUDE_URL
    magnitude_api_key: str = field(default="", repr=False)
    magnitude_model: str = DEFAULT_MAGNITUDE_MODEL
    magnitude_timeout: float = 60.0
    ollama_url: str = DEFAULT_OLLAMA_URL
    ollama_timeout: float = 60.0

    @classmethod
    def from_env(cls) -> "LocalLLMConfig":
        raw_backends = os.getenv("LOCAL_LLM_BACKENDS", "magnitude,ollama")
        backends: list[str] = []
        for name in raw_backends.split(","):
            name = name.strip().lower()
            if name in KNOWN_BACKENDS and name not in backends:
                backends.append(name)
            elif name:
                logger.warning("LOCAL_LLM_BACKENDS: unknown backend %r ignored", name)
        return cls(
            backends=tuple(backends),
            magnitude_url=normalize_magnitude_url(os.getenv("MAGNITUDE_URL", "") or DEFAULT_MAGNITUDE_URL),
            magnitude_api_key=os.getenv("MAGNITUDE_API_KEY", "").strip(),
            magnitude_model=os.getenv("MAGNITUDE_MODEL", "").strip() or DEFAULT_MAGNITUDE_MODEL,
            magnitude_timeout=_env_float("MAGNITUDE_TIMEOUT", 60.0),
            ollama_url=(os.getenv("OLLAMA_URL", "") or DEFAULT_OLLAMA_URL).rstrip("/"),
            ollama_timeout=_env_float("OLLAMA_TIMEOUT", 60.0),
        )


@dataclass(frozen=True)
class ChatResult:
    text: str
    backend: str
    model: str
    finish_reason: Optional[str] = None

    @property
    def engine(self) -> str:
        return f"{self.backend}:{self.model}"


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        logger.warning("%s=%r is not a number; using %s", name, raw, default)
        return default
    return value if value > 0 else default


def normalize_magnitude_url(url: str) -> str:
    """서버 주소만 남긴다. 실수로 붙여 넣은 /inference/v1 같은 경로는 떼어 낸다."""
    url = url.strip().rstrip("/")
    for suffix in ("/inference/v1", "/inference/anthropic", "/inference", "/v1"):
        if url.endswith(suffix):
            url = url[: -len(suffix)]
            break
    return url


def clear_model_cache() -> None:
    _model_cache.clear()


def strip_reasoning(text: str) -> str:
    """응답 앞에 섞여 나온 <think>…</think> 블록을 걷어 낸다."""
    text = _THINK_RE.sub("", text)
    if text.lstrip().startswith("<think>"):
        # 닫히지 않은 추론 블록 = 답이 잘렸다. 추론 내용은 내보내지 않는다.
        return ""
    return text.strip()


def _short_error(response: httpx.Response) -> str:
    message = ""
    try:
        body = response.json()
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, dict):
                message = str(err.get("message") or "")
            elif isinstance(err, str):
                message = err
    except ValueError:
        pass
    reason = f"HTTP {response.status_code}"
    if message:
        reason += f": {message}"
    return reason[:_ERROR_MAX]


# ---------------------------------------------------------------------------
# Magnitude
# ---------------------------------------------------------------------------


def model_summary(model: dict[str, Any]) -> dict[str, Any]:
    """어드민 화면 / OpenClaw 프로바이더 설정용 요약."""
    reasoning = model.get("reasoning") if isinstance(model.get("reasoning"), dict) else None
    params = model.get("supported_parameters") or []
    modalities = (model.get("architecture") or {}).get("input_modalities") or ["text"]
    top = model.get("top_provider") or {}
    return {
        "id": model.get("id"),
        "name": model.get("name") or model.get("id"),
        "contextLength": model.get("context_length") or top.get("context_length"),
        "maxCompletionTokens": top.get("max_completion_tokens"),
        "vision": "image" in modalities,
        "tools": "tools" in params,
        "structuredOutput": "response_format" in params,
        "reasoning": bool(reasoning),
        "reasoningEfforts": (reasoning or {}).get("supported_efforts") or [],
        "reasoningMandatory": bool((reasoning or {}).get("mandatory")),
    }


# Magnitude 자체 OpenClaw 커넥터(harness-connections/connectors/openclaw.ts)와 같은 모양.
_OPENCLAW_THINKING_CONTROLS = ("off", "minimal", "low", "medium", "high", "xhigh", "max")
_OPENCLAW_MAX_OUTPUT_TOKENS = 32_768
DEFAULT_OPENCLAW_BASE_URL = "http://192.168.219.117:10100/inference/v1"


def _openclaw_thinking_map(efforts: list[str]) -> dict[str, Optional[str]]:
    supported = set(efforts)
    mapping: dict[str, Optional[str]] = {}
    for control in _OPENCLAW_THINKING_CONTROLS:
        if control == "off":
            mapping[control] = "none" if "none" in supported else None
        elif control in supported:
            mapping[control] = control
        elif control == "medium" and "adaptive" in supported:
            mapping[control] = "adaptive"
        else:
            mapping[control] = None
    enabled = [e for e in efforts if e != "none"]
    if len(enabled) == 1 and enabled[0] not in mapping.values():
        mapping["high"] = enabled[0]
    return mapping


def openclaw_provider_models(models: list[dict[str, Any]], *, extended: bool = True) -> list[dict[str, Any]]:
    """`/inference/v1/models` 응답 → OpenClaw `models.providers.magnitude.models[]`.

    extended=False 는 구버전 게이트웨이 스키마용 최소 필드만 만든다.
    """
    out: list[dict[str, Any]] = []
    for raw in models:
        summary = model_summary(raw)
        if not summary["id"]:
            continue
        efforts = [str(e) for e in summary["reasoningEfforts"]]
        reasoning = any(e != "none" for e in efforts)
        context = int(summary["contextLength"] or 32_768)
        max_tokens = int(summary["maxCompletionTokens"] or min(context, _OPENCLAW_MAX_OUTPUT_TOKENS))
        entry: dict[str, Any] = {
            "id": summary["id"],
            "name": summary["name"],
            "reasoning": reasoning,
            "input": ["text", "image"] if summary["vision"] else ["text"],
            "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
            "contextWindow": context,
            "maxTokens": max_tokens,
        }
        if extended:
            entry["thinkingLevelMap"] = _openclaw_thinking_map(efforts)
            entry["compat"] = {
                "supportsReasoningEffort": reasoning,
                "supportsTools": summary["tools"],
                "supportedReasoningEfforts": efforts,
            }
        out.append(entry)
    return out


def openclaw_provider_config(
    models: list[dict[str, Any]],
    *,
    base_url: str,
    api_key: str,
    extended: bool = True,
) -> dict[str, Any]:
    """OpenClaw 게이트웨이용 `models.providers.magnitude` 값. 키 값은 로그에 남기지 말 것."""
    return {
        "baseUrl": normalize_magnitude_url(base_url) + "/inference/v1",
        "apiKey": api_key,
        "api": "openai-completions",
        "models": openclaw_provider_models(models, extended=extended),
    }


def catalog_name(model: dict[str, Any]) -> str:
    """Magnitude 표시 이름을 카탈로그 ID 형태로: "Qwen4 35B-A3B (IQ2)" → "qwen4-35b-a3b".

    카탈로그 ID 로 내려받은 모델도 Magnitude 는 파일 경로(hf:<repo>/<file>.gguf)를
    모델 ID 로 등록하므로, ID 접두어만으로는 찾지 못한다.
    """
    name = model.get("name")
    if not isinstance(name, str):
        return ""
    return "-".join(re.sub(r"\([^)]*\)", " ", name).lower().split())


def _reasoning_effort(model: dict[str, Any], wanted: Optional[str]) -> Optional[str]:
    reasoning = model.get("reasoning")
    if wanted is None or not isinstance(reasoning, dict):
        return None
    efforts = reasoning.get("supported_efforts") or []
    if wanted in efforts:
        return wanted
    if wanted == "none":
        # 끌 수 없는 모델: 가장 가벼운 단계로 돌린다.
        for effort in _EFFORT_ORDER:
            if effort in efforts:
                return effort
    return None


class MagnitudeClient:
    def __init__(
        self,
        base_url: str,
        api_key: str = "",
        *,
        timeout: float = 60.0,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.base_url = normalize_magnitude_url(base_url)
        self._api_key = api_key
        self._timeout = timeout
        self._transport = transport

    def _client(self, timeout: Optional[float] = None) -> httpx.AsyncClient:
        headers = {"Authorization": f"Bearer {self._api_key}"} if self._api_key else {}
        return httpx.AsyncClient(
            base_url=self.base_url,
            headers=headers,
            timeout=httpx.Timeout(timeout or self._timeout, connect=3.0),
            transport=self._transport,
        )

    async def health(self) -> bool:
        try:
            async with self._client(5.0) as client:
                response = await client.get("/health")
            return response.status_code == 200
        except httpx.HTTPError:
            return False

    async def list_models(self, *, refresh: bool = False) -> list[dict[str, Any]]:
        cached = _model_cache.get(self.base_url)
        if cached and not refresh and time.monotonic() - cached[0] < _MODEL_CACHE_TTL:
            return cached[1]
        try:
            async with self._client(10.0) as client:
                response = await client.get("/inference/v1/models")
        except httpx.HTTPError as exc:
            raise BackendError(f"unreachable ({type(exc).__name__})") from None
        if response.status_code != 200:
            raise BackendError(f"model list failed, {_short_error(response)}")
        try:
            data = response.json().get("data", [])
        except (ValueError, AttributeError):
            raise BackendError("model list is not JSON") from None
        models = [m for m in data if isinstance(m, dict) and isinstance(m.get("id"), str)]
        _model_cache[self.base_url] = (time.monotonic(), models)
        return models

    async def resolve_model(self, requested: str) -> dict[str, Any]:
        """정확한 ID → 카탈로그 접두어("qwen4-35b-a3b" → "qwen4-35b-a3b:gguf:iq3") 순으로 찾는다."""
        requested = (requested or "").strip()
        for refresh in (False, True):
            models = await self.list_models(refresh=refresh)
            if not models:
                continue
            if requested in ("", "auto"):
                return models[0]
            for model in models:
                if model["id"] == requested:
                    return model
            for model in models:
                if model["id"].startswith(requested + ":"):
                    return model
            for model in models:
                if catalog_name(model) == requested.lower():
                    return model
        available = ", ".join(m["id"] for m in (await self.list_models())[:5]) or "none"
        raise BackendError(f"model {requested or 'auto'!r} not available (have: {available})")

    async def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str,
        max_tokens: int = 512,
        temperature: Optional[float] = None,
        json_mode: bool = False,
        json_schema: Optional[dict[str, Any]] = None,
        schema_name: str = "response",
        reasoning: Optional[str] = "none",
        timeout: Optional[float] = None,
    ) -> ChatResult:
        meta = await self.resolve_model(model)
        params = meta.get("supported_parameters") or []
        body: dict[str, Any] = {"model": meta["id"], "messages": messages, "max_tokens": max_tokens, "stream": False}
        if temperature is not None:
            body["temperature"] = temperature
        if "response_format" in params:
            if json_schema is not None:
                body["response_format"] = {
                    "type": "json_schema",
                    "json_schema": {"name": schema_name, "schema": json_schema, "strict": True},
                }
            elif json_mode:
                body["response_format"] = {"type": "json_object"}
        effort = _reasoning_effort(meta, reasoning)
        if effort is not None:
            body["reasoning_effort"] = effort

        try:
            async with self._client(timeout) as client:
                response = await client.post("/inference/v1/chat/completions", json=body)
                if response.status_code == 400 and "reasoning_effort" in body and "reasoning" in response.text.lower():
                    # 모델의 추론 설정이 바뀐 경우: 기본값으로 한 번 더 시도한다.
                    body.pop("reasoning_effort")
                    response = await client.post("/inference/v1/chat/completions", json=body)
        except httpx.TimeoutException:
            raise BackendError("timed out") from None
        except httpx.HTTPError as exc:
            raise BackendError(f"unreachable ({type(exc).__name__})") from None
        if response.status_code != 200:
            if response.status_code == 404:
                clear_model_cache()
            raise BackendError(_short_error(response))
        try:
            choice = response.json()["choices"][0]
            message = choice["message"]
        except (ValueError, KeyError, IndexError, TypeError):
            raise BackendError("malformed completion") from None
        content = message.get("content")
        if not isinstance(content, str):
            raise BackendError("completion has no text content")
        text = strip_reasoning(content)
        if not text:
            raise BackendError(f"empty completion (finish_reason={choice.get('finish_reason')})")
        return ChatResult(text=text, backend="magnitude", model=meta["id"], finish_reason=choice.get("finish_reason"))


# ---------------------------------------------------------------------------
# Ollama (legacy fallback)
# ---------------------------------------------------------------------------


class OllamaClient:
    def __init__(
        self,
        base_url: str,
        *,
        timeout: float = 60.0,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._transport = transport

    def _client(self, timeout: Optional[float] = None) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self.base_url,
            timeout=httpx.Timeout(timeout or self._timeout, connect=3.0),
            transport=self._transport,
        )

    async def list_models(self) -> list[str]:
        try:
            async with self._client(5.0) as client:
                response = await client.get("/api/tags")
        except httpx.HTTPError as exc:
            raise BackendError(f"unreachable ({type(exc).__name__})") from None
        if response.status_code != 200:
            raise BackendError(_short_error(response))
        try:
            entries = response.json().get("models", [])
        except (ValueError, AttributeError):
            raise BackendError("model list is not JSON") from None
        names = []
        for model in entries:
            if isinstance(model, dict) and isinstance(model.get("name"), str):
                names.append(model["name"])
        return names

    async def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str,
        max_tokens: int = 512,
        temperature: Optional[float] = None,
        json_mode: bool = False,
        json_schema: Optional[dict[str, Any]] = None,
        num_ctx: Optional[int] = None,
        timeout: Optional[float] = None,
        think: Optional[bool] = None,
    ) -> ChatResult:
        options: dict[str, Any] = {"num_predict": max_tokens}
        if temperature is not None:
            options["temperature"] = temperature
        if num_ctx:
            options["num_ctx"] = num_ctx
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": False, "options": options}
        if think is not None:
            # qwen3.5 같은 추론 모델은 기본으로 thinking 을 켠다. 꺼야 수 초 안에 답한다.
            body["think"] = think
        if json_schema is not None:
            body["format"] = json_schema
        elif json_mode:
            body["format"] = "json"
        try:
            async with self._client(timeout) as client:
                response = await client.post("/api/chat", json=body)
        except httpx.TimeoutException:
            raise BackendError("timed out") from None
        except httpx.HTTPError as exc:
            raise BackendError(f"unreachable ({type(exc).__name__})") from None
        if response.status_code != 200:
            raise BackendError(_short_error(response))
        try:
            content = response.json()["message"]["content"]
        except (ValueError, KeyError, TypeError):
            raise BackendError("malformed completion") from None
        if not isinstance(content, str):
            raise BackendError("completion has no text content")
        text = strip_reasoning(content)
        if not text:
            raise BackendError("empty completion")
        return ChatResult(text=text, backend="ollama", model=model)


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


async def chat(
    messages: list[dict[str, Any]],
    *,
    magnitude_model: Optional[str] = None,
    ollama_model: Optional[str] = None,
    max_tokens: int = 512,
    temperature: Optional[float] = None,
    json_mode: bool = False,
    json_schema: Optional[dict[str, Any]] = None,
    schema_name: str = "response",
    reasoning: Optional[str] = "none",
    num_ctx: Optional[int] = None,
    timeout: Optional[float] = None,
    config: Optional[LocalLLMConfig] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> ChatResult:
    """설정된 순서대로 로컬 엔진에 물어 첫 성공 응답을 돌려준다.

    magnitude_model: 이 기능 전용 모델 (없으면 MAGNITUDE_MODEL)
    ollama_model:    폴백용 Ollama 모델 (없으면 Ollama 단계를 건너뛴다)
    reasoning:       "none" 이면 추론(thinking)을 끄고 바로 답한다. None 이면 모델 기본값.
    모든 엔진이 실패하면 LocalLLMError.
    """
    cfg = config or LocalLLMConfig.from_env()
    failures: list[tuple[str, str]] = []
    for backend in cfg.backends:
        try:
            if backend == "magnitude":
                client = MagnitudeClient(
                    cfg.magnitude_url, cfg.magnitude_api_key, timeout=cfg.magnitude_timeout, transport=transport
                )
                return await client.chat(
                    messages,
                    model=magnitude_model or cfg.magnitude_model,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    json_mode=json_mode,
                    json_schema=json_schema,
                    schema_name=schema_name,
                    reasoning=reasoning,
                    timeout=timeout,
                )
            if backend == "ollama":
                if not ollama_model:
                    failures.append(("ollama", "no model configured"))
                    continue
                client_o = OllamaClient(cfg.ollama_url, timeout=cfg.ollama_timeout, transport=transport)
                return await client_o.chat(
                    messages,
                    model=ollama_model,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    json_mode=json_mode,
                    json_schema=json_schema,
                    num_ctx=num_ctx,
                    timeout=timeout,
                    think=False if reasoning == "none" else None,
                )
        except BackendError as exc:
            logger.warning("local LLM backend %s failed: %s", backend, exc)
            failures.append((backend, str(exc)))
    raise LocalLLMError(failures)


async def status(
    config: Optional[LocalLLMConfig] = None,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> dict[str, Any]:
    """어드민 화면용 상태 요약. 키 값은 절대 내보내지 않는다."""
    cfg = config or LocalLLMConfig.from_env()
    magnitude: dict[str, Any] = {
        "url": cfg.magnitude_url,
        "apiKeyConfigured": bool(cfg.magnitude_api_key),
        "configuredModel": cfg.magnitude_model,
        "ok": False,
        "models": [],
        "resolvedModel": None,
        "error": None,
    }
    client = MagnitudeClient(cfg.magnitude_url, cfg.magnitude_api_key, timeout=10.0, transport=transport)
    try:
        models = await client.list_models(refresh=True)
        magnitude["models"] = [model_summary(m) for m in models]
        magnitude["ok"] = True
        try:
            magnitude["resolvedModel"] = (await client.resolve_model(cfg.magnitude_model))["id"]
        except BackendError as exc:
            magnitude["error"] = str(exc)
    except BackendError as exc:
        magnitude["error"] = str(exc)

    ollama: dict[str, Any] = {"url": cfg.ollama_url, "ok": False, "models": [], "error": None}
    try:
        ollama["models"] = await OllamaClient(cfg.ollama_url, transport=transport).list_models()
        ollama["ok"] = True
    except BackendError as exc:
        ollama["error"] = str(exc)

    return {"backends": list(cfg.backends), "magnitude": magnitude, "ollama": ollama}
