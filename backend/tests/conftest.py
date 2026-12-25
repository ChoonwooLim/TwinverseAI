"""Pytest 셋업 — backend/ 를 sys.path 에 추가해 import 가 작동하게."""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

# 시험은 DB 없이 돈다. 서명 키를 DB에서 찾느라 기다리지 않게 시험용 값을 준다.
os.environ.setdefault("SECRET_KEY", "test-only-signing-key-for-pytest-runs-0001")
