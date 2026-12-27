"""The models are on the graphics card only while somebody is around. When nobody has talked for a while they leave it to the others."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Callable

from fastapi import HTTPException

logger = logging.getLogger("palace_voice")
RETRY = 60.0


class Rest:
    def __init__(self, load: Callable[[], None], unload: Callable[[], None], idle: float) -> None:
        self._load, self._unload, self._idle = load, unload, idle
        self._change, self._waking, self._users, self._last = asyncio.Lock(), None, 0, 0.0
        self.awake, self.refused = False, 0.0

    @property
    def possible(self) -> bool:
        return self.awake or time.monotonic() >= self.refused

    def poke(self) -> None:
        """Somebody is near: get ready without keeping them waiting."""
        self._last = time.monotonic()
        if not self.awake and self.possible and (self._waking is None or self._waking.done()):
            self._waking = asyncio.create_task(self._wake())

    async def _wake(self) -> None:
        async with self._change:
            if self.awake:
                return
            t = time.monotonic()
            try:
                await asyncio.to_thread(self._load)
                failed = False
            except Exception as e:
                logger.error("cannot load: %s", str(e))
                failed = True
            if failed:  # outside the except: the error still holds what was half loaded, and the card would not get it back
                await asyncio.to_thread(self._unload)
                self.refused = time.monotonic() + RETRY
                return
            self.awake, self._last = True, time.monotonic()
            logger.warning("awake after %.1f s", self._last - t)

    async def __aenter__(self) -> None:
        self._users += 1  # from here on it does not fall asleep
        self.poke()
        if not self.awake and self._waking:
            await asyncio.shield(self._waking)
        if not self.awake:
            self.leave()
            raise HTTPException(503, "No room on the graphics card right now.", headers={"Retry-After": "60"})

    async def __aexit__(self, *_: object) -> None:
        self.leave()

    def leave(self) -> None:
        self._users -= 1
        self._last = time.monotonic()

    async def watch(self, every: float = 15.0) -> None:
        while True:
            await asyncio.sleep(every)
            async with self._change:
                if self.awake and not self._users and time.monotonic() - self._last > self._idle:
                    self.awake = False
                    await asyncio.to_thread(self._unload)
                    logger.warning("asleep")
