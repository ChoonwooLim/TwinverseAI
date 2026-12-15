"""NPC 대화 / 뉴스 분석이 services.local_llm 을 통해 Magnitude → Ollama → 클라우드 순으로 동작하는지."""

import asyncio
import json

import pytest

from services import local_llm
from services.news_crawler import llm as news_llm
from services.news_crawler.types import RawItem

ITEM = RawItem(
    source="test",
    source_url="https://github.com/anthropics/claude-code/releases/tag/v9.9.9",
    title_raw="v9.9.9",
    content_raw="New /ultraplan mode.",
)

GOOD = {
    "is_relevant": True,
    "category": "mode",
    "title_ko": "새 모드",
    "summary_ko": "요약",
    "content_md": "본문",
    "apply_action": {"type": "info_only"},
    "confidence": 0.93,
}


def _fake_chat(result_text=None, *, error=None, calls=None):
    async def fake(messages, **kwargs):
        if calls is not None:
            calls.append(kwargs)
        if error is not None:
            raise error
        return local_llm.ChatResult(text=result_text, backend="magnitude", model="qwen4-35b-a3b:gguf:iq3")

    return fake


def test_news_tier1_uses_magnitude_json_mode(monkeypatch):
    calls = []
    monkeypatch.setattr(news_llm.local_llm, "chat", _fake_chat(json.dumps(GOOD, ensure_ascii=False), calls=calls))

    async def no_openclaw(prompt):
        raise AssertionError("OpenClaw must not be called on a confident tier-1 answer")

    monkeypatch.setattr(news_llm, "_call_openclaw", no_openclaw)
    result = asyncio.run(news_llm.analyze_item(ITEM))

    assert result.llm_engine == "magnitude:qwen4-35b-a3b:gguf:iq3"
    assert result.category == "mode"
    (kwargs,) = calls
    assert kwargs["json_mode"] is True
    assert kwargs["reasoning"] == "none"
    assert kwargs["ollama_model"] == news_llm.OLLAMA_MODEL
    assert kwargs["config"].backends == local_llm.LocalLLMConfig.from_env().backends


def test_news_escalates_to_openclaw_when_local_engines_fail(monkeypatch):
    failure = local_llm.LocalLLMError([("magnitude", "unreachable"), ("ollama", "timed out")])
    monkeypatch.setattr(news_llm.local_llm, "chat", _fake_chat(error=failure))

    async def openclaw(prompt):
        return json.dumps(GOOD, ensure_ascii=False), "openclaw:main"

    monkeypatch.setattr(news_llm, "_call_openclaw", openclaw)
    result = asyncio.run(news_llm.analyze_item(ITEM))
    assert result.llm_engine == "openclaw:main"


def test_news_smoke_engine_restricts_backends(monkeypatch):
    calls = []
    monkeypatch.setattr(news_llm.local_llm, "chat", _fake_chat("{}", calls=calls))
    asyncio.run(news_llm._call_local("prompt", ("ollama",)))
    assert calls[0]["config"].backends == ("ollama",)


@pytest.fixture
def npc_module():
    from routers import npc

    return npc


def _npc_body():
    from routers.npc import NPCChatRequest

    return NPCChatRequest(
        npc_id="n1",
        npc_name="지니",
        npc_role="secretary",
        sender_name="감독님",
        message="오늘 일정 알려줘",
        history=[{"role": "user", "content": "안녕"}, {"role": "assistant", "content": "안녕하세요"}],
    )


def test_npc_reports_answering_engine(monkeypatch, npc_module):
    calls = []
    monkeypatch.setattr(npc_module.local_llm, "chat", _fake_chat("오전 10시 회의가 있어요.", calls=calls))
    response = asyncio.run(npc_module.npc_chat.__wrapped__(request=None, body=_npc_body()))

    assert response.provider == "magnitude"
    assert response.response == "오전 10시 회의가 있어요."
    (kwargs,) = calls
    assert kwargs["reasoning"] == "none"
    assert kwargs["ollama_model"] == npc_module.OLLAMA_MODEL



def test_npc_uses_only_ollama_by_default(monkeypatch, npc_module):
    calls = []
    monkeypatch.setattr(npc_module.local_llm, "chat", _fake_chat("안녕하세요.", calls=calls))
    asyncio.run(npc_module.npc_chat.__wrapped__(request=None, body=_npc_body()))

    (kwargs,) = calls
    assert kwargs["config"].backends == ("ollama",)

def test_npc_never_raises_when_everything_fails(monkeypatch, npc_module):
    failure = local_llm.LocalLLMError([("magnitude", "unreachable")])
    monkeypatch.setattr(npc_module.local_llm, "chat", _fake_chat(error=failure))
    monkeypatch.setattr(npc_module, "FALLBACK", "")
    response = asyncio.run(npc_module.npc_chat.__wrapped__(request=None, body=_npc_body()))
    assert response.provider == "none"
    assert "지니" in response.response


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("[지니]: 안녕하세요! 무엇을 도와드릴까요?", "안녕하세요! 무엇을 도와드릴까요?"),
        ("  [지니] : 네, 손님.", "네, 손님."),
        ("[지니]: [지니]: 겹친 태그", "겹친 태그"),
        ("지니: 화장실은 복도 끝에 있어요.", "화장실은 복도 끝에 있어요."),
        ("**지니**: 굵은 이름 태그", "굵은 이름 태그"),
        ("[Secretary Genie]: Hello there!", "Hello there!"),
        ("주의: 회의실은 3층입니다.", "주의: 회의실은 3층입니다."),
        ("회의는 [3층] 대회의실에서 해요.", "회의는 [3층] 대회의실에서 해요."),
        ("[지니]:", "[지니]:"),
    ],
)
def test_npc_reply_drops_leading_speaker_tag(npc_module, raw, expected):
    assert npc_module.clean_reply(raw, "지니") == expected


def test_npc_endpoint_returns_reply_without_name_tag(monkeypatch, npc_module):
    monkeypatch.setattr(npc_module.local_llm, "chat", _fake_chat("[지니]: 오전 10시 회의가 있어요."))
    response = asyncio.run(npc_module.npc_chat.__wrapped__(request=None, body=_npc_body()))

    assert response.response == "오전 10시 회의가 있어요."


@pytest.mark.parametrize(
    ("message", "language"),
    [
        ("Hi! Where is the meeting room?", "English"),
        ("What does 안녕 mean?", "English"),
        ("VPN 연결이 자꾸 끊겨요", "Korean"),
        ("회의실 예약하고 싶어요", "Korean"),
        ("会議室はどこですか？", "Japanese"),
        ("会议室在哪里？", "Chinese"),
        ("ㅋㅋ", "Korean"),
        ("?!", None),
        ("👍", None),
    ],
)
def test_npc_detects_guest_language(npc_module, message, language):
    assert npc_module.detect_language(message) == language


def test_npc_prompt_names_the_guest_language(monkeypatch, npc_module):
    seen = []

    async def spy(messages, **kwargs):
        seen.append(messages)
        return local_llm.ChatResult(text="The meeting room is on the 2nd floor.", backend="ollama", model="gemma3:12b")

    monkeypatch.setattr(npc_module.local_llm, "chat", spy)
    body = _npc_body().model_copy(update={"message": "Where is the meeting room?"})
    asyncio.run(npc_module.npc_chat.__wrapped__(request=None, body=body))

    (messages,) = seen
    assert messages[0]["role"] == "system"
    assert messages[0]["content"].endswith("The guest's latest message is in English. Reply in English only.")
