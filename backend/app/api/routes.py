from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
import urllib.parse
from datetime import date, datetime, timedelta, timezone
from typing import Any
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import desc, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.benchmark import BenchmarkRunRequest, BenchmarkSuiteReport, execute_forensic_benchmark
from app.services.alerting import dispatch_compliance_alert, send_test_webhook
from app.services.audit_chain import (
    clear_all_audit_records,
    delete_audit_record,
    prepare_audit_log_entry,
    relink_audit_chain,
    verify_audit_chain_integrity,
    write_audit_log,
)
from app.services.certificate import build_certificate_data, render_certificate_pdf
from app.core.auth_rate_limit import (
    AuthenticatedClient,
    generate_app_key,
    verify_authenticated_client,
)
from app.core.config import get_settings
from app.core.database import get_db_session
from app.core.supabase import get_supabase_manager
from app.gateway.circuit_breaker import get_circuit_breaker
from app.gateway.registry import build_default_router
from app.gateway.router import VeritasRouter
from app.ingestion.parser import extract_pdf_chunks
from app.services.embeddings import generate_embedding, generate_embeddings_batch
from app.models.db import (
    VeritasAppKey,
    VeritasAuditLog,
    VeritasLedgerEntry,
    VeritasProjectPolicy,
    VeritasSource,
    utcnow,
)
from app.models.schemas import (
    AppKeyCreatedResponse,
    AppKeyCreateRequest,
    AppKeyOut,
    AuditChainVerificationResponse,
    AuditLogListItem,
    BatchVerifyItemRequest,
    BatchVerifyItemResult,
    BatchVerifyRequest,
    BatchVerifyResponse,
    BatchVerifySummary,
    ClaimVerdict,
    ComplianceCertificateResponse,
    GatewayTelemetry,
    HumanReviewRequest,
    HumanReviewResponse,
    Lab,
    LedgerProofResponse,
    LedgerSnapshotResponse,
    PolicyMode,
    ProjectPolicyResponse,
    ProjectPolicyUpdateRequest,
    ProofReceiptResponse,
    PublicSigningKeyResponse,
    RetentionSweepRequest,
    RetentionSweepResponse,
    RevisionSummary,
    SourceCreateRequest,
    SourceExpiryUpdateRequest,
    SourceOut,
    Verdict,
    VerifyApiRequest,
    VerifyApiResponse,
)
from app.pipeline.s5_revision import assemble_revision_from_audits
from app.pipeline.veritas_engine import SourceDoc, VeritasPipeline
from app.services.merkle_ledger import (
    build_ledger_inclusion_proof,
    build_snapshot_signable_payload,
    compute_merkle_root,
    get_latest_snapshot_with_genesis,
    sync_missing_ledger_entries,
)
from app.services.retention import run_retention_purge
from app.services.signing import (
    get_public_key_info,
    sign_canonical_object,
    sign_proof_receipt,
)

logger = logging.getLogger("veritas.api")

router = APIRouter(prefix="/v1", tags=["veritas"])


def get_veritas_router() -> VeritasRouter:
    """Provides the multi-lab router singleton instance."""
    return build_default_router()


# =====================================================================
# PROVIDER HEALTH & CIRCUIT BREAKER ENDPOINTS
# =====================================================================

async def check_ollama_reachable(base_url: str, timeout: float = 0.4) -> bool:
    """Fast non-blocking socket reachability probe for local Ollama daemon."""
    try:
        parsed = urllib.parse.urlparse(base_url)
        host = parsed.hostname or "localhost"
        port = parsed.port or (443 if parsed.scheme == "https" else 11434)
        _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
        writer.close()
        await writer.wait_closed()
        return True
    except Exception:
        return False


@router.get("/health/providers")
async def get_providers_health(
    router_inst: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Returns live circuit breaker state and metadata for all multi-lab LLM providers."""
    status_data = await router_inst.circuit_breaker.get_all_status()
    providers_dict = status_data.get("providers", {})

    # Enrich provider metadata with configured model, engine backend, and reachability
    for lab_key, p_info in providers_dict.items():
        try:
            lab_enum = Lab(lab_key)
            provider = router_inst.providers.get(lab_enum)
            if provider:
                p_info["model"] = provider.model
                p_info["configured"] = True
                p_info["backend"] = "live_api"
                p_info["reachable"] = True
                if lab_key == "ollama":
                    base_url = getattr(provider, "base_url", None) or get_settings().OLLAMA_BASE_URL or "http://localhost:11434"
                    is_reachable = await check_ollama_reachable(base_url, timeout=0.4)
                    p_info["reachable"] = is_reachable
                    if not is_reachable:
                        p_info["state"] = "UNREACHABLE"
            else:
                p_info["model"] = ""
                p_info["configured"] = False
                p_info["backend"] = "unconfigured"
                p_info["reachable"] = False
        except Exception:
            pass

    status_data["total_configured"] = sum(1 for p in providers_dict.values() if p.get("configured", False))
    status_data["active_count"] = sum(
        1 for p in providers_dict.values()
        if p.get("configured", False) and p.get("state") == "CLOSED" and p.get("reachable", True) is not False
    )
    status_data["open_count"] = sum(
        1 for p in providers_dict.values()
        if p.get("state") in ("OPEN", "UNREACHABLE")
    )
    status_data["half_open_count"] = sum(
        1 for p in providers_dict.values()
        if p.get("state") == "HALF_OPEN"
    )
    return status_data


@router.post("/health/providers/{lab}/reset")
async def reset_provider_circuit(
    lab: str,
    router_inst: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Manually resets the circuit breaker for a given lab to CLOSED."""
    try:
        lab_enum = Lab(lab.lower())
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid lab '{lab}'. Must be one of: anthropic, openai, google, xai, ollama.",
        )

    await router_inst.circuit_breaker.reset(lab_enum)
    return {
        "status": "ok",
        "message": f"Circuit for {lab_enum.value} reset to CLOSED.",
        "lab": lab_enum.value,
        "state": "CLOSED",
    }


