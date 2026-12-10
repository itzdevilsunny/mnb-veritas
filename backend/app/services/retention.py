from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.db import VeritasAuditLog, VeritasProjectPolicy, utcnow

logger = logging.getLogger("veritas.retention")


def redact_claim_audits_preserve_digests(claim_audits: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """
    Replaces plaintext claim_text and verbatim_quote with SHA-256 digests so
    Zero-PII proof receipts and audit chain hashes stay verifiable after scrubbing.
    """
    sanitized: list[dict[str, Any]] = []
    for c in claim_audits or []:
        c_copy = dict(c)
        raw_text = c_copy.get("claim_text")
        if "claim_text_sha256" not in c_copy or not c_copy["claim_text_sha256"]:
            c_copy["claim_text_sha256"] = hashlib.sha256(str(raw_text or "").encode("utf-8")).hexdigest()
        c_copy["claim_text"] = "[REDACTED]"
        c_copy["verbatim_quote"] = None
        sanitized.append(c_copy)
    return sanitized


async def get_effective_project_policy(
    db: AsyncSession,
    org_id: str,
    project_id: str,
) -> VeritasProjectPolicy | None:
    """Fetches project privacy & retention settings for (org_id, project_id)."""
    stmt = select(VeritasProjectPolicy).where(
        VeritasProjectPolicy.org_id == org_id,
        VeritasProjectPolicy.project_id == project_id,
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def run_retention_purge(
    db: AsyncSession,
    org_id: str | None = None,
    retention_days_override: int | None = None,
) -> dict[str, Any]:
    """
    Phase 5B: Retention Purge Job.
    Scrubs plaintext query_text, answer, and claim_audits text on audit rows older than
    their configured project retention_days (or override/DEFAULT_RETENTION_DAYS), while
    preserving query_sha256, answer_sha256, answer_length, verdicts, SHA-256 audit chain,
    and RFC 9162 Merkle ledger entries intact.
    """
    settings = get_settings()
    now = datetime.now(timezone.utc)

    policy_stmt = select(VeritasProjectPolicy)
    if org_id:
        policy_stmt = policy_stmt.where(VeritasProjectPolicy.org_id == org_id)
    policies = (await db.execute(policy_stmt)).scalars().all()

    retention_map: dict[tuple[str, str], int] = {}
    for p in policies:
        if retention_days_override is not None:
            retention_map[(p.org_id, p.project_id)] = retention_days_override
        elif p.retention_days is not None:
            retention_map[(p.org_id, p.project_id)] = p.retention_days

    fallback_days = (
        retention_days_override
        if retention_days_override is not None
        else settings.DEFAULT_RETENTION_DAYS
    )

    if not retention_map and fallback_days is None:
        return {
            "status": "ok",
            "scrubbed_rows": 0,
            "policies_checked": len(policies),
            "details": "No active retention_days policy configured; 0 rows scrubbed.",
        }

    audit_stmt = select(VeritasAuditLog).where(VeritasAuditLog.content_redacted.is_(False))
    if org_id:
        audit_stmt = audit_stmt.where(VeritasAuditLog.org_id == org_id)

    candidates = (await db.execute(audit_stmt)).scalars().all()
    scrubbed_count = 0

    for row in candidates:
        row_org = getattr(row, "org_id", None) or "default_org"
        row_proj = getattr(row, "project_id", None) or "default_project"
        days = retention_map.get((row_org, row_proj), fallback_days)
        if days is None:
            continue

        row_ts = row.created_at
        if row_ts.tzinfo is None:
            row_ts = row_ts.replace(tzinfo=timezone.utc)
        cutoff = now - timedelta(days=days)
        if row_ts > cutoff:
            continue

        # Preserve cryptographic hashes and length before wiping plaintext
        if not row.query_sha256:
            row.query_sha256 = hashlib.sha256((row.query_text or "").encode("utf-8")).hexdigest()
        if not row.answer_sha256:
            row.answer_sha256 = hashlib.sha256((row.answer or "").encode("utf-8")).hexdigest()
        if row.answer_length is None:
            row.answer_length = len(row.answer or "")

        row.claim_audits = redact_claim_audits_preserve_digests(row.claim_audits)
        row.query_text = None
        row.answer = None
        row.content_redacted = True
        scrubbed_count += 1

    if scrubbed_count > 0:
        await db.commit()
        logger.info("Retention purge scrubbed plaintext content from %d expired audit records.", scrubbed_count)

    return {
        "status": "ok",
        "scrubbed_rows": scrubbed_count,
        "policies_checked": len(policies),
        "details": f"Scrubbed plaintext from {scrubbed_count} expired audit row(s) while preserving SHA-256 digests and ledger proofs.",
    }
