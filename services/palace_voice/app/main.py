"""Ears, mind and mouth for the people of the palace. Runs on twinverse-ai, only for the palace website.

POST /v1/hear?lang=ko   body: PCM16 16 kHz mono          -> {"text", "lang", "ms"}
POST /v1/think          body: {"system", "messages"}     -> lines of JSON: {"d": "words"} ... {"done": true}
POST /v1/say            body: {"voice", "text", "lang"}  -> PCM16 24 kHz mono, as it is made
GET  /ready             200 once everything is loaded

What people say and hear is never written to disk or to the log.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .callers import Callers
from .config import Settings
from .ears import LANGS, Ears
from .mouth import RATE, Mouth, claim

logger = logging.getLogger("palace_voice")
TEXT_BODY_MAX = 64_000


class Queue:
    """Whoever comes when too many already wait is told so at once instead of being kept hanging."""

    def __init__(self, most: int) -> None:
        self.most, self.now = most, 0

    def __enter__(self) -> None:
        if self.now >= self.most:
            raise HTTPException(503, "Too many voices at once.", headers={"Retry-After": "3"})
        self.now += 1

    def __exit__(self, *_: object) -> None:
        self.now -= 1


def create_app(settings: Settings | None = None, ears=None, mouth=None, transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    s = settings or Settings()
    real = ears is None and mouth is None
    ears, mouth, callers = ears or Ears(s), mouth or Mouth(s), Callers(s.extra_keys)
    hearing, saying, one_ear = Queue(s.max_waiting), Queue(s.max_waiting), asyncio.Lock()

    @asynccontextmanager
    async def life(app: FastAPI):
        if real:
            await asyncio.to_thread(claim, s)
        await asyncio.to_thread(ears.load)
        await asyncio.to_thread(mouth.load)
        app.state.ready = True
        async with httpx.AsyncClient(base_url=s.ollama_url, timeout=httpx.Timeout(30.0, connect=3.0), transport=transport) as app.state.ollama:
            yield

    app = FastAPI(lifespan=life, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.ready = False

    async def admitted(request: Request, most: int) -> bytes:
        size = request.headers.get("content-length", "")
        if not size.isdigit() or int(size) > most:
            raise HTTPException(413, "Too long.")
        body = await request.body()
        if not await callers.name_of(request.headers, body):
            raise HTTPException(401, "Only the palace website may ask.")
        return body

    @app.get("/ready")
    async def ready():
        return JSONResponse({"ready": app.state.ready, "voices": mouth.voices}, 200 if app.state.ready else 503)

    @app.post("/v1/hear")
    async def hear(request: Request, lang: str = ""):
        pcm = await admitted(request, s.max_seconds * 32_000)
        if len(pcm) < 6_400 or len(pcm) % 2:  # under 0.2 s nobody has said anything
            return {"text": "", "lang": lang or "ko", "ms": 0}
        with hearing:
            async with one_ear:
                t = time.perf_counter()
                heard = await asyncio.to_thread(ears.hear, pcm, lang if lang in LANGS else None)
        return {"text": heard.text, "lang": heard.lang, "ms": round((time.perf_counter() - t) * 1000)}

    @app.post("/v1/think")
    async def think(request: Request):
        ask = _json(await admitted(request, TEXT_BODY_MAX))
        messages = [{"role": m["role"], "content": str(m["content"])} for m in ask.get("messages", []) if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("content")]
        if not messages or not isinstance(ask.get("system"), str):
            raise HTTPException(400, "Nothing to answer.")
        # The same options as the text chat uses: other ones would make Ollama load the model again.
        # "warm" only lets the model read the long part before the guest has finished speaking.
        body = {"model": s.ollama_model, "stream": True, "options": {"num_predict": 1 if ask.get("warm") is True else 512}, "messages": [{"role": "system", "content": ask["system"]}, *messages]}

        async def words():
            try:
                async with app.state.ollama.stream("POST", "/api/chat", json=body) as res:
                    if res.status_code != 200:
                        raise httpx.HTTPError(f"status {res.status_code}")
                    async for line in res.aiter_lines():
                        part = json.loads(line) if line.strip() else {}
                        if text := (part.get("message") or {}).get("content"):
                            yield json.dumps({"d": text}, ensure_ascii=False) + "\n"
                        if part.get("done"):
                            yield '{"done": true}\n'
                            return
            except (httpx.HTTPError, ValueError) as e:
                logger.warning("think failed: %s", type(e).__name__)
            yield '{"failed": true}\n'

        return StreamingResponse(words(), media_type="application/x-ndjson")

    @app.post("/v1/say")
    async def say(request: Request):
        ask = _json(await admitted(request, TEXT_BODY_MAX))
        voice, text, lang = ask.get("voice"), str(ask.get("text") or "").strip(), str(ask.get("lang") or "ko")
        if voice not in mouth.voices:
            raise HTTPException(404, "No such voice.")
        if not text or len(text) > s.max_text:
            raise HTTPException(400, "Nothing to say, or too much.")
        saying.__enter__()
        loop, out, stop = asyncio.get_running_loop(), asyncio.Queue(), threading.Event()

        def make() -> None:
            end: object = None
            try:
                for piece in mouth.say(voice, text, lang, stop):
                    loop.call_soon_threadsafe(out.put_nowait, piece)
            except Exception as e:
                logger.error("say failed: %s", type(e).__name__)
                end = e
            loop.call_soon_threadsafe(out.put_nowait, end)
            loop.call_soon_threadsafe(saying.__exit__)

        threading.Thread(target=make, daemon=True).start()
        first = await out.get()
        if not isinstance(first, bytes):  # known before anything was sent, so the site can tell the guest honestly
            raise HTTPException(503, "The voice could not be made.")

        async def sound():
            piece = first
            try:
                while isinstance(piece, bytes):
                    yield piece
                    piece = await out.get()
                if piece is not None:
                    raise RuntimeError("the voice broke off")
            finally:
                stop.set()  # the guest interrupted, or left

        return StreamingResponse(sound(), media_type=f"audio/L16;rate={RATE}")

    return app


def _json(body: bytes) -> dict:
    try:
        value = json.loads(body)
    except ValueError:
        value = None
    if not isinstance(value, dict):
        raise HTTPException(400, "Not JSON.")
    return value