@router.post("/health/circuits/reset")
@router.post("/health/providers/reset-all")
async def reset_all_provider_circuits(
    router_inst: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Manually resets all provider circuit breakers to CLOSED and clears failure diagnostics."""
    await router_inst.circuit_breaker.reset_all()
    router_inst.last_failure_reason = None
    return {
        "status": "ok",
        "message": "All provider circuit breakers reset to CLOSED.",
        "active_count": len(router_inst.providers),
    }


@router.get("/health/supabase")
async def get_supabase_health(
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Returns live connection and health status for Supabase integration."""
    mgr = get_supabase_manager()
    return await mgr.check_health()


def _serialize_source(row: VeritasSource, ref_date: date | None = None) -> SourceOut:
    today = ref_date or date.today()
    valid = row.is_active and (today >= row.valid_from) and (
        row.valid_until is None or today <= row.valid_until
    )
    meta = row.metadata_json or {}
    return SourceOut(
        id=row.id,
        doc_id=row.doc_id,
        title=row.title,
        text=row.text,
        valid_from=row.valid_from,
        valid_until=row.valid_until,
        is_primary=row.is_primary,
        is_active=row.is_active,
        is_currently_valid=valid,
        authority_tier=getattr(row, "authority_tier", "regulatory") or "regulatory",
        has_embedding=bool(row.embedding),
        page_count=meta.get("total_pages"),
        chunk_count=meta.get("chunk_index"),
        created_at=row.created_at,
    )


# =====================================================================
# SOURCE MANAGEMENT ENDPOINTS
# =====================================================================

@router.get("/sources", response_model=list[SourceOut])
async def list_sources(
    include_inactive: bool = False,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> list[SourceOut]:
    stmt = (
        select(VeritasSource)
        .where(VeritasSource.org_id == client.org_id)
        .order_by(desc(VeritasSource.is_primary), desc(VeritasSource.created_at))
    )
    if not include_inactive:
        stmt = stmt.where(VeritasSource.is_active.is_(True))
    rows = (await db.execute(stmt)).scalars().all()
    return [_serialize_source(r) for r in rows]


@router.post("/sources", response_model=SourceOut, status_code=status.HTTP_201_CREATED)
async def upsert_source(
    payload: SourceCreateRequest,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> SourceOut:
    if payload.valid_until is not None and payload.valid_until < payload.valid_from:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="valid_until cannot precede valid_from",
        )

    tier = str(getattr(payload, "authority_tier", "regulatory") or "regulatory")
    embedding = payload.embedding
    if embedding is None:
        embedding = await generate_embedding(payload.text)

    existing = (
        await db.execute(select(VeritasSource).where(VeritasSource.doc_id == payload.doc_id))
    ).scalar_one_or_none()

    if existing:
        if (existing.org_id or "default_org") != client.org_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Source '{payload.doc_id}' belongs to another organization.",
            )
        existing.title = payload.title
        existing.text = payload.text
        existing.valid_from = payload.valid_from
        existing.valid_until = payload.valid_until
        existing.is_primary = payload.is_primary
        existing.is_active = True
        existing.authority_tier = tier
        existing.metadata_json = payload.metadata
        if embedding is not None:
            existing.embedding = embedding
        await db.commit()
        await db.refresh(existing)
        return _serialize_source(existing)

    row = VeritasSource(
        org_id=client.org_id,
        project_id=client.project_id,
        doc_id=payload.doc_id,
        title=payload.title,
        text=payload.text,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        is_primary=payload.is_primary,
        is_active=True,
        authority_tier=tier,
        embedding=embedding,
        metadata_json=payload.metadata,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _serialize_source(row)


@router.patch("/sources/{doc_id}/expiry", response_model=SourceOut)
async def update_source_expiry(
    doc_id: str,
    payload: SourceExpiryUpdateRequest,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> SourceOut:
    row = (
        await db.execute(select(VeritasSource).where(VeritasSource.doc_id == doc_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Source {doc_id} not found")
    if (row.org_id or "default_org") != client.org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Access denied to source {doc_id}")

    if payload.valid_until is not None and payload.valid_until < row.valid_from:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="valid_until cannot precede valid_from")

    if payload.valid_until is not None:
        row.valid_until = payload.valid_until
    if payload.is_active is not None:
        row.is_active = payload.is_active

    await db.commit()
    await db.refresh(row)
    return _serialize_source(row)


@router.delete("/sources/cleanup-test-data", status_code=status.HTTP_200_OK)
async def cleanup_test_data(
    prefix: str = Query(default="", description="Optional custom prefix to delete, or deletes all default test prefixes"),
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """
    Cleans up synthetic test sources and associated audit logs generated during smoke/workflow/stress tests
    scoped cleanly to the authenticated organization.
    """
    from sqlalchemy import or_

    test_prefixes = ["SMOKE-", "WF_TEST_", "TEMP_", "ADVERSARIAL_"]
    if prefix:
        test_prefixes.append(prefix)

    conditions = [VeritasSource.doc_id.startswith(p) for p in test_prefixes]
    source_stmt = select(VeritasSource).where(
        VeritasSource.org_id == client.org_id,
        or_(*conditions),
    )
    sources_to_delete = (await db.execute(source_stmt)).scalars().all()
    count_sources = len(sources_to_delete)

    for s in sources_to_delete:
        await db.delete(s)

    # Clean synthetic test audit records scoped to org
    audit_conditions = [
        VeritasAuditLog.audit_id.startswith("smoke_"),
        VeritasAuditLog.audit_id.startswith("wf_"),
        VeritasAuditLog.audit_id.startswith("test_"),
        VeritasAuditLog.query_text.ilike("%smoke test%"),
        VeritasAuditLog.query_text.ilike("%standing deposit facility%"),
    ]
    audit_stmt = select(VeritasAuditLog).where(
        VeritasAuditLog.org_id == client.org_id,
        or_(*audit_conditions),
    )
    audits_to_delete = (await db.execute(audit_stmt)).scalars().all()
    count_audits = len(audits_to_delete)

    for a in audits_to_delete:
        await db.delete(a)

    await db.commit()
    return {
        "status": "ok",
        "message": f"Cleaned up {count_sources} test sources and {count_audits} test audit logs.",
        "deleted_sources_count": count_sources,
        "deleted_audits_count": count_audits,
    }


@router.delete("/sources/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def archive_source(
    doc_id: str,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> None:
    row = (
        await db.execute(select(VeritasSource).where(VeritasSource.doc_id == doc_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Source {doc_id} not found")
    if (row.org_id or "default_org") != client.org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Access denied to source {doc_id}")
    row.is_active = False
    await db.commit()


@router.post("/sources/seed-presets", response_model=list[SourceOut])
async def seed_regulatory_presets(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> list[SourceOut]:
    """Seeds official regulatory gazette circulars into active truth corpus."""
    presets = [
        {
            "doc_id": "doc_rbi_cyber_2026",
            "title": "RBI Master Direction on Cyber Security & Digital Payment Controls 2026",
            "text": "All regulated payment entities must enforce zero-trust identity architecture with maximum transaction velocity limits of ₹2,00,000 per hour for newly onboarded digital accounts during FY 2026-27.",
            "valid_from": date(2026, 1, 1),
            "valid_until": date(2028, 3, 31),
            "is_primary": True,
            "authority_tier": "regulatory",
        },
        {
            "doc_id": "doc_sebi_esg_brsr_2026",
            "title": "SEBI Circular on Business Responsibility and Sustainability Reporting (BRSR Core)",
            "text": "Top 1000 listed entities by market capitalization must obtain reasonable assurance on BRSR Core indicators covering minimum 75 percent value chain footprints by end of FY 2026-27.",
            "valid_from": date(2026, 2, 1),
            "valid_until": date(2027, 12, 31),
            "is_primary": True,
            "authority_tier": "regulatory",
        },
    ]
    out: list[SourceOut] = []
    for p in presets:
        existing = (await db.execute(select(VeritasSource).where(VeritasSource.doc_id == p["doc_id"]))).scalar_one_or_none()
        if existing:
            if (existing.org_id or "default_org") != client.org_id:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-organization preset collision")
            existing.title = p["title"]
            existing.text = p["text"]
            existing.valid_from = p["valid_from"]
            existing.valid_until = p["valid_until"]
            existing.is_primary = p["is_primary"]
            existing.is_active = True
            row = existing
        else:
            row = VeritasSource(org_id=client.org_id, project_id=client.project_id, **p)
            db.add(row)
        await db.commit()
        await db.refresh(row)
        out.append(_serialize_source(row))
    return out


# =====================================================================
# PDF UPLOAD & RECURSIVE CHUNKING
# =====================================================================

class UploadedChunkSummary(BaseModel):
    doc_id: str
    page_number: int
    chunk_index: int
    char_count: int
    preview: str


class PdfUploadResponse(BaseModel):
    base_doc_id: str
    title: str
    filename: str
    sha256: str
    total_pages: int
    chunks_created: int
    valid_from: date
    valid_until: date | None
    is_primary: bool
    authority_tier: str = "regulatory"
    chunks: list[UploadedChunkSummary]


@router.post("/sources/upload", response_model=PdfUploadResponse, status_code=status.HTTP_201_CREATED)
async def upload_pdf_source(
    file: UploadFile = File(..., description="Official PDF truth document"),
    base_doc_id: str = Form(..., min_length=2, max_length=64),
    title: str = Form(..., min_length=2, max_length=255),
    valid_from: date = Form(...),
    valid_until: date | None = Form(default=None),
    is_primary: bool = Form(default=True),
    authority_tier: str = Form(default="regulatory"),
    max_chars: int = Form(default=1800, ge=400, le=6000),
    overlap_chars: int = Form(default=200, ge=0, le=1000),
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> PdfUploadResponse:
    settings = get_settings()
    filename = file.filename or "uploaded.pdf"

    if not filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only valid PDF documents (.pdf) can be uploaded for chunking.",
        )

    content = await file.read()
    if len(content) > settings.MAX_PDF_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds maximum allowed size of {settings.MAX_PDF_BYTES // (1024*1024)}MB",
        )

    file_sha256 = hashlib.sha256(content).hexdigest()
    clean_base_id = base_doc_id.strip()

    try:
        total_pages, chunks = extract_pdf_chunks(
            pdf_bytes=content,
            base_doc_id=clean_base_id,
            base_title=title.strip(),
            max_chars=max_chars,
            overlap_chars=overlap_chars,
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Failed to parse and chunk PDF: {str(e)}",
        )

    if not chunks:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The uploaded PDF contained no extractable textual content.",
        )
    summaries: list[UploadedChunkSummary] = []
    chunk_embeddings = await generate_embeddings_batch([c.text for c in chunks])

    for chunk, emb in zip(chunks, chunk_embeddings):
        existing = (
            await db.execute(select(VeritasSource).where(VeritasSource.doc_id == chunk.doc_id))
        ).scalar_one_or_none()

        chunk_title = f"{title.strip()} [p.{chunk.page_number} c.{chunk.chunk_index}]"
        meta = {
            "source_type": "pdf_chunk",
            "filename": filename,
            "sha256": file_sha256,
            "page_number": chunk.page_number,
            "chunk_index": chunk.chunk_index,
            "char_count": chunk.char_count,
            "total_pages": total_pages,
            "base_doc_id": clean_base_id,
        }

        if existing:
            if (existing.org_id or "default_org") != client.org_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Chunk '{chunk.doc_id}' belongs to another organization.",
                )
            existing.title = chunk_title
            existing.text = chunk.text
            existing.valid_from = valid_from
            existing.valid_until = valid_until
            existing.is_primary = is_primary
            existing.is_active = True
            existing.authority_tier = authority_tier
            existing.embedding = emb
            existing.metadata_json = meta
        else:
            db.add(
                VeritasSource(
                    org_id=client.org_id,
                    project_id=client.project_id,
                    doc_id=chunk.doc_id,
                    title=chunk_title,
                    text=chunk.text,
                    valid_from=valid_from,
                    valid_until=valid_until,
                    is_primary=is_primary,
                    is_active=True,
                    authority_tier=authority_tier,
                    embedding=emb,
                    metadata_json=meta,
                )
            )

        summaries.append(
            UploadedChunkSummary(
                doc_id=chunk.doc_id,
                page_number=chunk.page_number,
                chunk_index=chunk.chunk_index,
                char_count=chunk.char_count,
                preview=chunk.text[:140] + ("..." if len(chunk.text) > 140 else ""),
            )
        )

    await db.commit()

    return PdfUploadResponse(
        base_doc_id=clean_base_id,
        title=title.strip(),
        filename=filename,
        sha256=file_sha256,
        total_pages=total_pages,
        chunks_created=len(summaries),
        valid_from=valid_from,
        valid_until=valid_until,
        is_primary=is_primary,
        authority_tier=authority_tier,
        chunks=summaries,
    )


# =====================================================================
# 5-STAGE VERIFICATION & PERSISTENT AUDIT LOG
# =====================================================================

@router.post("/verify", response_model=VerifyApiResponse)
async def verify_query(
    payload: VerifyApiRequest,
    db: AsyncSession = Depends(get_db_session),
    llm_router: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> VerifyApiResponse:
    start_time = time.perf_counter()

    # Enforce Layer 1 Auth Scoped Policy Profiles
    if payload.policy.value not in client.allowed_policies:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"API key '{client.key_prefix}' is restricted to policy profiles: {client.allowed_policies}. Policy '{payload.policy.value}' is not permitted.",
        )

    # 1. Fetch active truth sources from database strictly scoped to org_id
    stmt = select(VeritasSource).where(
        VeritasSource.is_active.is_(True),
        VeritasSource.org_id == client.org_id,
    )
    if payload.source_ids:
        stmt = stmt.where(VeritasSource.doc_id.in_(payload.source_ids))
    db_rows = (await db.execute(stmt)).scalars().all()

    query_emb = await generate_embedding(payload.query)

    merged_sources: dict[str, SourceDoc] = {
        r.doc_id: SourceDoc(
            doc_id=r.doc_id,
            title=r.title,
            text=r.text,
            valid_from=r.valid_from,
            valid_until=r.valid_until,
            is_primary=r.is_primary,
            authority_tier=getattr(r, "authority_tier", "regulatory") or "regulatory",
            metadata=r.metadata_json,
            embedding=r.embedding,
        )
        for r in db_rows
    }

    # 2. Merge optional inline test sources (from workbench input)
    if payload.inline_sources:
        for s in payload.inline_sources:
            merged_sources[s.doc_id] = SourceDoc(
                doc_id=s.doc_id,
                title=s.title,
                text=s.text,
                valid_from=s.valid_from,
                valid_until=s.valid_until,
                is_primary=s.is_primary,
                authority_tier=getattr(s, "authority_tier", "regulatory") or "regulatory",
                metadata=s.metadata,
                embedding=s.embedding,
            )

    # 3. Execute 5-Stage Verification Engine
    pipeline = VeritasPipeline(router=llm_router, sources=list(merged_sources.values()))
    report = await pipeline.run(
        query=payload.query,
        policy=payload.policy,
        preferred_labs=payload.preferred_labs,
        ref_date=payload.reference_date,
        source_ids=payload.source_ids,
        query_embedding=query_emb,
        include_revision=False,
    )

    elapsed_ms = int((time.perf_counter() - start_time) * 1000)

    # 4. Zero-PII Telemetry Logging (Prompts & sensitive texts are excluded)
    audit_id = f"aud_{hashlib.sha256(f'{payload.query}_{time.time()}'.encode()).hexdigest()[:8]}"
    last_moe = getattr(llm_router, "last_telemetry", None)
    resolved_circuit_state = (
        "OPEN"
        if report.model_used == "provider_exhausted"
        else (last_moe.circuit_state if last_moe else "CLOSED")
    )
    temporal_status = (
        "N/A"
        if len(report.claim_audits) == 0
        else ("EXPIRED_FLAGGED" if any(c.source_expired for c in report.claim_audits) else "VALID")
    )

    resolved_failure_reason = getattr(llm_router, "last_failure_reason", None) or getattr(report, "failure_reason", None)
    telemetry = GatewayTelemetry(
        primary_model=report.model_used,
        auditor_model=report.auditor_model_used,
        moe_route=last_moe.moe_route.value if last_moe else "deterministic_veto",
        circuit_state=resolved_circuit_state,
        failover_triggered=getattr(llm_router, "last_failover_occurred", False),
        latency_ms=elapsed_ms,
        prompt_tokens=report.tokens_in,
        completion_tokens=report.tokens_out,
        estimated_cost_usd=report.estimated_cost_usd,
        numeric_concord_pct=report.numeric_concord_pct,
        temporal_bound=temporal_status,
        failure_reason=resolved_failure_reason,
    )

    # 5. Persist audit log with tamper-evident SHA-256 chain linkage & tenant isolation
    claim_dicts = [c.model_dump(mode="json") for c in report.claim_audits]
    audit_entry = await prepare_audit_log_entry(
        db,
        audit_id=audit_id,
        query_text=payload.query,
        verdict=report.verdict.value,
        answer=report.answer,
        policy_applied=payload.policy.value,
        primary_model=report.model_used,
        auditor_model=report.auditor_model_used,
        failover_triggered=telemetry.failover_triggered,
        latency_ms=elapsed_ms,
        estimated_cost_usd=report.estimated_cost_usd,
        claim_audits=claim_dicts,
        warnings=report.warnings,
        created_at=datetime.now(timezone.utc),
        org_id=client.org_id,
        project_id=client.project_id,
        no_content_mode=client.no_content_mode,
    )

    # Phase 2B: Deterministic Code-Assembled Revision + Automatic Re-Verification Pass
    revision: RevisionSummary | None = None
    parent_audit_ref: str | None = None
    if payload.include_revision:
        revision = assemble_revision_from_audits(report.claim_audits)
        if revision.revised_answer and (revision.citations or revision.marked_unverified):
            reverify_start = time.perf_counter()
            reverify_report = await pipeline.run(
                query=revision.revised_answer,
                policy=payload.policy,
                preferred_labs=payload.preferred_labs,
                ref_date=payload.reference_date,
                source_ids=payload.source_ids,
                query_embedding=query_emb,
                include_revision=False,
            )
            reverify_ms = int((time.perf_counter() - reverify_start) * 1000)
            reverify_audit_id = f"aud_{hashlib.sha256(f'rev_{audit_id}_{time.time()}'.encode()).hexdigest()[:8]}"
            await prepare_audit_log_entry(
                db,
                audit_id=reverify_audit_id,
                query_text=revision.revised_answer,
                verdict=reverify_report.verdict.value,
                answer=reverify_report.answer,
                policy_applied=payload.policy.value,
                primary_model=reverify_report.model_used,
                auditor_model=reverify_report.auditor_model_used,
                failover_triggered=getattr(llm_router, "last_failover_occurred", False),
                latency_ms=reverify_ms,
                estimated_cost_usd=reverify_report.estimated_cost_usd,
                claim_audits=[c.model_dump(mode="json") for c in reverify_report.claim_audits],
                warnings=[f"parent_audit_id:{audit_id}", *reverify_report.warnings],
                created_at=datetime.now(timezone.utc),
                org_id=client.org_id,
                project_id=client.project_id,
                no_content_mode=client.no_content_mode,
            )
            revision.reverify_audit_id = reverify_audit_id
            revision.reverify_verdict = reverify_report.verdict
            revision.reverify_decision = reverify_report.verdict.decision_label
            revision.zero_contradictions_confirmed = not any(
                c.claim_verdict == ClaimVerdict.CONTRADICTED for c in reverify_report.claim_audits
            )
            parent_audit_ref = audit_id
        else:
            revision.zero_contradictions_confirmed = not bool(revision.removed_contradictions)

    settings = get_settings()
    if report.verdict in {Verdict.ABSTAIN, Verdict.QUALIFY} and settings.COMPLIANCE_WEBHOOK_URL:
        asyncio.create_task(
            dispatch_compliance_alert(
                event_type=f"VERDICT_{report.verdict.value}",
                audit_id=audit_id,
                query_text=payload.query,
                verdict=report.verdict.value,
                policy_applied=payload.policy.value,
                reasons=report.warnings,
                model=report.model_used,
            )
        )

    return VerifyApiResponse(
        audit_id=audit_id,
        verdict=report.verdict,
        decision=report.verdict.decision_label,
        answer=report.answer,
        policy_applied=payload.policy,
        examiner_mode=report.examiner_mode,
        calibrated_confidence=None,
        telemetry=telemetry,
        claim_audits=report.claim_audits,
        warnings=report.warnings,
        revision=revision,
        parent_audit_id=parent_audit_ref,
        created_at=audit_entry.created_at,
    )


@router.post("/verify/stream")
async def verify_query_stream(
    payload: VerifyApiRequest,
    db: AsyncSession = Depends(get_db_session),
    llm_router: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
):
    """
    Streams Server-Sent Events (SSE) detailing each pipeline stage in real-time,
    ending with the full verification report and persisting telemetry to the audit log.
    """
    # Enforce Layer 1 Auth Scoped Policy Profiles
    if payload.policy.value not in client.allowed_policies:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"API key '{client.key_prefix}' is restricted to policy profiles: {client.allowed_policies}. Policy '{payload.policy.value}' is not permitted.",
        )
    db_sources = (
        await db.execute(
            select(VeritasSource).where(
                VeritasSource.is_active == True,
                VeritasSource.org_id == client.org_id,
            )
        )
    ).scalars().all()
    query_emb = await generate_embedding(payload.query)

    merged_sources: dict[str, SourceDoc] = {}
    for s in db_sources:
        merged_sources[s.doc_id] = SourceDoc(
            doc_id=s.doc_id,
            title=s.title,
            text=s.text,
            valid_from=s.valid_from,
            valid_until=s.valid_until,
            is_primary=s.is_primary,
            authority_tier=getattr(s, "authority_tier", "regulatory") or "regulatory",
            metadata=s.metadata_json or {},
            embedding=getattr(s, "embedding", None),
        )

    if payload.inline_sources:
        for s in payload.inline_sources:
            merged_sources[s.doc_id] = SourceDoc(
                doc_id=s.doc_id,
                title=s.title,
                text=s.text,
                valid_from=s.valid_from,
                valid_until=s.valid_until,
                is_primary=s.is_primary,
                authority_tier=getattr(s, "authority_tier", "regulatory") or "regulatory",
                metadata=s.metadata,
                embedding=s.embedding,
            )

    start_time = time.perf_counter()
    pipeline = VeritasPipeline(router=llm_router, sources=list(merged_sources.values()))

    async def event_generator():
        final_event = None
        async for event in pipeline.run_stream(
            query=payload.query,
            policy=payload.policy,
            preferred_labs=payload.preferred_labs,
            ref_date=payload.reference_date,
            source_ids=payload.source_ids,
            query_embedding=query_emb,
        ):
            final_event = event
            yield f"data: {json.dumps(event, default=str)}\n\n"

        if final_event and final_event.get("stage") == 5:
            elapsed_ms = int((time.perf_counter() - start_time) * 1000)
            rep = final_event.get("report", {})
            audit_id = f"aud_{hashlib.sha256(f'{payload.query}_{time.time()}'.encode()).hexdigest()[:8]}"
            claim_audits_raw = rep.get("claim_audits", [])
            last_moe = getattr(llm_router, "last_telemetry", None)
            resolved_failure_reason = getattr(llm_router, "last_failure_reason", None) or rep.get("failure_reason")
            telemetry = GatewayTelemetry(
                primary_model=rep.get("model_used", "unknown"),
                auditor_model=rep.get("auditor_model_used"),
                moe_route=last_moe.moe_route.value if last_moe else "fast_extraction",
                circuit_state=last_moe.circuit_state if last_moe else ("OPEN" if rep.get("model_used") == "provider_exhausted" else "CLOSED"),
                failover_triggered=getattr(llm_router, "last_failover_occurred", False),
                latency_ms=elapsed_ms,
                prompt_tokens=rep.get("tokens_in", 0),
                completion_tokens=rep.get("tokens_out", 0),
                estimated_cost_usd=rep.get("estimated_cost_usd", 0.0),
                numeric_concord_pct=rep.get("numeric_concord_pct", 100.0),
                temporal_bound="VALID" if not any(c.get("source_expired") for c in claim_audits_raw) else "EXPIRED_FLAGGED",
                failure_reason=resolved_failure_reason,
            )
            audit_entry = await prepare_audit_log_entry(
                db,
                audit_id=audit_id,
                query_text=payload.query,
                verdict=rep.get("verdict", "ABSTAIN"),
                answer=rep.get("answer", ""),
                policy_applied=payload.policy.value,
                primary_model=telemetry.primary_model,
                auditor_model=telemetry.auditor_model,
                failover_triggered=telemetry.failover_triggered,
                latency_ms=elapsed_ms,
                estimated_cost_usd=rep.get("estimated_cost_usd", 0.0),
                claim_audits=claim_audits_raw,
                warnings=rep.get("warnings", []),
                created_at=datetime.now(timezone.utc),
                org_id=client.org_id,
                project_id=client.project_id,
                no_content_mode=client.no_content_mode,
            )

            revision_dict = None
            parent_audit_ref = None
            if payload.include_revision:
                from app.models.schemas import ClaimAuditResult as _ClaimAuditResult

                parsed_audits = [_ClaimAuditResult.model_validate(c) for c in claim_audits_raw]
                rev = assemble_revision_from_audits(parsed_audits)
                if rev.revised_answer and (rev.citations or rev.marked_unverified):
                    reverify_report = await pipeline.run(
                        query=rev.revised_answer,
                        policy=payload.policy,
                        preferred_labs=payload.preferred_labs,
                        ref_date=payload.reference_date,
                        source_ids=payload.source_ids,
                        query_embedding=query_emb,
                        include_revision=False,
                    )
                    reverify_audit_id = f"aud_{hashlib.sha256(f'rev_{audit_id}_{time.time()}'.encode()).hexdigest()[:8]}"
                    await prepare_audit_log_entry(
                        db,
                        audit_id=reverify_audit_id,
                        query_text=rev.revised_answer,
                        verdict=reverify_report.verdict.value,
                        answer=reverify_report.answer,
                        policy_applied=payload.policy.value,
                        primary_model=reverify_report.model_used,
                        auditor_model=reverify_report.auditor_model_used,
                        failover_triggered=getattr(llm_router, "last_failover_occurred", False),
                        latency_ms=0,
                        estimated_cost_usd=reverify_report.estimated_cost_usd,
                        claim_audits=[c.model_dump(mode="json") for c in reverify_report.claim_audits],
                        warnings=[f"parent_audit_id:{audit_id}", *reverify_report.warnings],
                        created_at=datetime.now(timezone.utc),
                        org_id=client.org_id,
                        project_id=client.project_id,
                        no_content_mode=client.no_content_mode,
                    )
                    rev.reverify_audit_id = reverify_audit_id
                    rev.reverify_verdict = reverify_report.verdict
                    rev.reverify_decision = reverify_report.verdict.decision_label
                    rev.zero_contradictions_confirmed = not any(
                        c.claim_verdict == ClaimVerdict.CONTRADICTED for c in reverify_report.claim_audits
                    )
                    parent_audit_ref = audit_id
                else:
                    rev.zero_contradictions_confirmed = not bool(rev.removed_contradictions)
                revision_dict = rev.model_dump()

            verdict_val = rep.get("verdict")
            decision_val = rep.get("decision") or (Verdict(verdict_val).decision_label if verdict_val else None)
            result_out = {
                "audit_id": audit_id,
                "verdict": verdict_val,
                "decision": decision_val,
                "answer": rep.get("answer"),
                "policy_applied": payload.policy.value,
                "examiner_mode": rep.get("examiner_mode", "llm"),
                "calibrated_confidence": None,
                "telemetry": telemetry.model_dump(),
                "claim_audits": claim_audits_raw,
                "warnings": rep.get("warnings", []),
                "revision": revision_dict,
                "parent_audit_id": parent_audit_ref,
                "created_at": audit_entry.created_at.isoformat(),
            }
            yield f"data: {json.dumps({'stage': 5, 'name': 'COMPLETE', 'progress': 100, 'result': result_out}, default=str)}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@router.post("/verify/batch", response_model=BatchVerifyResponse)
async def verify_batch(
    payload: BatchVerifyRequest,
    db: AsyncSession = Depends(get_db_session),
    llm_router: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> BatchVerifyResponse:
    """
    Executes bounded concurrent verification over a batch of queries (up to 50 items).
    Applies per-key rate limiting & policy permissions, collects individual verification
    reports, preserves unbroken SHA-256 audit chain linkage, and aggregates telemetry.
    """
    # 1. Enforce Auth Scoped Policy Profiles across all items
    requested_policies = {item.policy.value if item.policy else payload.policy.value for item in payload.items}
    for pol in requested_policies:
        if pol not in client.allowed_policies:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"API key '{client.key_prefix}' is restricted to policy profiles: {client.allowed_policies}. Policy '{pol}' is not permitted.",
            )

    # 2. Fetch active truth sources strictly scoped to client organization
    stmt = select(VeritasSource).where(
        VeritasSource.is_active.is_(True),
        VeritasSource.org_id == client.org_id,
    )
    db_rows = (await db.execute(stmt)).scalars().all()
    all_sources: dict[str, SourceDoc] = {
        r.doc_id: SourceDoc(
            doc_id=r.doc_id,
            title=r.title,
            text=r.text,
            valid_from=r.valid_from,
            valid_until=r.valid_until,
            is_primary=r.is_primary,
            authority_tier=getattr(r, "authority_tier", "regulatory") or "regulatory",
            metadata=r.metadata_json,
            embedding=r.embedding,
        )
        for r in db_rows
    }

    # 3. Concurrently verify items with bounded concurrency semaphore
    sem = asyncio.Semaphore(payload.concurrency_limit)

    async def _process_item(
        idx: int, item: BatchVerifyItemRequest
    ) -> tuple[int, BatchVerifyItemRequest, VerifyApiResponse | None, Any | None, str | None]:
        async with sem:
            item_start = time.perf_counter()
            try:
                item_policy = item.policy or payload.policy
                item_labs = item.preferred_labs or payload.preferred_labs
                item_ref_date = item.reference_date or payload.reference_date
                item_source_ids = item.source_ids or payload.source_ids

                if item_source_ids:
                    item_sources = [s for doc_id, s in all_sources.items() if doc_id in item_source_ids]
                else:
                    item_sources = list(all_sources.values())

                query_emb = await generate_embedding(item.query)
                pipeline = VeritasPipeline(router=llm_router, sources=item_sources)
                report = await pipeline.run(
                    query=item.query,
                    policy=item_policy,
                    preferred_labs=item_labs,
                    ref_date=item_ref_date,
                    source_ids=item_source_ids,
                    query_embedding=query_emb,
                )

                elapsed_ms = int((time.perf_counter() - item_start) * 1000)
                audit_id = f"aud_{hashlib.sha256(f'{item.query}_{time.time()}_{idx}'.encode()).hexdigest()[:8]}"
                last_moe = getattr(llm_router, "last_telemetry", None)
                resolved_circuit_state = (
                    "OPEN"
                    if report.model_used == "provider_exhausted"
                    else (last_moe.circuit_state if last_moe else "CLOSED")
                )
                temporal_status = (
                    "N/A"
                    if len(report.claim_audits) == 0
                    else ("EXPIRED_FLAGGED" if any(c.source_expired for c in report.claim_audits) else "VALID")
                )
                resolved_failure_reason = getattr(llm_router, "last_failure_reason", None) or getattr(report, "failure_reason", None)
                telemetry = GatewayTelemetry(
                    primary_model=report.model_used,
                    auditor_model=report.auditor_model_used,
                    moe_route=last_moe.moe_route.value if last_moe else "deterministic_veto",
                    circuit_state=resolved_circuit_state,
                    failover_triggered=getattr(llm_router, "last_failover_occurred", False),
                    latency_ms=elapsed_ms,
                    prompt_tokens=report.tokens_in,
                    completion_tokens=report.tokens_out,
                    estimated_cost_usd=report.estimated_cost_usd,
                    numeric_concord_pct=report.numeric_concord_pct,
                    temporal_bound=temporal_status,
                    failure_reason=resolved_failure_reason,
                )
                created_at = datetime.now(timezone.utc)
                verify_res = VerifyApiResponse(
                    audit_id=audit_id,
                    verdict=report.verdict,
                    answer=report.answer,
                    policy_applied=item_policy,
                    telemetry=telemetry,
                    claim_audits=report.claim_audits,
                    warnings=report.warnings,
                    created_at=created_at,
                )
                return (idx, item, verify_res, report, None)
            except Exception as e:
                logger.exception("Error processing batch item %s: %s", idx, e)
                return (idx, item, None, None, str(e))

    tasks = [_process_item(i, it) for i, it in enumerate(payload.items)]
    raw_results = await asyncio.gather(*tasks)
    sorted_results = sorted(raw_results, key=lambda x: x[0])

    # 4. Sequentially persist audit logs to guarantee unbroken SHA-256 chain
    results: list[BatchVerifyItemResult] = []
    approved_count = 0
    abstained_count = 0
    qualified_count = 0
    escalated_count = 0
    error_count = 0
    total_latency_ms = 0
    total_cost_usd = 0.0

    settings = get_settings()
    batch_base_time = datetime.now(timezone.utc)

    for idx, item, verify_res, report, error_msg in sorted_results:
        if error_msg or not verify_res or not report:
            error_count += 1
            results.append(
                BatchVerifyItemResult(
                    index=idx,
                    item_id=item.item_id,
                    success=False,
                    error=error_msg or "Verification processing failed",
                )
            )
            continue

        item_persisted_time = batch_base_time + timedelta(milliseconds=idx * 10)
        verify_res.created_at = item_persisted_time
        claim_dicts = [c.model_dump(mode="json") for c in report.claim_audits]
        await prepare_audit_log_entry(
            db,
            audit_id=verify_res.audit_id,
            query_text=item.query,
            verdict=verify_res.verdict.value,
            answer=verify_res.answer,
            policy_applied=verify_res.policy_applied.value,
            primary_model=verify_res.telemetry.primary_model,
            auditor_model=verify_res.telemetry.auditor_model,
            failover_triggered=verify_res.telemetry.failover_triggered,
            latency_ms=verify_res.telemetry.latency_ms,
            estimated_cost_usd=verify_res.telemetry.estimated_cost_usd,
            claim_audits=claim_dicts,
            warnings=verify_res.warnings,
            created_at=item_persisted_time,
            org_id=client.org_id,
            project_id=client.project_id,
            no_content_mode=client.no_content_mode,
        )

        if verify_res.verdict == Verdict.APPROVE:
            approved_count += 1
        elif verify_res.verdict == Verdict.ABSTAIN:
            abstained_count += 1
        elif verify_res.verdict == Verdict.QUALIFY:
            qualified_count += 1
        elif verify_res.verdict == Verdict.ESCALATE:
            escalated_count += 1

        total_latency_ms += verify_res.telemetry.latency_ms
        total_cost_usd += verify_res.telemetry.estimated_cost_usd

        results.append(
            BatchVerifyItemResult(
                index=idx,
                item_id=item.item_id,
                success=True,
                result=verify_res,
            )
        )

        if verify_res.verdict in {Verdict.ABSTAIN, Verdict.QUALIFY} and settings.COMPLIANCE_WEBHOOK_URL:
            asyncio.create_task(
                dispatch_compliance_alert(
                    event_type=f"VERDICT_{verify_res.verdict.value}",
                    audit_id=verify_res.audit_id,
                    query_text=item.query,
                    verdict=verify_res.verdict.value,
                    policy_applied=verify_res.policy_applied.value,
                    reasons=verify_res.warnings,
                    model=verify_res.telemetry.primary_model,
                )
            )

    summary = BatchVerifySummary(
        total_items=len(payload.items),
        approved_count=approved_count,
        abstained_count=abstained_count,
        qualified_count=qualified_count,
        escalated_count=escalated_count,
        error_count=error_count,
        total_latency_ms=total_latency_ms,
        total_cost_usd=round(total_cost_usd, 6),
    )

    return BatchVerifyResponse(summary=summary, results=results)


# =====================================================================
# AUDIT LOG QUERY ENDPOINTS
# =====================================================================

@router.get("/audits", response_model=list[AuditLogListItem])
async def list_audits(
    verdict: str | None = Query(default=None, description="Filter by APPROVE, QUALIFY, ABSTAIN, ESCALATE"),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> list[AuditLogListItem]:
    stmt = (
        select(VeritasAuditLog)
        .where(VeritasAuditLog.org_id == client.org_id)
        .order_by(desc(VeritasAuditLog.created_at))
        .limit(limit)
    )
    if verdict:
        stmt = stmt.where(VeritasAuditLog.verdict == verdict.upper())

    rows = (await db.execute(stmt)).scalars().all()
    return [
        AuditLogListItem(
            audit_id=r.audit_id,
            org_id=getattr(r, "org_id", None) or "default_org",
            project_id=getattr(r, "project_id", None) or "default_project",
            query_text=r.query_text,
            verdict=r.verdict,
            answer=r.answer,
            query_sha256=getattr(r, "query_sha256", None),
            answer_sha256=getattr(r, "answer_sha256", None),
            answer_length=getattr(r, "answer_length", None),
            content_redacted=bool(getattr(r, "content_redacted", False)),
            policy_applied=r.policy_applied,
            primary_model=r.primary_model,
            auditor_model=r.auditor_model,
            latency_ms=r.latency_ms,
            estimated_cost_usd=r.estimated_cost_usd,
            claim_audits=r.claim_audits or [],
            warnings=r.warnings or [],
            created_at=r.created_at,
            prev_hash=r.prev_hash,
            record_hash=r.record_hash,
        )
        for r in rows
    ]


@router.get("/audits/verify-chain", response_model=AuditChainVerificationResponse)
async def verify_audit_chain_endpoint(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> AuditChainVerificationResponse:
    """Walks the stored audit logs sequentially, re-verifying SHA-256 chain linkage."""
    result = await verify_audit_chain_integrity(db)
    return AuditChainVerificationResponse(**result)


@router.post("/audits/relink-chain")
async def relink_audit_chain_endpoint(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Admin utility: canonically re-orders and cryptographically re-links all audit records."""
    return await relink_audit_chain(db)


@router.get("/audits/{audit_id}", response_model=AuditLogListItem)
async def get_audit_detail(
    audit_id: str,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> AuditLogListItem:
    """Returns a single organization-isolated audit record."""
    r = (
        await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id))
    ).scalar_one_or_none()
    if not r:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audit log '{audit_id}' not found",
        )
    if (getattr(r, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied to audit log '{audit_id}'.",
        )
    return AuditLogListItem(
        audit_id=r.audit_id,
        org_id=getattr(r, "org_id", None) or "default_org",
        project_id=getattr(r, "project_id", None) or "default_project",
        query_text=r.query_text,
        verdict=r.verdict,
        answer=r.answer,
        query_sha256=getattr(r, "query_sha256", None),
        answer_sha256=getattr(r, "answer_sha256", None),
        answer_length=getattr(r, "answer_length", None),
        content_redacted=bool(getattr(r, "content_redacted", False)),
        policy_applied=r.policy_applied,
        primary_model=r.primary_model,
        auditor_model=r.auditor_model,
        latency_ms=r.latency_ms,
        estimated_cost_usd=r.estimated_cost_usd,
        claim_audits=r.claim_audits or [],
        warnings=r.warnings or [],
        created_at=r.created_at,
        prev_hash=r.prev_hash,
        record_hash=r.record_hash,
    )


@router.delete("/audits/{audit_id}")
async def delete_audit_endpoint(
    audit_id: str,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Deletes a single audit record unless LEDGER_IMMUTABLE_MODE is enforced."""
    if get_settings().LEDGER_IMMUTABLE_MODE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Audit ledger is running in immutable mode (LEDGER_IMMUTABLE_MODE=true); ledgered audit records cannot be deleted.",
        )
    existing = (
        await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id))
    ).scalar_one_or_none()
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audit log '{audit_id}' not found",
        )
    if (getattr(existing, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied to audit log '{audit_id}'.",
        )
    res = await delete_audit_record(db, audit_id)
    if res is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audit log '{audit_id}' not found",
        )
    return res


@router.delete("/audits")
async def clear_all_audits_endpoint(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> dict[str, Any]:
    """Clears all stored audit records unless LEDGER_IMMUTABLE_MODE is enforced."""
    if get_settings().LEDGER_IMMUTABLE_MODE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Audit ledger is running in immutable mode (LEDGER_IMMUTABLE_MODE=true); ledgered audit records cannot be cleared.",
        )
    return await clear_all_audit_records(db)


@router.get("/keys/public", response_model=PublicSigningKeyResponse)
async def get_public_signing_key() -> PublicSigningKeyResponse:
    """Returns MNB Veritas Ed25519 verification public key and vk_<16hex> identifier."""
    return PublicSigningKeyResponse(**get_public_key_info())


@router.get("/ledger/snapshot/latest", response_model=LedgerSnapshotResponse)
async def get_latest_ledger_snapshot(
    db: AsyncSession = Depends(get_db_session),
) -> LedgerSnapshotResponse:
    """Returns the latest signed RFC 9162 Merkle ledger tree-head snapshot."""
    pub_info = get_public_key_info()
    immutable_mode = bool(get_settings().LEDGER_IMMUTABLE_MODE)
    snap = await get_latest_snapshot_with_genesis(db)
    if snap is None:
        empty_root = compute_merkle_root([]).hex()
        now = utcnow()
        snapshot_id = f"vl_000000_{empty_root[:12]}"
        sig = sign_canonical_object(
            build_snapshot_signable_payload(
                snapshot_id=snapshot_id,
                tree_size=0,
                root_hash=empty_root,
                key_id=pub_info["key_id"],
                created_at=now,
            )
        )
        return LedgerSnapshotResponse(
            snapshot_id=snapshot_id,
            tree_size=0,
            root_hash=empty_root,
            key_id=pub_info["key_id"],
            public_key_b64u=pub_info["public_key_b64u"],
            signature_ed25519=sig,
            immutable_mode=immutable_mode,
            created_at=now,
        )

    return LedgerSnapshotResponse(
        snapshot_id=snap.snapshot_id,
        tree_size=snap.tree_size,
        root_hash=snap.root_hash,
        key_id=snap.key_id,
        public_key_b64u=pub_info["public_key_b64u"],
        signature_ed25519=snap.signature_ed25519,
        immutable_mode=immutable_mode,
        created_at=snap.created_at,
    )


@router.get("/ledger/proof/{audit_id}", response_model=LedgerProofResponse)
async def get_ledger_inclusion_proof(
    audit_id: str,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> LedgerProofResponse:
    """Returns RFC 9162 Merkle inclusion proof binding audit_id into the signed tree snapshot."""
    audit = (
        await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id))
    ).scalar_one_or_none()
    if audit is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Ledger entry for audit '{audit_id}' not found",
        )
    if (getattr(audit, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied to ledger proof for '{audit_id}'.",
        )
    proof = await build_ledger_inclusion_proof(db, audit_id)
    if proof is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Ledger entry for audit '{audit_id}' not found",
        )
    return LedgerProofResponse(**proof)


@router.get("/audits/{audit_id}/receipt", response_model=ProofReceiptResponse)
async def get_audit_proof_receipt(
    audit_id: str,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> ProofReceiptResponse:
    """Exports an Ed25519-signed, canonical Zero-PII Proof Receipt for offline/browser verification."""
    audit = (
        await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id))
    ).scalar_one_or_none()
    if not audit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audit log '{audit_id}' not found",
        )
    if (getattr(audit, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied to receipt for audit '{audit_id}'.",
        )

    ledger_entry = (
        await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit_id))
    ).scalar_one_or_none()
    if ledger_entry is None:
        await sync_missing_ledger_entries(db)
        ledger_entry = (
            await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit_id))
        ).scalar_one_or_none()

    receipt = sign_proof_receipt(
        audit_id=audit.audit_id,
        created_at=audit.created_at,
        query_text=audit.query_text,
        answer=audit.answer,
        verdict=audit.verdict,
        policy_applied=audit.policy_applied,
        primary_model=audit.primary_model,
        auditor_model=audit.auditor_model,
        claim_audits=audit.claim_audits or [],
        record_hash=audit.record_hash,
        seq_index=ledger_entry.seq_index if ledger_entry else None,
        leaf_hash=ledger_entry.leaf_hash if ledger_entry else None,
        query_sha256=getattr(audit, "query_sha256", None),
        answer_sha256=getattr(audit, "answer_sha256", None),
        answer_length=getattr(audit, "answer_length", None),
    )
    return ProofReceiptResponse(**receipt)


