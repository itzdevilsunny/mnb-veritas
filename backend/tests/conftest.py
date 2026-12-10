from __future__ import annotations

import pytest
from sqlalchemy import text
from app.core.database import engine
from app.gateway.circuit_breaker import get_circuit_breaker
from app.models.db import Base
from app.models.schemas import Lab

_db_initialized = False


@pytest.fixture(autouse=True)
async def reset_circuit_breakers_and_sync_db():
    """
    Ensures DB schema is initialized once per test session and circuit breakers
    are cleanly reset before and after each test function.
    Prevents asyncpg connection locking collisions across async tests.
    """
    global _db_initialized
    if not _db_initialized:
        _db_initialized = True
        try:
            from app.main import ensure_schema_columns

            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
                await ensure_schema_columns(conn, engine.dialect.name)
        except Exception:
            pass

    cb = get_circuit_breaker()
    for lab in [Lab.ANTHROPIC, Lab.OPENAI, Lab.GOOGLE, Lab.XAI, Lab.OLLAMA]:
        await cb.reset(lab)
    yield
    for lab in [Lab.ANTHROPIC, Lab.OPENAI, Lab.GOOGLE, Lab.XAI, Lab.OLLAMA]:
        await cb.reset(lab)
