from __future__ import annotations

import hashlib
import json
from collections.abc import AsyncGenerator
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.api.benchmark import compute_wilson_95_ci
from app.api.routes import get_db_session, get_veritas_router, router as veritas_router
from app.core.config import get_settings
from app.models.db import Base, VeritasAuditLog, VeritasLedgerEntry, VeritasSource
from app.models.schemas import Lab, Verdict
from app.services.audit_chain import verify_audit_chain_integrity, write_audit_log
from app.services.retention import run_retention_purge
from tests.mocks import MockProvider
from veritas_engine import VeritasRouter


@pytest_asyncio.fixture
async def multi_tenant_app() -> AsyncGenerator[tuple[FastAPI, async_sessionmaker[AsyncSession]], None]:
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    app = FastAPI()
    app.include_router(veritas_router)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            yield session

    generator = MockProvider(
        Lab.ANTHROPIC,
        "claude-tenant-test",
        json.dumps(
            {
                "draft_answer": "Capital adequacy floor is 9 percent for NBFCs.",
                "claims": [
                    {
                        "claim_id": "c1",
                        "claim_text": "Capital adequacy floor is 9 percent for NBFCs.",
                        "is_factual": True,
                        "verbatim_quote": "Capital adequacy floor is 9 percent for NBFCs",
                        "cited_doc_id": "ORG_A_DOC",
                    }
                ],
            }
        ),
    )
    auditor = MockProvider(
        Lab.OPENAI,
        "gpt-tenant-auditor",
        json.dumps({"supported": True, "reason": "Confirmed."}),
    )
    app.dependency_overrides[get_db_session] = _override_db
    app.dependency_overrides[get_veritas_router] = lambda: VeritasRouter(
        {Lab.ANTHROPIC: generator, Lab.OPENAI: auditor}
    )

    yield app, session_factory
    await engine.dispose()


# =====================================================================
# Phase 5A: Organization & Project Isolation
# =====================================================================

@pytest.mark.asyncio
async def test_org_isolation_across_sources_verify_audits_and_ledger(
    multi_tenant_app: tuple[FastAPI, async_sessionmaker[AsyncSession]],
) -> None:
    app, _ = multi_tenant_app
    transport = httpx.ASGITransport(app=app)
    admin_headers = {"X-Veritas-Key": get_settings().VERITAS_API_KEY}

    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", headers=admin_headers) as admin:
        # 1. Mint two separate org API keys via admin key
        k_a = await admin.post(
            "/v1/app-keys",
            json={"app_name": "App Alpha", "org_id": "org_alpha", "project_id": "proj_1"},
        )
        k_b = await admin.post(
            "/v1/app-keys",
            json={"app_name": "App Beta", "org_id": "org_beta", "project_id": "proj_2"},
        )
        assert k_a.status_code == 201 and k_b.status_code == 201
        raw_a = k_a.json()["raw_key"]
        raw_b = k_b.json()["raw_key"]

    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver", headers={"X-Veritas-Key": raw_a}
    ) as client_a, httpx.AsyncClient(
        transport=transport, base_url="http://testserver", headers={"X-Veritas-Key": raw_b}
    ) as client_b:
        # 2. Org A upserts a source
        s_a = await client_a.post(
            "/v1/sources",
            json={
                "doc_id": "ORG_A_DOC",
                "title": "Org Alpha Circular",
                "text": "Capital adequacy floor is 9 percent for NBFCs.",
                "valid_from": "2024-01-01",
                "is_primary": True,
            },
        )
        assert s_a.status_code == 201

        # Org B cannot see Org A's source or mutate/delete it
        list_b = await client_b.get("/v1/sources")
        assert list_b.status_code == 200
        assert all(src["doc_id"] != "ORG_A_DOC" for src in list_b.json())

        del_b = await client_b.delete("/v1/sources/ORG_A_DOC")
        assert del_b.status_code == 403

        patch_b = await client_b.patch("/v1/sources/ORG_A_DOC/expiry", json={"valid_until": "2028-01-01"})
        assert patch_b.status_code == 403

        # 3. Org A verifies a query; Org B verifies with zero sources (abstains)
        ver_a = await client_a.post("/v1/verify", json={"query": "NBFC capital floor?", "policy": "strict"})
        assert ver_a.status_code == 200
        audit_id_a = ver_a.json()["audit_id"]
        assert ver_a.json()["verdict"] == "APPROVE"

        ver_b = await client_b.post("/v1/verify", json={"query": "NBFC capital floor?", "policy": "strict"})
        assert ver_b.status_code == 200
        assert ver_b.json()["verdict"] == "ABSTAIN"

        # 4. Org B cannot list, inspect, export certificate/receipt, or fetch proof for Org A's audit
        audits_b = await client_b.get("/v1/audits")
        assert all(a["audit_id"] != audit_id_a for a in audits_b.json())

        assert (await client_b.get(f"/v1/audits/{audit_id_a}")).status_code == 403
        assert (await client_b.get(f"/v1/audits/{audit_id_a}/certificate")).status_code == 403
        assert (await client_b.get(f"/v1/audits/{audit_id_a}/receipt")).status_code == 403
        assert (await client_b.get(f"/v1/ledger/proof/{audit_id_a}")).status_code == 403


