from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from datetime import date
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api.routes import get_db_session, get_veritas_router, router as veritas_router
from app.core.config import get_settings
from app.gateway.base import LLMProvider
from app.models.db import Base
from app.models.schemas import ClaimAuditResult, ClaimVerdict, ExtractionBundle, ExtractedClaim, Lab, PolicyMode, SourceDoc, Verdict
from app.pipeline.s2_retrieve import retrieve_tiered_sources
from app.pipeline.s3_examine_code import (
    check_numeric_and_fy_consistency,
    deterministic_rule_based_extract,
    split_into_clauses,
)
from app.pipeline.s4_decide import evaluate_policy_verdict
from app.pipeline.s5_revision import assemble_revision_from_audits
from app.pipeline.veritas_engine import VeritasPipeline, VeritasRouter
from tests.mocks import MockProvider


class FailingProvider(LLMProvider):
    """Provider fixture whose generate() always raises to simulate total provider exhaustion."""

    def __init__(self, lab: Lab, model: str) -> None:
        self.lab = lab
        self.model = model

    async def generate(self, system_prompt: str, user_prompt: str, temperature: float = 0.0) -> str:
        raise RuntimeError(f"{self.lab.value} unreachable during fallback test")


# =====================================================================
# Phase 1B: Clause-Level (Figure, Period) Tuple Binding
# =====================================================================

def test_clause_level_figure_period_binding_catches_acme_trap() -> None:
    source_quote = (
        "Acme Industries reported revenue of 512 billion rupees in FY2025, "
        "up from 450 billion rupees in FY2024."
    )
    wrong_claim = "Acme Industries reported revenue of 450 billion rupees in FY2025."
    num_bad, fy_bad, reasons = check_numeric_and_fy_consistency(wrong_claim, source_quote)
    assert num_bad is True
    assert fy_bad is True
    assert any("Clause period-figure binding mismatch" in r for r in reasons)

    correct_claim = "Acme Industries reported revenue of 512 billion rupees in FY2025."
    num_ok_bad, fy_ok_bad, ok_reasons = check_numeric_and_fy_consistency(correct_claim, source_quote)
    assert num_ok_bad is False, f"Unexpected numeric mismatch: {ok_reasons}"
    assert fy_ok_bad is False, f"Unexpected FY mismatch: {ok_reasons}"


def test_split_into_clauses_preserves_formatted_numbers() -> None:
    clauses = split_into_clauses("Budget outlay is ₹4,85,000 lakh in FY2025, up from ₹3,10,000 lakh in FY2024.")
    assert len(clauses) == 2
    assert "4,85,000" in clauses[0]
    assert "3,10,000" in clauses[1]


# =====================================================================
# Phase 1A: 5-State Claim Verdicts & 4-Decision Policy Vocabulary
# =====================================================================

def test_decision_label_and_uncalibrated_confidence() -> None:
    assert Verdict.APPROVE.decision_label == "approve"
    assert Verdict.QUALIFY.decision_label == "qualify"
    assert Verdict.ABSTAIN.decision_label == "abstain"
    assert Verdict.ESCALATE.decision_label == "human_review"


# =====================================================================
# Phase 1C: Deterministic Rule-Based Fallback Examiner
# =====================================================================

@pytest.mark.asyncio
async def test_rule_based_fallback_when_all_providers_unavailable() -> None:
    docs = [
        SourceDoc(
            doc_id="DOC_MNB",
            title="MNB Overview",
            text=(
                "MNB Research is an Indian AI company based in Faridabad, Haryana. "
                "AuditFlow maps every control once across 36 regulatory frameworks."
            ),
            valid_from=date(2024, 1, 1),
            is_primary=True,
        )
    ]
    draft = (
        "MNB Research is an Indian AI company based in Faridabad, Haryana. "
        "AuditFlow maps every control across 99 regulatory frameworks. "
        "In our opinion, MNB should expand next quarter."
    )
    bundle = deterministic_rule_based_extract(draft, docs)
    assert len(bundle.claims) == 3
    assert bundle.claims[0].is_factual is True
    assert bundle.claims[1].is_factual is True
    assert bundle.claims[2].is_factual is False

    failing_router = VeritasRouter({
        Lab.ANTHROPIC: FailingProvider(Lab.ANTHROPIC, "claude-down"),
        Lab.OPENAI: FailingProvider(Lab.OPENAI, "openai-down"),
    })
    pipeline = VeritasPipeline(router=failing_router, sources=docs)
    report = await pipeline.run(query=draft, policy=PolicyMode.BALANCED, ref_date=date(2025, 1, 15))

    assert report.examiner_mode == "rule_based_fallback"
    assert report.calibrated_confidence is None
    assert report.claim_audits[0].claim_verdict == ClaimVerdict.SUPPORTED
    assert report.claim_audits[1].claim_verdict == ClaimVerdict.CONTRADICTED
    assert report.claim_audits[2].claim_verdict == ClaimVerdict.NOT_APPLICABLE
    # Contradiction in claim 2 forces ABSTAIN cleanly
    assert report.verdict == Verdict.ABSTAIN
    assert report.decision == "abstain"