@router.get("/audits/{audit_id}/certificate")
async def get_audit_certificate(
    audit_id: str,
    format: str = Query("json", pattern="^(json|pdf)$"),
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
):
    """
    Exports a signed compliance certificate for a specific audit record.
    Supports ?format=json (canonical JSON seal) or ?format=pdf (printable PyMuPDF certificate).
    """
    stmt = select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id)
    audit = (await db.execute(stmt)).scalar_one_or_none()
    if not audit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audit log '{audit_id}' not found",
        )
    if (getattr(audit, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied to certificate for audit '{audit_id}'.",
        )

    chain_res = await verify_audit_chain_integrity(db)
    chain_verified = bool(chain_res.get("valid", False))

    ledger_entry = (
        await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit_id))
    ).scalar_one_or_none()
    if ledger_entry is None:
        await sync_missing_ledger_entries(db)
        ledger_entry = (
            await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit_id))
        ).scalar_one_or_none()

    receipt = sign_proof_receipt(
        audit_id=audit.audit_id,
        created_at=audit.created_at,
        query_text=audit.query_text,
        answer=audit.answer,
        verdict=audit.verdict,
        policy_applied=audit.policy_applied,
        primary_model=audit.primary_model,
        auditor_model=audit.auditor_model,
        claim_audits=audit.claim_audits or [],
        record_hash=audit.record_hash,
        seq_index=ledger_entry.seq_index if ledger_entry else None,
        leaf_hash=ledger_entry.leaf_hash if ledger_entry else None,
        query_sha256=getattr(audit, "query_sha256", None),
        answer_sha256=getattr(audit, "answer_sha256", None),
        answer_length=getattr(audit, "answer_length", None),
    )

    cert_data = build_certificate_data(
        audit,
        chain_verified=chain_verified,
        ed25519_key_id=receipt["key_id"],
        ed25519_signature=receipt["signature_ed25519"],
        ledger_seq_index=ledger_entry.seq_index if ledger_entry else None,
        ledger_leaf_hash=ledger_entry.leaf_hash if ledger_entry else None,
    )

    if format.lower() == "pdf":
        pdf_bytes = render_certificate_pdf(cert_data)
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="veritas-certificate-{audit_id}.pdf"'
            },
        )

    return cert_data