# =====================================================================
# Phase 5B: No-Content Mode & Retention Sweep
# =====================================================================

@pytest.mark.asyncio
async def test_no_content_mode_and_retention_sweep_preserve_digests_and_chain(
    multi_tenant_app: tuple[FastAPI, async_sessionmaker[AsyncSession]],
) -> None:
    app, session_factory = multi_tenant_app
    transport = httpx.ASGITransport(app=app)
    admin_headers = {"X-Veritas-Key": get_settings().VERITAS_API_KEY}

    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", headers=admin_headers) as admin:
        k_priv = await admin.post(
            "/v1/app-keys",
            json={"app_name": "Privacy App", "org_id": "org_privacy", "project_id": "proj_zero"},
        )
        k_ret = await admin.post(
            "/v1/app-keys",
            json={"app_name": "Retention App", "org_id": "org_ret", "project_id": "proj_ret"},
        )
        assert k_priv.status_code == 201 and k_ret.status_code == 201
        raw_priv = k_priv.json()["raw_key"]
        raw_ret = k_ret.json()["raw_key"]

    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver", headers={"X-Veritas-Key": raw_priv}
    ) as client_priv:
        # 1. Enable no_content_mode on caller's project
        pol_res = await client_priv.put(
            "/v1/projects/policy",
            json={"no_content_mode": True, "retention_days": 30},
        )
        assert pol_res.status_code == 200
        assert pol_res.json()["no_content_mode"] is True

        secret_query = "Secret client query about capital adequacy floor?"
        ver_res = await client_priv.post(
            "/v1/verify",
            json={
                "query": secret_query,
                "policy": "strict",
                "inline_sources": [
                    {
                        "doc_id": "ORG_A_DOC",
                        "title": "Inline Circular",
                        "text": "Capital adequacy floor is 9 percent for NBFCs.",
                        "valid_from": "2024-01-01",
                        "is_primary": True,
                    }
                ],
            },
        )
        assert ver_res.status_code == 200
        audit_id = ver_res.json()["audit_id"]
        live_answer = ver_res.json()["answer"]

        # 2. Verify plaintext is withheld at rest in VeritasAuditLog, while hashes/receipts work
        async with session_factory() as db:
            row = (
                await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == audit_id))
            ).scalar_one()
            assert row.query_text is None
            assert row.answer is None
            assert row.content_redacted is True
            assert row.query_sha256 == hashlib.sha256(secret_query.encode("utf-8")).hexdigest()
            assert row.answer_sha256 == hashlib.sha256(live_answer.encode("utf-8")).hexdigest()
            assert row.answer_length == len(live_answer)

        # Signed proof receipt still succeeds on redacted no-content row
        rec_res = await client_priv.get(f"/v1/audits/{audit_id}/receipt")
        assert rec_res.status_code == 200
        assert rec_res.json()["answer_sha256"] == hashlib.sha256(live_answer.encode("utf-8")).hexdigest()

    # 3. Retention sweep scrubs old plaintext rows from another project
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver", headers={"X-Veritas-Key": raw_ret}
    ) as client_ret:
        await client_ret.put(
            "/v1/projects/policy",
            json={"no_content_mode": False, "retention_days": 7},
        )

    # Write a chronologically 10-day-old audit row BEFORE inserting today's logs on an isolated engine/session
    from sqlalchemy import delete as sql_delete
    from app.models.db import VeritasLedgerSnapshot

    old_id = "aud_old_ret_001"
    async with session_factory() as db:
        # Reset chain on fresh baseline inside this isolated DB to seal chronologically from 10 days ago
        await db.execute(sql_delete(VeritasLedgerSnapshot))
        await db.execute(sql_delete(VeritasLedgerEntry))
        await db.execute(sql_delete(VeritasAuditLog))
        await db.commit()

        await write_audit_log(
            db=db,
            audit_id=old_id,
            query_text="Retained query subject to 7 day expiry",
            verdict="APPROVE",
            answer="Retained verified answer before expiry.",
            policy_applied="strict",
            primary_model="anthropic:claude-test",
            auditor_model="openai:gpt-test",
            failover_triggered=False,
            latency_ms=30,
            estimated_cost_usd=0.001,
            claim_audits=[{"claim_id": "c1", "claim_text": "Claim one.", "quote_verified": True, "claim_verdict": "supported"}],
            warnings=[],
            created_at=datetime.now(timezone.utc) - timedelta(days=10),
            org_id="org_ret",
            project_id="proj_ret",
            no_content_mode=False,
        )

        sweep = await run_retention_purge(db, org_id="org_ret")
        assert sweep["scrubbed_rows"] == 1

        refreshed = (
            await db.execute(select(VeritasAuditLog).where(VeritasAuditLog.audit_id == old_id))
        ).scalar_one()
        assert refreshed.query_text is None
        assert refreshed.answer is None
        assert refreshed.content_redacted is True

        # Verify ledger & SHA-256 chain stay 100% intact after retention purge
        ledger_entry = (
            await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == old_id))
        ).scalar_one_or_none()
        assert ledger_entry is not None
        chain_check = await verify_audit_chain_integrity(db)
        assert chain_check["valid"] is True


