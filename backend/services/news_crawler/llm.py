"""LLM analyzer for crawled news items.

Tier 1 (default): local open-source LLM on twinverse-ai via services.local_llm —
  Magnitude (Qwen4-35B-A3B, :10100) first, Ollama qwen3.5:9b (:11434) if Magnitude
  is down. Free, private, Korean OK.
Tier 2 (fallback): OpenClaw frontier model — used when tier 1 returns invalid JSON,
  low confidence (< NEWS_LLM_CONFIDENCE_FLOOR) or fails outright.

Design notes:
- We force JSON-only output. Magnitude's `response_format: json_object` and
  Ollama's `format: json` enforce this server-side; for OpenClaw (which doesn't
  have a JSON-mode flag), we instruct in the prompt and parse defensively.
- Prompt is pinned to a single role: classify + summarize + propose apply_action.
  No tool use. No multi-turn. Each call is stateless (random session key).
- Output language: Korean (title/summary/content) for the admin UI; English
  identifiers (category, apply_action.type) for code.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
from typing import Optional

import dataclasses

import httpx

from services import local_llm
from services.openclaw_gateway import OpenClawGateway, OpenClawGatewayError
from services.news_crawler.types import (
    APPLY_ACTION_TYPES,
    CATEGORY_VALUES,
    NewsAnalysis,
    RawItem,
)

logger = logging.getLogger("news_crawler.llm")

# ── Config from env ─────────────────────────────────────────────

# Tier 1 engines/addresses come from services.local_llm (LOCAL_LLM_BACKENDS,
# MAGNITUDE_URL, MAGNITUDE_API_KEY, OLLAMA_URL). Only the per-feature models live here.
MAGNITUDE_MODEL = os.getenv("NEWS_MAGNITUDE_MODEL", "")  # empty = MAGNITUDE_MODEL
OLLAMA_MODEL = os.getenv("NEWS_OLLAMA_MODEL", "qwen3.5:9b")
LOCAL_TIMEOUT = float(os.getenv("NEWS_LLM_TIMEOUT", os.getenv("NEWS_OLLAMA_TIMEOUT", "60")))
LOCAL_MAX_TOKENS = int(os.getenv("NEWS_LLM_MAX_TOKENS", "4096"))

OPENCLAW_WS_URL = os.getenv("OPENCLAW_WS_URL", "")
OPENCLAW_TOKEN = os.getenv("OPENCLAW_TOKEN", "")
# News crawler uses this agent on OpenClaw for fallback analysis.
# Default 'main' (its model is set on the gateway, not here —
# openai-codex/gpt-6-astra as of 2026-11-12).
OPENCLAW_NEWS_AGENT_ID = os.getenv("OPENCLAW_NEWS_AGENT_ID", "main")
# gpt-5.5 first-call warmup is occasionally >3min; give the fallback path margin.
OPENCLAW_CHAT_TIMEOUT = float(os.getenv("NEWS_OPENCLAW_TIMEOUT", "300"))

# Confidence threshold below which we escalate to OpenClaw fallback.
# Raised 0.7 → 0.8 (2026-05-05) after observing qwen2.5:7b miscategorizing
# routine release notes as "feature"/"general" with 0.7-0.79 confidence.
# Borderline cases now re-evaluated by gpt-5.5.
CONFIDENCE_FLOOR = float(os.getenv("NEWS_LLM_CONFIDENCE_FLOOR", "0.8"))

# Truncate raw content before sending to LLM (qwen2.5:7b context is ~32k but we
# trim aggressively to keep latency low and avoid drift on long pages).
MAX_RAW_CHARS = int(os.getenv("NEWS_LLM_MAX_RAW_CHARS", "8000"))


# ── Prompt ──────────────────────────────────────────────────────

_PROMPT_TEMPLATE = """You analyze a single news/release-note about Claude Code, the Claude API, or related AI dev tooling.

ALWAYS RELEVANT (set is_relevant=true) if ANY of:
- Source URL contains "anthropics/claude-code/releases/" or any Claude Code official release tag
- A new Claude Code skill, plugin, mode, or MCP server is announced
- A new Claude/Anthropic model release (e.g. Opus, Sonnet, Haiku version bumps)
- Any noteworthy SDK / API surface change

NOT RELEVANT (set is_relevant=false, category="general", apply_action={{"type":"info_only"}}) ONLY if the source is clearly ONE of:
- Code formatting / linting / prettier / whitespace-only commits ("format", "fmt", "lint", "prettier", "code formatting", "포맷팅") — must be EXPLICITLY about formatting, not just "and formatting fixed" inside a real release
- Typo-only fixes, translation-only changes, README/docs grammar tweaks
- Internal CI / build / test infrastructure tweaks with no user-facing change
- Dependency version bumps with no behavior change (e.g., "bump foo from 1.2.3 to 1.2.4")
- Auto-generated commits from release-please / dependabot / renovate
- Marketing / fundraising / hiring posts without dev impact
- Empty or single-line commits whose entire description is one short sentence with no specifics

