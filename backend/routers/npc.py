"""
NPC Chat API — Office metaverse NPC 대화용 LLM 엔드포인트.

UE5 Listen Server 호스트(= GPU PC 컨테이너) 가 Player Server RPC 수신 후 이 엔드포인트로
HTTP POST 요청을 보내고, 응답을 Multicast RPC 로 말풍선/채팅에 표시한다.

공유 AI 정책 (C:\\WORK\\infra-docs\\ai-shared-registry.md SSOT 준수):
- 기본: twinverse-ai (192.168.219.117) Ollama gemma3:12b (NPC_LLM_BACKENDS=ollama).
  Magnitude Qwen4-35B-A3B(IQ2) 는 긴 한국어 대사에 다른 언어 단어가 섞여 NPC 에서는 끈다.
  NPC_LLM_BACKENDS=magnitude,ollama 로 다시 켤 수 있다.
       (NPC_MAGNITUDE_MODEL 로 NPC 전용 모델 지정 가능, 없으면 MAGNITUDE_MODEL)
- Ollama 모델: NPC_OLLAMA_MODEL (기본 gemma3:12b)
- 3차(폴백): Anthropic Claude API (NPC_LLM_FALLBACK=anthropic 일 때만)
엔진 순서/주소는 services/local_llm.py (LOCAL_LLM_BACKENDS, MAGNITUDE_URL, OLLAMA_URL).
"""

import dataclasses
import os
import re
import logging
from typing import Optional
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
import httpx

from services import local_llm, npc_callers

logger = logging.getLogger("twinverse.npc")

router = APIRouter()

MAGNITUDE_MODEL = os.getenv("NPC_MAGNITUDE_MODEL", "")  # 비우면 MAGNITUDE_MODEL
OLLAMA_MODEL = os.getenv("NPC_OLLAMA_MODEL", "gemma3:12b")
# NPC 전용 엔진 순서 (LOCAL_LLM_BACKENDS 와 별개). 기본은 Ollama 만.
NPC_BACKENDS = tuple(
    b for b in (x.strip().lower() for x in os.getenv("NPC_LLM_BACKENDS", "ollama").split(","))
    if b in local_llm.KNOWN_BACKENDS
) or ("ollama",)
# 말풍선 응답이라 오래 기다리지 않는다. 엔진 하나당 제한 시간.
LOCAL_TIMEOUT = float(os.getenv("NPC_LLM_TIMEOUT", os.getenv("NPC_OLLAMA_TIMEOUT", "30.0")))

FALLBACK = os.getenv("NPC_LLM_FALLBACK", "").lower()
FALLBACK_API_KEY = os.getenv("NPC_LLM_FALLBACK_API_KEY", "")
FALLBACK_MODEL = os.getenv("NPC_LLM_FALLBACK_MODEL", "claude-3-5-sonnet-20241022")
LLM_MAX_TOKENS = int(os.getenv("NPC_LLM_MAX_TOKENS", "512"))


class NPCChatRequest(BaseModel):
    npc_id: str
    npc_name: str
    npc_role: str
    system_prompt: Optional[str] = None
    sender_name: str
    message: str
    history: list[dict] = []


class NPCChatResponse(BaseModel):
    response: str
    npc_id: str
    provider: str


DEFAULT_SYSTEM_PROMPT = """You are {npc_name}, a {npc_role} working in a virtual office.
Stay in character. Be helpful, professional, and concise.
Respond in the same language the user speaks.
Keep responses under 200 characters for speech bubble display.
Reply with your words only. Never start with your name or a "[Name]:" speaker tag."""


# 사용자 메시지를 "[보낸이]: 내용" 형식으로 넘기다 보니 모델이 "[지니]: 안녕하세요" 처럼
# 자기 이름 태그를 붙여 답한다 (gemma3:12b 는 대부분). 말풍선에는 이름이 이미 보이므로
# 맨 앞의 화자 태그를 걷어 낸다. 대괄호 태그는 이름과 상관없이, 괄호 없는 "이름:" 은
# NPC 자신의 이름일 때만 지운다 ("주의: ..." 같은 본문을 건드리지 않기 위해).
_BRACKET_TAG_RE = re.compile(r"^\s*\[[^\]\n]{1,40}\]\s*[:：]\s*")


