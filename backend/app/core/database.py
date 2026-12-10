from __future__ import annotations

import os
import sys
from collections.abc import AsyncGenerator
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool
from app.core.config import get_settings

_settings = get_settings()

# Engine creation supporting SQLite async and Render/Supabase PostgreSQL asyncpg
db_url = _settings.DATABASE_URL
if db_url.startswith("postgres://"):
    db_url = "postgresql+asyncpg://" + db_url[len("postgres://") :]
elif db_url.startswith("postgresql://") and "+asyncpg" not in db_url:
    db_url = "postgresql+asyncpg://" + db_url[len("postgresql://") :]

engine_kwargs: dict = {"echo": False, "future": True}

if db_url.startswith("sqlite"):
    engine_kwargs["connect_args"] = {"check_same_thread": False}
else:
    # Disable asyncpg prepared statement cache for Supabase PgBouncer transaction pooler compatibility
    engine_kwargs["connect_args"] = {"statement_cache_size": 0}
    if "pytest" in sys.modules or os.environ.get("PYTEST_CURRENT_TEST"):
        engine_kwargs["poolclass"] = NullPool

engine: AsyncEngine = create_async_engine(db_url, **engine_kwargs)

AsyncSessionFactory = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


async def get_db_session() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionFactory() as session:
        try:
            yield session
        finally:
            await session.close()