When in doubt → is_relevant=true. False is only for the categories listed above.

CATEGORY DECISION TREE (apply in order, pick first match):
1. If title/body explicitly says "Claude Code v<X.Y.Z>" or release-notes-style version dump → "update"
2. If a new Claude Code skill is published (SKILL.md, single skill repo) → "skill"
3. If a Claude Code plugin (marketplace, .claude-plugin/plugin.json) → "plugin"
4. If a new Claude Code MODE is announced (Plan mode, Ultraplan, etc.) → "mode"
5. If a new MCP server, SDK feature, or external integration → "feature"
6. Otherwise → "general"

CRITICAL: Routine version releases ALWAYS go to "update", never "feature" or "general", even if release notes say "new feature". The category reflects the SOURCE TYPE, not the content sentiment.

Output STRICT JSON ONLY (no prose, no markdown fence). Schema:
{{
  "is_relevant": true|false,
  "category": "skill"|"mode"|"plugin"|"feature"|"update"|"general",
  "title_ko": "Korean title, max 60 chars",
  "summary_ko": "1-2 sentence Korean summary",
  "content_md": "Korean markdown body. Use ## headings, lists, code blocks. End with a 출처: line that includes the source URL.",
  "apply_action": {{ "type": "...", ... }},
  "confidence": 0.0
}}

apply_action.type rules:
- "info_only": informational only, no action. Default for category=update or general. Fields: {{"type": "info_only"}}.
- "install_skill": a new Claude Code skill we should install. Fields: {{"type": "install_skill", "skill_name": "<slug>", "repo": "https://github.com/owner/name", "install_method": "marketplace"|"clone"|"curl"}}.
- "install_plugin": a Claude Code plugin. Fields: {{"type": "install_plugin", "marketplace": "<owner/repo or url>", "plugin_id": "<id>"}}.
- "edit_claude_md": suggests adding rules to CLAUDE.md. Fields: {{"type": "edit_claude_md", "section_title": "...", "content_md": "the snippet to add"}}.
- "edit_settings": suggests settings.json changes. Fields: {{"type": "edit_settings", "keys": {{"path.to.key": "value"}}}}.

If is_relevant=false, set category="general", apply_action={{"type":"info_only"}}, and keep title_ko/summary_ko terse.

Rules:
- Output ONLY the JSON object. No explanation. No code fences.
- All Korean text in title_ko/summary_ko/content_md.
- All identifiers (category, type) in English exactly as listed.
- confidence is your self-rated certainty (0..1). Be conservative: borderline → lower confidence (≤ 0.7) so a stronger model can re-evaluate.

Source URL: {source_url}
Original title: {title_raw}

