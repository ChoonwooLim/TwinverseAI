"""The key that signs this site's sign-in tokens and media links.

A SECRET_KEY that is set, long enough to be random and not publicly known is used as it is. Until
2026-12-26 this public repository carried a default SECRET_KEY, and anyone who knows the key can
sign in as an administrator, so that value is never accepted again. When no usable key is set, the
site makes its own random key once and keeps it in its database: sign-ins survive a restart, and
nobody has to read, copy or type the key.
"""
import hashlib
import logging
import secrets
import time

from sqlalchemy import Column, MetaData, String, Table, select
from sqlalchemy.exc import IntegrityError

logger = logging.getLogger("twinverse.auth")

# SHA-256 of keys that have been published.
PUBLISHED = {"891f0b9828a5efc64b3ee4c5ec003e2414143233ade554d0506616aebaf51836"}

NAME = "signing-key"
_table = Table(
    "app_secrets",
    MetaData(),
    Column("name", String(64), primary_key=True),
    Column("value", String(128), nullable=False),
)


def is_published(key: str) -> bool:
    return hashlib.sha256(key.encode()).hexdigest() in PUBLISHED


def _stored(engine) -> str:
    _table.create(engine, checkfirst=True)
    query = select(_table.c.value).where(_table.c.name == NAME)
    with engine.begin() as db:
        found = db.execute(query).scalar_one_or_none()
    if found:
        return found
    try:
        with engine.begin() as db:
            db.execute(_table.insert().values(name=NAME, value=secrets.token_urlsafe(64)))
    except IntegrityError:
        pass  # another process made it first
    with engine.begin() as db:
        return db.execute(query).scalar_one()


def signing_key(configured: str, engine, *, tries: int = 3, wait: float = 1.0) -> str:
    configured = configured.strip()
    if configured and not is_published(configured):
        if len(configured) < 32:
            logger.warning("SECRET_KEY is too short (< 32 chars). Set a longer random one, or remove it and the site makes its own.")
        return configured
    if configured:
        logger.warning("SECRET_KEY is a published value and is not used. The site uses its own key instead.")
    for attempt in range(tries):
        try:
            return _stored(engine)
        except Exception as error:
            logger.warning("Signing key could not be read from the database (%s).", type(error).__name__)
            if attempt + 1 < tries:
                time.sleep(wait)
    logger.warning("Using a temporary signing key. Everyone has to sign in again after a restart.")
    return secrets.token_urlsafe(64)
