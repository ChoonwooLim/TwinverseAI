"""/health 는 로그인 없이 열려 있으므로 상태와 개수만 답한다."""

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import SQLModel, create_engine

import main


@pytest.fixture
def engine(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(engine)
    monkeypatch.setattr(main.database, "engine", engine)
    return engine


def test_health_tells_the_state_and_counts_only(engine):
    assert main.health_check() == {"status": "ok", "db": "connected", "documents": 0, "posts": 0, "files": 0}


def test_health_does_not_tell_why_the_database_failed(monkeypatch):
    monkeypatch.setattr(main.database, "engine", None)
    assert main.health_check() == {"status": "error", "db": "unavailable"}