# =====================================================================
# Phase 2A: Tiered Retrieval & Balanced High-Risk Primary Enforcement
# =====================================================================

def test_tiered_retrieval_budgets_and_primary_filtering() -> None:
    docs = [
        SourceDoc(
            doc_id=f"PRIM_{i:02d}",
            title=f"Primary Gazette Regulation {i}",
            text=f"Clause {i}: Sovereign green hydrogen statutory reserve is {10 + i} percent.",
            valid_from=date(2024, 1, 1),
            is_primary=True,
            authority_tier="statutory",
        )
        for i in range(18)
    ] + [
        SourceDoc(
            doc_id="SEC_BLOG_01",
            title="Commentary Blog on Hydrogen",
            text="Advisory blog summarizing green hydrogen sovereign reserve commentary.",
            valid_from=date(2024, 1, 1),
            is_primary=False,
            authority_tier="advisory",
        )
    ]

    std_valid, _, std_passes = retrieve_tiered_sources(
        docs, "green hydrogen statutory reserve", date(2025, 1, 1), policy=PolicyMode.STANDARD
    )
    assert len(std_valid) <= 6
    assert std_passes == 1

    strict_valid, _, strict_passes = retrieve_tiered_sources(
        docs, "green hydrogen statutory reserve", date(2025, 1, 1), policy=PolicyMode.STRICT
    )
    assert strict_passes == 3
    assert len(strict_valid) <= 16
    assert all(d.is_primary for d in strict_valid)
    assert not any(d.doc_id == "SEC_BLOG_01" for d in strict_valid)


def test_balanced_requires_primary_source_for_critical_claims() -> None:
    bundle = ExtractionBundle(
        draft_answer="Minimum CET1 capital adequacy is 9%.",
        claims=[
            ExtractedClaim(
                claim_id="c1",
                claim_text="Minimum CET1 capital adequacy is 9%.",
                is_factual=True,
                is_critical=True,
                verbatim_quote="Minimum CET1 capital adequacy is 9%",
                cited_doc_id="NON_PRIMARY_BLOG",
            )
        ],
    )
    audits = [
        ClaimAuditResult(
            claim_id="c1",
            claim_text="Minimum CET1 capital adequacy is 9%.",
            is_factual=True,
            is_critical=True,
            claim_verdict=ClaimVerdict.SUPPORTED,
            quote_verified=True,
            source_is_primary=False,
            cross_lab_supported=True,
            matched_doc_id="NON_PRIMARY_BLOG",
            verbatim_quote="Minimum CET1 capital adequacy is 9%",
        )
    ]
    verdict, answer, warnings = evaluate_policy_verdict(bundle, audits, PolicyMode.BALANCED, has_valid_sources=True)
    assert verdict == Verdict.ABSTAIN
    assert answer == "No answer possible"
    assert any("primary source" in w.lower() for w in warnings)


# =====================================================================
# Phase 2B: Code-Assembled Revision + Re-Verification Integration Test
# =====================================================================