@router.post("/audits/{audit_id}/review", response_model=HumanReviewResponse)
async def review_escalated_audit(
    audit_id: str,
    payload: HumanReviewRequest,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> HumanReviewResponse:
    """Human-in-the-loop compliance review sign-off for ESCALATE audits."""
    audit = (
        await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id))
    ).scalar_one_or_none()
    if not audit:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Audit {audit_id} not found")
    if (getattr(audit, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Access denied to audit {audit_id}")

    decision = payload.decision.upper().strip()
    if decision not in ["APPROVE", "REJECT"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Decision must be 'APPROVE' or 'REJECT'"
        )

    prev_verdict = audit.verdict
    now = datetime.now(timezone.utc)
    new_verdict = "APPROVE" if decision == "APPROVE" else "ABSTAIN"
    audit.verdict = new_verdict
    audit.warnings = (audit.warnings or []) + [
        f"Human Compliance Sign-Off ({decision}) by {payload.reviewer} at {now.isoformat()}: {payload.notes}"
    ]
    if decision == "REJECT":
        audit.answer = "No answer possible (Rejected by compliance officer during human escalation review)"

    await db.commit()
    await relink_audit_chain(db)
    await db.refresh(audit)
    return HumanReviewResponse(
        audit_id=audit.audit_id,
        previous_verdict=prev_verdict,
        new_verdict=new_verdict,
        reviewer=payload.reviewer,
        reviewed_at=now,
        notes=payload.notes,
        is_safe_to_publish=(new_verdict == "APPROVE"),
    )


# =====================================================================
# PER-APP API KEY MANAGEMENT ENDPOINTS
# =====================================================================

@router.post("/app-keys", response_model=AppKeyCreatedResponse, status_code=status.HTTP_201_CREATED)
async def create_app_key(
    payload: AppKeyCreateRequest,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> AppKeyCreatedResponse:
    """Creates a per-app API key scoped to an org/project. Raw key is returned once and never stored."""
    raw_key, key_prefix, sha256_hash = generate_app_key(
        app_name=payload.app_name, rate_limit=payload.rate_limit_per_minute
    )

    target_org = payload.org_id.strip() if (client.is_admin and payload.org_id) else client.org_id
    target_project = payload.project_id.strip() if (client.is_admin and payload.project_id) else client.project_id

    policies = [p.value for p in payload.allowed_policies] if payload.allowed_policies else ["standard", "balanced", "strict"]
    record = VeritasAppKey(
        app_name=payload.app_name.strip(),
        org_id=target_org,
        project_id=target_project,
        key_prefix=key_prefix,
        sha256_hash=sha256_hash,
        rate_limit_per_minute=payload.rate_limit_per_minute,
        allowed_policies=policies,
        is_active=True,
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)

    return AppKeyCreatedResponse(
        id=record.id,
        app_name=record.app_name,
        org_id=record.org_id,
        project_id=record.project_id,
        key_prefix=record.key_prefix,
        rate_limit_per_minute=record.rate_limit_per_minute,
        allowed_policies=record.allowed_policies,
        is_active=record.is_active,
        created_at=record.created_at,
        last_used_at=record.last_used_at,
        raw_key=raw_key,
    )


@router.get("/app-keys", response_model=list[AppKeyOut])
async def list_app_keys(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> list[AppKeyOut]:
    """Lists registered per-app API keys (hashes and raw keys are excluded)."""
    stmt = select(VeritasAppKey).order_by(desc(VeritasAppKey.created_at))
    if not client.is_admin:
        stmt = stmt.where(VeritasAppKey.org_id == client.org_id)
    records = (await db.execute(stmt)).scalars().all()
    return [
        AppKeyOut(
            id=r.id,
            app_name=r.app_name,
            org_id=getattr(r, "org_id", None) or "default_org",
            project_id=getattr(r, "project_id", None) or "default_project",
            key_prefix=r.key_prefix,
            rate_limit_per_minute=r.rate_limit_per_minute,
            is_active=r.is_active,
            created_at=r.created_at,
            last_used_at=r.last_used_at,
        )
        for r in records
    ]


@router.delete("/app-keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_app_key(
    key_id: str,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> None:
    """Revokes a per-app API key by deactivating it (accepts UUID id or key_prefix)."""
    record = (
        await db.execute(
            select(VeritasAppKey).where(
                (VeritasAppKey.id == key_id) | (VeritasAppKey.key_prefix == key_id)
            )
        )
    ).scalar_one_or_none()
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"App key {key_id} not found")
    if not client.is_admin and (getattr(record, "org_id", None) or "default_org") != client.org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to app key")
    record.is_active = False
    await db.commit()


# =====================================================================
# PROJECT GOVERNANCE POLICY & RETENTION ENDPOINTS (PHASE 5B)
# =====================================================================

@router.get("/projects/policy", response_model=ProjectPolicyResponse)
async def get_project_policy(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> ProjectPolicyResponse:
    """Returns active no-content & retention policy for authenticated tenant/project."""
    row = (
        await db.execute(
            select(VeritasProjectPolicy).where(
                VeritasProjectPolicy.org_id == client.org_id,
                VeritasProjectPolicy.project_id == client.project_id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        return ProjectPolicyResponse(
            org_id=client.org_id,
            project_id=client.project_id,
            no_content_mode=False,
            retention_days=get_settings().DEFAULT_RETENTION_DAYS,
            updated_at=utcnow(),
        )
    return ProjectPolicyResponse(
        org_id=row.org_id,
        project_id=row.project_id,
        no_content_mode=row.no_content_mode,
        retention_days=row.retention_days,
        updated_at=row.updated_at,
    )


@router.put("/projects/policy", response_model=ProjectPolicyResponse)
async def upsert_project_policy(
    payload: ProjectPolicyUpdateRequest,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> ProjectPolicyResponse:
    """Configures per-project no_content_mode and retention_days for the caller's project."""
    row = (
        await db.execute(
            select(VeritasProjectPolicy).where(
                VeritasProjectPolicy.org_id == client.org_id,
                VeritasProjectPolicy.project_id == client.project_id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        row = VeritasProjectPolicy(
            org_id=client.org_id,
            project_id=client.project_id,
            no_content_mode=payload.no_content_mode,
            retention_days=payload.retention_days,
        )
        db.add(row)
    else:
        row.no_content_mode = payload.no_content_mode
        row.retention_days = payload.retention_days
        row.updated_at = utcnow()
    await db.commit()
    await db.refresh(row)
    return ProjectPolicyResponse(
        org_id=row.org_id,
        project_id=row.project_id,
        no_content_mode=row.no_content_mode,
        retention_days=row.retention_days,
        updated_at=row.updated_at,
    )


@router.post("/admin/retention-sweep", response_model=RetentionSweepResponse)
async def trigger_retention_sweep(
    payload: RetentionSweepRequest | None = None,
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> RetentionSweepResponse:
    """Runs retention purge scrubbing expired plaintext prompts/answers while preserving SHA-256 digests and ledger."""
    target_org = payload.org_id if (client.is_admin and payload and payload.org_id) else client.org_id
    days_override = payload.retention_days_override if payload else None
    result = await run_retention_purge(
        db=db,
        org_id=None if (client.is_admin and not (payload and payload.org_id)) else target_org,
        retention_days_override=days_override,
    )
    return RetentionSweepResponse(**result)


# =====================================================================
# FORENSIC BENCHMARK SUITE ENDPOINTS
# =====================================================================

@router.post("/benchmark/run", response_model=BenchmarkSuiteReport)
async def run_benchmark_battery(
    payload: BenchmarkRunRequest | None = None,
    db: AsyncSession = Depends(get_db_session),
    llm_router: VeritasRouter = Depends(get_veritas_router),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> BenchmarkSuiteReport:
    """Executes the standardized or human-labelled forensic verification benchmark scoped to tenant."""
    custom = payload.custom_cases if payload else None
    labelled = payload.labelled_items if payload else None
    return await execute_forensic_benchmark(
        db=db,
        llm_router=llm_router,
        custom_cases=custom,
        labelled_items=labelled,
        org_id=client.org_id,
        project_id=client.project_id,
        no_content_mode=client.no_content_mode,
    )


@router.post("/benchmark/seed-corpus", response_model=list[SourceOut])
async def seed_benchmark_corpus_endpoint(
    db: AsyncSession = Depends(get_db_session),
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> list[SourceOut]:
    """Explicitly seeds the exact ground-truth sources required by the standard benchmark battery."""
    benchmark_sources = [
        {
            "doc_id": "doc_green_hydrogen_2024",
            "title": "National Green Hydrogen Mission Cabinet Note Ref #GHM-4850",
            "text": (
                "Cabinet approves continuation of National Green Hydrogen Mission with financial outlay of ₹4,850 crore "
                "specifically ear-marked for FY 2025-26 pilot electrolysers. Under component II (SIGHT), 68% of aggregate outlay "
                "shall be deployed across domestic electrolyser manufacturing incentives and green ammonia pilots."
            ),
            "valid_from": date(2024, 1, 15),
            "valid_until": date(2027, 3, 31),
            "is_primary": True,
            "authority_tier": "statutory",
        },
        {
            "doc_id": "doc_budget_2025",
            "title": "Union Budget 2025-26 - Ministry of Finance Outlay Schedule & Liquidity Guardrails",
            "text": (
                "Total capital expenditure outlay stands at ₹11,11,111 crore for FY 2025-26. Under emergency drawdown and risk "
                "mitigation rules, Alternative Investment Funds (AIFs) under Category I and II are mandated to maintain a minimum "
                "percentage of 10% unencumbered liquid assets in liquid government securities or overnight treasury repos."
            ),
            "valid_from": date(2025, 1, 15),
            "valid_until": date(2026, 3, 31),
            "is_primary": True,
            "authority_tier": "statutory",
        },
        {
            "doc_id": "doc_sebi_aifi_q3",
            "title": "SEBI Circular on Alternate Investment Fund Liquidity Guardrails",
            "text": (
                "SEBI Circular Ref CIR/IMD/DF/2024. All Category I and II Alternative Investment Funds (AIFs) "
                "must maintain minimum 10 percent unencumbered liquid cushion for investor drawdown resilience."
            ),
            "valid_from": date(2024, 10, 1),
            "valid_until": date(2026, 9, 30),
            "is_primary": False,
            "authority_tier": "regulatory",
        },
        {
            "doc_id": "doc_sebi_esg_brsr_2026",
            "title": "SEBI Circular on Business Responsibility and Sustainability Reporting (BRSR Core)",
            "text": (
                "Top 1000 listed entities by market capitalization must obtain reasonable assurance on BRSR Core indicators "
                "covering minimum 75 percent value chain footprints by end of FY 2026-27."
            ),
            "valid_from": date(2025, 2, 1),
            "valid_until": date(2028, 3, 31),
            "is_primary": True,
            "authority_tier": "regulatory",
        },
    ]

    out: list[SourceOut] = []
    for s in benchmark_sources:
        existing = (await db.execute(select(VeritasSource).where(VeritasSource.doc_id == s["doc_id"]))).scalar_one_or_none()
        if existing:
            if (existing.org_id or "default_org") != client.org_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Benchmark source '{s['doc_id']}' belongs to another organization.",
                )
            existing.title = s["title"]
            existing.text = s["text"]
            existing.valid_from = s["valid_from"]
            existing.valid_until = s["valid_until"]
            existing.is_primary = s["is_primary"]
            existing.is_active = True
            existing.authority_tier = s["authority_tier"]
            row = existing
        else:
            row = VeritasSource(org_id=client.org_id, project_id=client.project_id, **s)
            db.add(row)
        await db.commit()
        await db.refresh(row)
        out.append(_serialize_source(row))

    return out


# =====================================================================
# COMPLIANCE ALERTING & WEBHOOK ENDPOINTS
# =====================================================================

class WebhookTestRequest(BaseModel):
    webhook_url: str


class WebhookTestResponse(BaseModel):
    success: bool
    message: str


@router.post("/compliance/webhook-test", response_model=WebhookTestResponse)
async def test_compliance_webhook(
    payload: WebhookTestRequest,
    client: AuthenticatedClient = Depends(verify_authenticated_client),
) -> WebhookTestResponse:
    """Dispatches a diagnostic verification ping to an outbound compliance webhook."""
    success, msg = await send_test_webhook(payload.webhook_url.strip())
    return WebhookTestResponse(success=success, message=msg)