Source body:
---
{content_raw}
---
"""


def _build_prompt(item: RawItem) -> str:
    body = item.content_raw or ""
    if len(body) > MAX_RAW_CHARS:
        body = body[:MAX_RAW_CHARS] + "\n[…truncated…]"
    return _PROMPT_TEMPLATE.format(
        source_url=item.source_url or "(no url)",
        title_raw=item.title_raw or "(no title)",
        content_raw=body,
    )


# ── JSON parsing & validation ───────────────────────────────────

_JSON_OBJECT_RE = re.compile(r"\{[\s\S]*\}", re.MULTILINE)


def _extract_json_object(text: str) -> Optional[dict]:
    """Defensive JSON extraction: handles bare JSON, fenced ```json blocks, or
    JSON embedded in prose. Returns None if unparseable."""
    text = (text or "").strip()
    if not text:
        return None

    # Try direct parse first
    try:
        v = json.loads(text)
        return v if isinstance(v, dict) else None
    except json.JSONDecodeError:
        pass

    # Strip ```json ... ``` fences if present
    fence_match = re.search(r"```(?:json)?\s*([\s\S]+?)\s*```", text)
    if fence_match:
        try:
            v = json.loads(fence_match.group(1))
            return v if isinstance(v, dict) else None
        except json.JSONDecodeError:
            pass

    # Find the largest brace-delimited object substring
    m = _JSON_OBJECT_RE.search(text)
    if m:
        try:
            v = json.loads(m.group(0))
            return v if isinstance(v, dict) else None
        except json.JSONDecodeError:
            pass

    return None


def _coerce_analysis(data: dict, *, llm_engine: str, raw: str) -> Optional[NewsAnalysis]:
    """Validate the raw dict against the schema. Returns None on hard failure."""
    if not isinstance(data, dict):
        return None

    is_relevant = bool(data.get("is_relevant", False))
    category = str(data.get("category", "general")).strip().lower()
    if category not in CATEGORY_VALUES:
        category = "general"

    title_ko = str(data.get("title_ko", "")).strip()[:200]
    summary_ko = str(data.get("summary_ko", "")).strip()
    content_md = str(data.get("content_md", "")).strip()

    apply_action = data.get("apply_action") or {"type": "info_only"}
    if not isinstance(apply_action, dict):
        apply_action = {"type": "info_only"}
    action_type = str(apply_action.get("type", "info_only")).strip().lower()
    if action_type not in APPLY_ACTION_TYPES:
        action_type = "info_only"
        apply_action = {"type": "info_only"}
    else:
        apply_action["type"] = action_type

    requires_approval = action_type in ("edit_claude_md", "edit_settings")

    try:
        confidence = float(data.get("confidence", 0.5))
    except (TypeError, ValueError):
        confidence = 0.5
    confidence = max(0.0, min(1.0, confidence))

    if not title_ko:
        # missing critical field → reject so caller can escalate
        return None

    return NewsAnalysis(
        is_relevant=is_relevant,
        category=category,
        title_ko=title_ko,
        summary_ko=summary_ko,
        content_md=content_md,
        apply_action=apply_action,
        requires_approval=requires_approval,
        confidence=confidence,
        llm_engine=llm_engine,
        raw_response=raw[:4000],
    )


# ── Tier 1: local LLM (Magnitude → Ollama) ──────────────────────


async def _call_local(prompt: str, backends: Optional[tuple[str, ...]] = None) -> tuple[str, str]:
    """Ask the local engines. Returns (raw_text, engine_label) such as
    "magnitude:qwen4-35b-a3b:gguf:iq3" or "ollama:qwen3.5:9b".
    Raises local_llm.LocalLLMError when every engine fails.
    """
    config = local_llm.LocalLLMConfig.from_env()
    if backends:
        config = dataclasses.replace(config, backends=backends)
    result = await local_llm.chat(
        [{"role": "user", "content": prompt}],
        magnitude_model=MAGNITUDE_MODEL or None,
        ollama_model=OLLAMA_MODEL,
        json_mode=True,
        temperature=0.2,
        num_ctx=16384,
        max_tokens=LOCAL_MAX_TOKENS,
        reasoning="none",
        timeout=LOCAL_TIMEOUT,
        config=config,
    )
    return result.text, result.engine


# ── Tier 2: OpenClaw gpt-5.5 fallback ───────────────────────────


async def _call_openclaw(prompt: str) -> tuple[str, str]:
    """Call OpenClaw chat.send via existing agent. Returns (raw_text, engine_label).
    Caller is expected to parse JSON from the response (no server-side enforcement).

    Env is read at call-time (not import-time) so callers that load .env after
    importing this module (CLI smoke scripts, tests) still see configured values.
    """
    ws_url = os.getenv("OPENCLAW_WS_URL", "") or OPENCLAW_WS_URL
    token = os.getenv("OPENCLAW_TOKEN", "") or OPENCLAW_TOKEN
    agent_id = os.getenv("OPENCLAW_NEWS_AGENT_ID", "") or OPENCLAW_NEWS_AGENT_ID
    chat_timeout = float(os.getenv("NEWS_OPENCLAW_TIMEOUT", "") or OPENCLAW_CHAT_TIMEOUT)

    if not (ws_url and token):
        raise OpenClawGatewayError("OPENCLAW_WS_URL/TOKEN not configured")
    if not agent_id:
        raise OpenClawGatewayError("OPENCLAW_NEWS_AGENT_ID not configured")

    # Wrap with a JSON-only nudge since OpenClaw lacks a server-side JSON mode.
    nudge = (
        "Reply with ONLY the JSON object described below. "
        "No prose, no markdown fence, no explanation.\n\n"
    )
    full_prompt = nudge + prompt

    session_key = f"news-analyzer-{uuid.uuid4().hex[:12]}"
    async with OpenClawGateway(ws_url, token, chat_timeout=chat_timeout) as gw:
        text = await gw.chat_send(agent_id, session_key, full_prompt)
    return text, f"openclaw:{agent_id}"


# ── Public entry point ──────────────────────────────────────────


async def analyze_item(item: RawItem) -> Optional[NewsAnalysis]:
    """Run the LLM analysis pipeline.

    Tier 1 → local LLM, Magnitude then Ollama (JSON-mode).
    Escalate to Tier 2 → OpenClaw if:
      - every local engine fails
      - JSON parse fails
      - schema coercion fails (missing title_ko etc.)
      - confidence < CONFIDENCE_FLOOR

    Returns None only if BOTH tiers fail; logs a warning in that case.
    """
    prompt = _build_prompt(item)

    # ── Tier 1: local LLM ───────────────────────────────────────
    tier1_result: Optional[NewsAnalysis] = None
    try:
        raw1, engine1 = await _call_local(prompt)
        data1 = _extract_json_object(raw1)
        if data1 is not None:
            tier1_result = _coerce_analysis(data1, llm_engine=engine1, raw=raw1)
        if tier1_result is not None and tier1_result.confidence >= CONFIDENCE_FLOOR:
            return tier1_result
        if tier1_result is not None:
            logger.info(
                "%s confidence %.2f below floor %.2f; escalating to OpenClaw [%s]",
                engine1,
                tier1_result.confidence,
                CONFIDENCE_FLOOR,
                item.source_url,
            )
    except local_llm.LocalLLMError as e:
        logger.warning("local LLM failed: %s [%s]", e, item.source_url)

    # ── Tier 2: OpenClaw ────────────────────────────────────────
    try:
        raw2, engine2 = await _call_openclaw(prompt)
        data2 = _extract_json_object(raw2)
        if data2 is None:
            logger.warning("openclaw returned non-JSON [%s]: %s", item.source_url, raw2[:200])
        else:
            result2 = _coerce_analysis(data2, llm_engine=engine2, raw=raw2)
            if result2 is not None:
                return result2
            logger.warning("openclaw response failed schema coercion [%s]", item.source_url)
    except OpenClawGatewayError as e:
        logger.warning("openclaw call failed [%s]: %s", item.source_url, e)
    except Exception:
        logger.exception("openclaw unexpected error [%s]", item.source_url)

    # Tier 1 result is better than nothing if it exists, even if confidence was low
    if tier1_result is not None:
        logger.info(
            "tier 2 failed; falling back to tier 1 result with confidence %.2f [%s]",
            tier1_result.confidence,
            item.source_url,
        )
        return tier1_result

    return None


# ── Smoke test (`python -m services.news_crawler.llm`) ──────────


_SAMPLE = RawItem(
    source="smoke_test",
    source_url="https://docs.claude.com/en/docs/claude-code/example",
    title_raw="Ultraplan: Claude Code's new cloud-based plan mode",
    content_raw=(
        "Ultraplan runs your plan on Anthropic's cloud (CCR) using Opus 4.6, "
        "with up to 30 minutes of dedicated compute. It returns a richer plan with "
        "diagrams, inline comments, and risk analysis. Invoke via /ultraplan in "
        "Claude Code, or upgrade an existing /plan result to ultraplan."
    ),
)


async def _smoke() -> int:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--engine",
        choices=["auto", "local", "magnitude", "ollama", "openclaw"],
        default="auto",
        help="auto = full pipeline; local = Magnitude then Ollama; magnitude/ollama = that engine only",
    )
    parser.add_argument("--from-url", help="fetch a URL as the source body (raw text)")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    item = _SAMPLE
    if args.from_url:
        async with httpx.AsyncClient(timeout=15) as c:
            r = await c.get(args.from_url, follow_redirects=True)
            r.raise_for_status()
            item = RawItem(
                source="smoke_test",
                source_url=args.from_url,
                title_raw=args.from_url,
                content_raw=r.text,
            )

    if args.engine in ("local", "magnitude", "ollama"):
        backends = None if args.engine == "local" else (args.engine,)
        raw, engine = await _call_local(_build_prompt(item), backends)
        print(f"raw from {engine}:\n{raw[:1000]}\n")
        data = _extract_json_object(raw)
        result = _coerce_analysis(data or {}, llm_engine=engine, raw=raw) if data else None
    elif args.engine == "openclaw":
        raw, engine = await _call_openclaw(_build_prompt(item))
        print(f"raw from {engine}:\n{raw[:1000]}\n")
        data = _extract_json_object(raw)
        result = _coerce_analysis(data or {}, llm_engine=engine, raw=raw) if data else None
    else:
        result = await analyze_item(item)

    if result is None:
        print("FAIL: no analysis")
        return 1
    print("=== NewsAnalysis ===")
    print(f"engine        : {result.llm_engine}")
    print(f"is_relevant   : {result.is_relevant}")
    print(f"category      : {result.category}")
    print(f"confidence    : {result.confidence}")
    print(f"title_ko      : {result.title_ko}")
    print(f"summary_ko    : {result.summary_ko}")
    print(f"apply_action  : {json.dumps(result.apply_action, ensure_ascii=False)}")
    print(f"req approval  : {result.requires_approval}")
    print(f"content_md (first 400 chars):\n{result.content_md[:400]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_smoke()))