@pytest_asyncio.fixture
async def rev_client() -> AsyncGenerator[httpx.AsyncClient, None]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    app = FastAPI()
    app.include_router(veritas_router)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            yield session

    # First call extracts 3 claims: 1 supported, 1 contradicted, 1 unverifiable.
    # Second call (re-verification) extracts the clean kept claim.
    call_counter = {"n": 0}

    class SequenceProvider(LLMProvider):
        def __init__(self, lab: Lab, model: str) -> None:
            self.lab = lab
            self.model = model

        async def generate(self, system_prompt: str, user_prompt: str, temperature: float = 0.0) -> str:
            call_counter["n"] += 1
            if "compliance auditor" in system_prompt.lower() or "audit" in system_prompt.lower():
                return json.dumps({"supported": True, "reason": "Confirmed in source."})
            if "[1]" in user_prompt:
                # Re-verification extraction over revised answer
                payload = {
                    "draft_answer": "AuditFlow maps every control across 36 regulatory frameworks.",
                    "claims": [
                        {
                            "claim_id": "rc1",
                            "claim_text": "AuditFlow maps every control across 36 regulatory frameworks.",
                            "is_factual": True,
                            "verbatim_quote": "AuditFlow maps every control across 36 regulatory frameworks",
                            "cited_doc_id": "DOC_SITE",
                        }
                    ],
                }
                return json.dumps(payload)

            payload = {
                "draft_answer": (
                    "AuditFlow maps every control across 36 regulatory frameworks. "
                    "MNB served 10,000 businesses. "
                    "TaxSense files ITR directly."
                ),
                "claims": [
                    {
                        "claim_id": "c1",
                        "claim_text": "AuditFlow maps every control across 36 regulatory frameworks.",
                        "is_factual": True,
                        "verbatim_quote": "AuditFlow maps every control across 36 regulatory frameworks",
                        "cited_doc_id": "DOC_SITE",
                    },
                    {
                        "claim_id": "c2",
                        "claim_text": "MNB served 10,000 businesses.",
                        "is_factual": True,
                        "verbatim_quote": "MNB Research served 2,000 businesses",
                        "cited_doc_id": "DOC_SITE",
                    },
                    {
                        "claim_id": "c3",
                        "claim_text": "TaxSense files ITR directly.",
                        "is_factual": True,
                        "verbatim_quote": None,
                        "cited_doc_id": None,
                    },
                ],
            }
            return json.dumps(payload)

    class AuditorProvider(LLMProvider):
        def __init__(self, lab: Lab, model: str) -> None:
            self.lab = lab
            self.model = model

        async def generate(self, system_prompt: str, user_prompt: str, temperature: float = 0.0) -> str:
            return json.dumps({"supported": True, "reason": "Confirmed by cross-lab judge."})

    mock_router = VeritasRouter({
        Lab.ANTHROPIC: SequenceProvider(Lab.ANTHROPIC, "claude-seq"),
        Lab.OPENAI: AuditorProvider(Lab.OPENAI, "gpt-aud"),
    })

    app.dependency_overrides[get_db_session] = _override_db
    app.dependency_overrides[get_veritas_router] = lambda: mock_router

    transport = httpx.ASGITransport(app=app)
    headers = {"X-Veritas-Key": get_settings().VERITAS_API_KEY}
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", headers=headers) as ac:
        yield ac

    await engine.dispose()


@pytest.mark.integration
async def test_verify_include_revision_assembles_and_re_verifies(rev_client: httpx.AsyncClient) -> None:
    res = await rev_client.post(
        "/v1/verify",
        json={
            "query": "Check this draft profile of MNB.",
            "policy": "balanced",
            "reference_date": "2026-12-03",
            "include_revision": True,
            "inline_sources": [
                {
                    "doc_id": "DOC_SITE",
                    "title": "MNB Official Pages",
                    "text": "AuditFlow maps every control across 36 regulatory frameworks. MNB Research served 2,000 businesses.",
                    "valid_from": "2024-01-01",
                    "is_primary": True,
                    "authority_tier": "regulatory",
                }
            ],
        },
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["calibrated_confidence"] is None
    assert data["decision"] == "abstain"
    rev = data["revision"]
    assert rev is not None
    assert "[1]." in rev["revised_answer"]
    assert "[not verified]." in rev["revised_answer"]
    assert "10,000" not in rev["revised_answer"]
    assert len(rev["citations"]) == 1
    assert len(rev["removed_contradictions"]) == 1
    assert "2,000 businesses" in (rev["removed_contradictions"][0]["correction_quote"] or "")
    assert len(rev["marked_unverified"]) == 1
    assert rev["reverify_audit_id"] is not None
    assert data["parent_audit_id"] == data["audit_id"]
    assert rev["zero_contradictions_confirmed"] is True

    # Ensure SHA-256 chain remained intact across both parent & re-verified child logs
    chain_res = await rev_client.get("/v1/audits/verify-chain")
    assert chain_res.status_code == 200
    assert chain_res.json()["valid"] is True
    assert chain_res.json()["checked_count"] == 2