def detect_language(text: str) -> Optional[str]:
    """손님 메시지의 언어. "Respond in the same language" 만으로는 gemma3:12b 가 영어 질문에도
    한국어로 답해서(손님 태그 "[손님]" 등에 끌려감), 판별한 언어를 프롬프트에 명시한다.
    한글 한 글자는 영문자 약 3개로 쳐서 "VPN 연결이 끊겨요" 같은 섞인 문장은 한국어로 본다."""
    hangul = kana = han = latin = 0
    for c in text or "":
        if "\uac00" <= c <= "\ud7a3" or "\u3130" <= c <= "\u318f":
            hangul += 1
        elif "\u3040" <= c <= "\u30ff":
            kana += 1
        elif "\u4e00" <= c <= "\u9fff":
            han += 1
        elif c.isascii() and c.isalpha():
            latin += 1
    if kana:
        return "Japanese"
    if hangul and hangul * 3 >= latin:
        return "Korean"
    if han and han * 3 >= latin:
        return "Chinese"
    if latin >= 2:
        return "English"
    return None


def with_language_rule(system_prompt: str, message: str) -> str:
    language = detect_language(message)
    if not language:
        return system_prompt
    return f"{system_prompt}\n\nThe guest's latest message is in {language}. Reply in {language} only."


def clean_reply(text: str, npc_name: str) -> str:
    reply = (text or "").strip()
    name_tag = re.compile(r"^\s*\**" + re.escape(npc_name.strip()) + r"\**\s*[:：]\s*") if npc_name.strip() else None
    for _ in range(3):  # "[지니]: [지니]: ..." 처럼 겹친 경우까지
        stripped = _BRACKET_TAG_RE.sub("", reply, count=1)
        if name_tag is not None:
            stripped = name_tag.sub("", stripped, count=1)
        if stripped == reply:
            break
        reply = stripped.strip()
    return reply or (text or "").strip()


@router.post("/chat", response_model=NPCChatResponse, dependencies=[Depends(npc_callers.admit)])
async def npc_chat(request: Request, body: NPCChatRequest):
    """서명한 궁궐 사이트는 따로 120/min, 언리얼 궁궐은 따로 60/min, 서명 없는 호출은 주소마다 20/min 이고 모두 합쳐 40/min (services/npc_callers.py)."""
    system_prompt = body.system_prompt or DEFAULT_SYSTEM_PROMPT.format(
        npc_name=body.npc_name,
        npc_role=body.npc_role,
    )
    system_prompt = with_language_rule(system_prompt, body.message)

    messages: list[dict] = []
    for msg in body.history[-20:]:
        role = msg.get("role", "user")
        content = msg.get("content", "")
        if role in ("user", "assistant") and content:
            if messages and messages[-1]["role"] == role:
                messages[-1]["content"] += f"\n\n{content}"
            else:
                messages.append({"role": role, "content": content})
    
    if messages and messages[-1]["role"] == "user":
        messages[-1]["content"] += f"\n\n[{body.sender_name}]: {body.message}"
    else:
        messages.append({"role": "user", "content": f"[{body.sender_name}]: {body.message}"})

    try:
        result = await _call_local(system_prompt, messages)
        return NPCChatResponse(response=clean_reply(result.text, body.npc_name), npc_id=body.npc_id, provider=result.backend)
    except Exception as e:  # 말풍선은 어떤 경우에도 500 을 내지 않는다
        logger.warning(f"local LLM failed ({e}); fallback={FALLBACK}")

    if FALLBACK == "anthropic" and FALLBACK_API_KEY:
        try:
            text = await _call_anthropic(system_prompt, messages)
            return NPCChatResponse(response=clean_reply(text, body.npc_name), npc_id=body.npc_id, provider="anthropic")
        except Exception as e:
            logger.error(f"Anthropic fallback failed: {e}")

    return NPCChatResponse(
        response=f"*{body.npc_name} seems distracted and doesn't respond.*",
        npc_id=body.npc_id,
        provider="none",
    )


async def _call_local(system_prompt: str, messages: list[dict]) -> local_llm.ChatResult:
    """twinverse-ai 로컬 엔진 (기본 Ollama gemma3:12b). 추론(thinking)은 꺼서 바로 답한다."""
    full_messages = [{"role": "system", "content": system_prompt}] + messages
    config = dataclasses.replace(local_llm.LocalLLMConfig.from_env(), backends=NPC_BACKENDS)
    return await local_llm.chat(
        full_messages,
        config=config,
        magnitude_model=MAGNITUDE_MODEL or None,
        ollama_model=OLLAMA_MODEL,
        max_tokens=LLM_MAX_TOKENS,
        reasoning="none",
        timeout=LOCAL_TIMEOUT,
    )


async def _call_anthropic(system_prompt: str, messages: list[dict]) -> str:
    """Anthropic Messages API — 로컬 엔진(Magnitude·Ollama)이 모두 실패했을 때 폴백."""
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": FALLBACK_API_KEY,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            json={
                "model": FALLBACK_MODEL,
                "max_tokens": LLM_MAX_TOKENS,
                "system": system_prompt,
                "messages": messages,
            },
        )
        resp.raise_for_status()
        data = resp.json()
        return data["content"][0]["text"]