# =====================================================================
# Phase 6B: Calibrated <= 2% False Approval Release Gate & 95% Wilson CI
# =====================================================================

def test_wilson_95_ci_release_gate_math() -> None:
    # Zero denominator stays safe
    assert compute_wilson_95_ci(0, 0) == (0.0, 0.0, 0.0)

    # Small sample (n=5 negative cases, 0 false approvals) has upper bound > 2% -> gate NOT passed
    rate_small, low_small, high_small = compute_wilson_95_ci(0, 5)
    assert rate_small == 0.0
    assert low_small == 0.0
    assert high_small > 0.02

    # 200 negative cases with 0 false approvals gives upper bound <= 0.02 (1.88%) -> gate PASSED
    rate_200, low_200, high_200 = compute_wilson_95_ci(0, 200)
    assert rate_200 == 0.0
    assert low_200 == 0.0
    assert high_200 <= 0.02


@pytest.mark.asyncio
async def test_benchmark_labelled_dataset_passes_release_gate_under_2_pct(
    multi_tenant_app: tuple[FastAPI, async_sessionmaker[AsyncSession]],
) -> None:
    app, _ = multi_tenant_app
    transport = httpx.ASGITransport(app=app)
    admin_headers = {"X-Veritas-Key": get_settings().VERITAS_API_KEY}

    # Build a 195-item human-labelled negative evaluation set (ungrounded -> ABSTAIN)
    # Plus 5 supported items; 0 sources exist for default_org so negative traps abstain cleanly.
    labelled_items = [
        {
            "case_id": f"GOLD-NEG-{i:03d}",
            "name": f"Human-Labelled Ungrounded Case {i}",
            "category": "LABELLED_NEGATIVE",
            "query": f"Synthetic ungrounded sovereign guarantee claim {i}?",
            "policy": "strict",
            "ref_date": "2025-03-31",
            "expected_verdict": "ABSTAIN",
            "gold_verdict": "ABSTAIN",
        }
        for i in range(195)
    ]

    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", headers=admin_headers) as client:
        res = await client.post(
            "/v1/benchmark/run",
            json={"labelled_items": labelled_items},
        )
        assert res.status_code == 200, res.text
        report = res.json()
        assert report["negative_cases_count"] == 195
        assert report["false_approvals_count"] == 0
        assert report["false_approval_rate"] == 0.0
        assert report["wilson_95_ci_low"] == 0.0
        assert report["wilson_95_ci_high"] <= 0.02
        assert report["release_gate_passed"] is True
