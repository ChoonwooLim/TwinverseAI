"""The Windows launch scripts must be plain ASCII and checked out with CRLF line endings.

cmd.exe on Korean Windows reads a batch file in code page 949. A UTF-8 character such as an em dash is
taken for a double-byte lead byte, the parser loses its place in the file and runs fragments of later
lines as commands. On 2026-12-05 this kept scripts/start_gpu_server.bat from starting the streaming
backend, and the site showed "Failed to start session" (see docs/bugfix-log.md).
"""
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = sorted((ROOT / "scripts").glob("*.bat")) + sorted((ROOT / "scripts").glob("*.cmd"))


def test_there_are_batch_scripts_to_check():
    assert SCRIPTS, "no batch scripts found under scripts/"


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.name)
def test_batch_script_is_plain_ascii(script):
    lines = script.read_bytes().split(b"\n")
    bad = [number for number, line in enumerate(lines, 1) if any(byte > 127 for byte in line)]
    assert not bad, f"{script.name}: non-ASCII bytes on lines {bad}; use plain ASCII (for example - and ->)"


def test_batch_scripts_are_checked_out_with_crlf():
    rules = [line.strip() for line in (ROOT / ".gitattributes").read_text(encoding="utf-8").splitlines()]
    assert "*.bat text eol=crlf" in rules
    assert "*.cmd text eol=crlf" in rules
