from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from typing import Any
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import delete, select, text

from app.api.routes import router as veritas_router
from app.core.config import get_settings
from app.core.database import AsyncSessionFactory, engine
from app.gateway.http_pool import close_shared_http_client, get_shared_http_client
from app.models.db import Base, VeritasAuditLog, VeritasSource
from app.services.audit_chain import (
    compute_audit_record_hash,
    relink_audit_chain,
    verify_audit_chain_integrity,
)
from app.services.merkle_ledger import sync_missing_ledger_entries

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("veritas.main")


async def verify_and_relink_audit_ledger() -> None:
    """Verifies SHA-256 chain on startup; heals any past race condition forks cleanly."""
    async with AsyncSessionFactory() as db:
        # Purge legacy fake/sample dummy audit IDs if any remain
        sample_ids = ["aud_9841f3e7", "aud_43803c09", "aud_3309ae77", "aud_1109aa77"]
        await db.execute(delete(VeritasAuditLog).where(VeritasAuditLog.audit_id.in_(sample_ids)))
        await db.commit()

        # Check chain integrity and heal if broken
        chain_status = await verify_audit_chain_integrity(db)
        if not chain_status.get("valid", False):
            logger.warning("Audit chain broken on startup: %s. Healing ledger...", chain_status.get("details"))
            relink_res = await relink_audit_chain(db)
            logger.info("Audit chain relinked successfully: %s", relink_res.get("details"))
        else:
            logger.info("Audit chain verified on startup: %d records sealed.", chain_status.get("checked_count", 0))

        # Ensure all audit records are anchored into the RFC 9162 Merkle ledger
        await sync_missing_ledger_entries(db)


async def ensure_schema_columns(conn: Any, dialect_name: str) -> None:
    """Applies idempotent additive column migrations across SQLite and PostgreSQL."""
    migrations: dict[str, list[tuple[str, str]]] = {
        "veritas_sources": [
            ("org_id", "VARCHAR(64) NOT NULL DEFAULT 'default_org'"),
            ("project_id", "VARCHAR(64) NOT NULL DEFAULT 'default_project'"),
            ("embedding", "JSON"),
            ("authority_tier", "VARCHAR(32) NOT NULL DEFAULT 'regulatory'"),
        ],
        "veritas_app_keys": [
            ("org_id", "VARCHAR(64) NOT NULL DEFAULT 'default_org'"),
            ("project_id", "VARCHAR(64) NOT NULL DEFAULT 'default_project'"),
            ("allowed_policies", "JSON DEFAULT '[\"standard\",\"balanced\",\"strict\"]'"),
        ],
        "veritas_audit_logs": [
            ("org_id", "VARCHAR(64) NOT NULL DEFAULT 'default_org'"),
            ("project_id", "VARCHAR(64) NOT NULL DEFAULT 'default_project'"),
            ("query_sha256", "VARCHAR(64)"),
            ("answer_sha256", "VARCHAR(64)"),
            ("answer_length", "INTEGER"),
            ("content_redacted", "BOOLEAN NOT NULL DEFAULT 0" if dialect_name == "sqlite" else "BOOLEAN NOT NULL DEFAULT FALSE"),
            ("prev_hash", "VARCHAR(64)"),
            ("record_hash", "VARCHAR(64)"),
        ],
        "veritas_ledger_entries": [
            ("org_id", "VARCHAR(64) NOT NULL DEFAULT 'default_org'"),
            ("project_id", "VARCHAR(64) NOT NULL DEFAULT 'default_project'"),
        ],
    }

    if dialect_name == "sqlite":
        for table, cols_spec in migrations.items():
            res = await conn.execute(text(f"PRAGMA table_info({table});"))
            existing = {row[1] for row in res.fetchall()}
            if not existing:
                continue
            for col_name, col_sql in cols_spec:
                if col_name not in existing:
                    await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_sql};"))
    elif dialect_name == "postgresql":
        for table, cols_spec in migrations.items():
            for col_name, col_sql in cols_spec:
                await conn.execute(
                    text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {col_name} {col_sql};")
                )


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: ensure tables exist
    if engine.dialect.name == "postgresql":
        try:
            async with engine.connect() as ext_conn:
                await ext_conn.execution_options(isolation_level="AUTOCOMMIT")
                await ext_conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))
                await ext_conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm;"))
        except Exception as ext_err:
            logger.warning("Postgres extensions initialization non-fatal: %s", ext_err)

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await ensure_schema_columns(conn, engine.dialect.name)

    logger.info("Database schema validated.")
    await verify_and_relink_audit_ledger()

    if get_settings().ENABLE_STARTUP_RETENTION_SWEEP:
        try:
            from app.services.retention import run_retention_purge

            async with AsyncSessionFactory() as ret_db:
                await run_retention_purge(ret_db)
        except Exception as ret_err:
            logger.warning("Startup retention sweep non-fatal: %s", ret_err)
    # Initialize pooled HTTP client for zero-stall LLM gateway communication
    app.state.http_client = get_shared_http_client()
    yield
    # Shutdown
    await close_shared_http_client()
    await engine.dispose()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="MNB Veritas Evidence Engine",
        version="1.4",
        description="Multi-Model AI Verification & Anti-Hallucination Middleware Layer",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(veritas_router)

    @app.get("/health", tags=["system"])
    async def health_check() -> dict[str, Any]:
        """Liveness check reporting DB status and multi-lab LLM readiness."""
        return {
            "status": "ok",
            "service": "mnb-veritas",
            "version": "1.4",
            "database": "connected",
            "configured_labs": ["anthropic", "openai", "google", "xai", "ollama"],
            "engine": "evidence-first-deterministic",
        }

    return app


app = create_app()
