"""서명 키: 공개된 값은 쓰지 않고, 없으면 스스로 만들어 DB에 보관한다."""

import hashlib

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import create_engine

from services import signing_key as keys


@pytest.fixture
def engine():
    return create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)


@pytest.fixture
def published(monkeypatch):
    value = "a-value-that-was-published-somewhere-2026"
    monkeypatch.setattr(keys, "PUBLISHED", {hashlib.sha256(value.encode()).hexdigest()})
    return value


def test_a_private_key_is_used_as_it_is(engine, published):
    assert keys.signing_key("x" * 40, engine) == "x" * 40


@pytest.mark.parametrize("space", ["", " ", "\n"])
def test_a_published_key_is_replaced_by_a_lasting_one(engine, published, space, caplog):
    first = keys.signing_key(published + space, engine)
    assert len(first) >= 64 and first != published
    assert keys.signing_key("", engine) == first, "the same key after a restart"
    assert first not in caplog.text and published not in caplog.text


def test_two_sites_do_not_get_the_same_key(engine, published):
    other = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    assert keys.signing_key("", engine) != keys.signing_key("", other)


def test_without_a_database_the_published_key_is_still_refused(published):
    made = [keys.signing_key(published, None, tries=2, wait=0) for _ in range(2)]
    assert published not in made and made[0] != made[1]


def test_the_key_that_was_in_this_repository_is_known():
    assert len(keys.PUBLISHED) == 1 and all(len(digest) == 64 for digest in keys.PUBLISHED)
