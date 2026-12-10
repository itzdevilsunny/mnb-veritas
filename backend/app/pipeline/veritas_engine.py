from __future__ import annotations

from datetime import date
from app.gateway.adapters import (
    AnthropicProvider,
    GeminiProvider,
    OpenAICompatProvider,
)
from app.gateway.base import LLMProvider
from app.gateway.router import VeritasRouter
from app.models.schemas import (
    ClaimAuditResult,
    ClaimVerdict,
    ExtractionBundle,
    ExtractedClaim,
    Lab,
    PolicyMode,
    RevisionSummary,
    SourceDoc,
    Verdict,
    VerificationReport,
)
from app.pipeline.s1_extract import extract_claims, strip_fences
from app.pipeline.s2_retrieve import retrieve_relevant_sources, retrieve_tiered_sources
from app.pipeline.s3_examine_code import (
    UNIT_MULTIPLIERS,
    check_numeric_and_fy_consistency,
    deterministic_rule_based_extract,
    extract_fy_tokens,
    extract_period_tokens,
    extract_scaled_quantities,
    normalize_text,
    split_into_clauses,
    verify_verbatim_quote,
)
from app.pipeline.s3_examine_llm import audit_claim_with_cross_lab_model
from app.pipeline.s4_decide import NO_ANSWER_POSSIBLE, evaluate_policy_verdict
from app.pipeline.s5_report import build_verification_report
from app.pipeline.s5_revision import assemble_revision_from_audits


class VeritasPipeline:
    """
    Layer 2: The 5-Stage Veritas Verification Engine.
    Coordinates Extract -> Retrieve -> Examine (Code & Cross-Lab) -> Decide -> Report.
    """

    NO_ANSWER = NO_ANSWER_POSSIBLE

    def __init__(self, router: VeritasRouter, sources: list[SourceDoc]) -> None:
        self.router = router
        self.sources_by_id: dict[str, SourceDoc] = {s.doc_id: s for s in sources}

    async def _examine_claims(
        self,
        query: str,
        bundle: ExtractionBundle,
        gen_provider: LLMProvider | None,
        today: date,
        policy: PolicyMode,
        is_rule_based: bool,
    ) -> tuple[list[ClaimAuditResult], str | None]:
        """Stage 3 helper shared by run() and run_stream()."""
        auditor_model_used: str | None = None
        audits: list[ClaimAuditResult] = []
        single_claim_query_check = (not is_rule_based) and (len(bundle.claims) <= 1)

        for claim in bundle.claims:
            if not claim.is_factual:
                audits.append(
                    ClaimAuditResult(
                        claim_id=claim.claim_id,
                        claim_text=claim.claim_text,
                        is_factual=False,
                        claim_verdict=ClaimVerdict.NOT_APPLICABLE,
                        quote_verified=True,
                        cross_lab_supported=True,
                        cross_lab_status="skipped",
                        source_is_primary=True,
                        calibrated_confidence=None,
                        matched_doc_id=claim.cited_doc_id,
                        verbatim_quote=claim.verbatim_quote,
                    )
                )
                continue

            doc = self.sources_by_id.get(claim.cited_doc_id or "")
            reasons: list[str] = []

            if not doc:
                audits.append(
                    ClaimAuditResult(
                        claim_id=claim.claim_id,
                        claim_text=claim.claim_text,
                        is_factual=True,
                        is_critical=getattr(claim, "is_critical", False),
                        claim_verdict=ClaimVerdict.UNVERIFIABLE,
                        quote_verified=False,
                        cross_lab_supported=False,
                        cross_lab_status="unavailable" if is_rule_based else "skipped",
                        source_is_primary=False,
                        calibrated_confidence=None,
                        reasons=["No valid cited_doc_id matched an approved truth source."],
                    )
                )
                continue

            expired = not doc.is_valid_on(today)
            if expired:
                reasons.append(
                    f"Source {doc.doc_id} expired on {doc.valid_until} (checked against {today})."
                )

            # Invariant 1: Exact verbatim substring match
            quote_ok = verify_verbatim_quote(claim.verbatim_quote, doc.text)
            if not quote_ok:
                reasons.append("Verbatim quote missing or not an exact character match in source.")

            # Invariant 2: Deterministic Python financial, FY & clause period binding validation
            num_bad, fy_bad, num_reasons = check_numeric_and_fy_consistency(
                claim.claim_text, claim.verbatim_quote or ""
            )
            reasons.extend(num_reasons)

            # Query-to-Claim Invariant Checks for single-question verification
            if single_claim_query_check:
                q_fy = extract_fy_tokens(query)
                c_fy = extract_fy_tokens(claim.claim_text)
                if q_fy and c_fy and q_fy != c_fy:
                    fy_bad = True
                    reasons.append(
                        f"Query requested FY {sorted(q_fy)}, but claim references {sorted(c_fy)}"
                    )

                q_quants = [v for v, u in extract_scaled_quantities(query) if u == "base_number"]
                c_quants = [v for v, u in extract_scaled_quantities(claim.claim_text) if u == "base_number"]
                if q_quants and c_quants:
                    for q_val in q_quants:
                        if not any(abs(q_val - c_val) <= 1e-5 * max(1.0, abs(c_val)) for c_val in c_quants):
                            num_bad = True
                            reasons.append(
                                f"Query queried quantity {q_val:g} contradicts verified claim quantity {[round(x, 2) for x in c_quants]}"
                            )

            cross_lab_ok = False
            cross_lab_status = "unavailable"
            if quote_ok and not num_bad and not fy_bad:
                if gen_provider is not None:
                    cross_lab_ok, audit_reason, audit_model = await audit_claim_with_cross_lab_model(
                        self.router, claim.claim_text, claim.verbatim_quote or "", gen_provider.lab
                    )
                    if audit_model:
                        auditor_model_used = audit_model
                        cross_lab_status = "entailed" if cross_lab_ok else "rejected"
                    else:
                        cross_lab_status = "unavailable"
                    if not cross_lab_ok:
                        reasons.append(f"Cross-lab audit rejected: {audit_reason}")
                else:
                    cross_lab_status = "unavailable"
                    if policy in {PolicyMode.BALANCED, PolicyMode.STRICT}:
                        reasons.append("Cross-lab audit unavailable under rule-based fallback examiner.")

            # Determine 5-state claim verdict
            if num_bad or fy_bad or cross_lab_status == "rejected":
                claim_verdict = ClaimVerdict.CONTRADICTED
            elif quote_ok:
                claim_verdict = ClaimVerdict.SUPPORTED
            else:
                claim_verdict = ClaimVerdict.INSUFFICIENT_EVIDENCE

            meta = doc.metadata or {}
            audits.append(
                ClaimAuditResult(
                    claim_id=claim.claim_id,
                    claim_text=claim.claim_text,
                    is_factual=True,
                    is_critical=getattr(claim, "is_critical", False),
                    claim_verdict=claim_verdict,
                    quote_verified=quote_ok,
                    source_expired=expired,
                    source_is_primary=bool(getattr(doc, "is_primary", True)),
                    numeric_mismatch=num_bad,
                    fy_mismatch=fy_bad,
                    cross_lab_supported=cross_lab_ok,
                    cross_lab_status=cross_lab_status,
                    calibrated_confidence=None,
                    reasons=reasons,
                    matched_doc_id=doc.doc_id,
                    verbatim_quote=claim.verbatim_quote,
                    page_number=meta.get("page_number"),
                    chunk_index=meta.get("chunk_index"),
                )
            )

        return audits, auditor_model_used

    async def run(
        self,
        query: str,
        policy: PolicyMode = PolicyMode.STRICT,
        preferred_labs: list[Lab] | None = None,
        ref_date: date | None = None,
        source_ids: list[str] | None = None,
        query_embedding: list[float] | None = None,
        include_revision: bool = False,
    ) -> VerificationReport:
        today = ref_date or date.today()
        labs = preferred_labs or [Lab.ANTHROPIC, Lab.OPENAI, Lab.GOOGLE, Lab.XAI, Lab.OLLAMA]

        # Stage 2: Tiered retrieval & temporal validity partitioning
        valid_docs, expired_docs, _passes = retrieve_tiered_sources(
            sources=list(self.sources_by_id.values()),
            query=query,
            ref_date=today,
            policy=policy,
            source_ids=source_ids,
            query_embedding=query_embedding,
        )
        candidate_docs = valid_docs or expired_docs

        # Stage 1: Extract atomic factual claims (falls back deterministically if providers fail)
        bundle, gen_provider, failover = await extract_claims(
            self.router, query, candidate_docs, labs
        )
        is_rule_based = gen_provider is None and len(bundle.claims) > 0

        # Stage 3: Examine (Deterministic Code + Cross-Lab Secondary LLM)
        audits, auditor_model_used = await self._examine_claims(
            query=query,
            bundle=bundle,
            gen_provider=gen_provider,
            today=today,
            policy=policy,
            is_rule_based=is_rule_based,
        )

        # Stage 4: Decide
        verdict, final_answer, warnings = evaluate_policy_verdict(
            bundle=bundle,
            audits=audits,
            policy=policy,
            has_valid_sources=bool(valid_docs),
        )

        revision: RevisionSummary | None = None
        if include_revision:
            revision = assemble_revision_from_audits(audits)
            if revision.revised_answer and revision.citations:
                reverify_report = await self.run(
                    query=revision.revised_answer,
                    policy=policy,
                    preferred_labs=preferred_labs,
                    ref_date=today,
                    source_ids=source_ids,
                    query_embedding=query_embedding,
                    include_revision=False,
                )
                revision.reverify_audit_id = None
                revision.reverify_verdict = reverify_report.verdict
                revision.reverify_decision = reverify_report.decision
                revision.zero_contradictions_confirmed = not any(
                    c.claim_verdict == ClaimVerdict.CONTRADICTED for c in reverify_report.claim_audits
                )
            else:
                revision.zero_contradictions_confirmed = not bool(revision.removed_contradictions)

        # Stage 5: Report
        fail_reason = getattr(self.router, "last_failure_reason", None) if not gen_provider else None
        examiner_mode = "rule_based_fallback" if is_rule_based else "llm"
        return build_verification_report(
            verdict=verdict,
            final_answer=final_answer,
            model_used=f"{gen_provider.lab.value}:{gen_provider.model}" if gen_provider else "provider_exhausted",
            auditor_model_used=auditor_model_used,
            claim_audits=audits,
            warnings=warnings,
            failure_reason=fail_reason,
            examiner_mode=examiner_mode,
            revision=revision,
        )

    async def run_stream(
        self,
        query: str,
        policy: PolicyMode = PolicyMode.STRICT,
        preferred_labs: list[Lab] | None = None,
        ref_date: date | None = None,
        source_ids: list[str] | None = None,
        query_embedding: list[float] | None = None,
    ):
        """
        Server-Sent Events (SSE) generator yielding real-time progress events for each verification stage.
        """
        today = ref_date or date.today()
        labs = preferred_labs or [Lab.ANTHROPIC, Lab.OPENAI, Lab.GOOGLE, Lab.XAI, Lab.OLLAMA]

        # Stage 1: Tiered Retrieval
        valid_docs, expired_docs, passes_executed = retrieve_tiered_sources(
            sources=list(self.sources_by_id.values()),
            query=query,
            ref_date=today,
            policy=policy,
            source_ids=source_ids,
            query_embedding=query_embedding,
        )
        candidate_docs = valid_docs or expired_docs
        yield {
            "stage": 1,
            "name": "RETRIEVAL",
            "message": f"Retrieved {len(candidate_docs)} candidate regulatory documents across {passes_executed} pass(es) ({len(valid_docs)} active, {len(expired_docs)} expired).",
            "progress": 25,
        }

        # Stage 2: Claim Extraction (falls back to deterministic rule-based segmentation if offline)
        bundle, gen_provider, failover = await extract_claims(
            self.router, query, candidate_docs, labs
        )
        is_rule_based = gen_provider is None and len(bundle.claims) > 0
        gen_desc = (
            f"{gen_provider.lab.value}:{gen_provider.model}"
            if gen_provider
            else ("rule_based_fallback" if is_rule_based else "unreachable")
        )
        yield {
            "stage": 2,
            "name": "EXTRACTION",
            "message": f"Extracted {len(bundle.claims)} claims using {gen_desc}.",
            "progress": 50,
        }

        # Stage 3: Deterministic & Cross-Lab Examination
        audits, auditor_model_used = await self._examine_claims(
            query=query,
            bundle=bundle,
            gen_provider=gen_provider,
            today=today,
            policy=policy,
            is_rule_based=is_rule_based,
        )

        yield {
            "stage": 3,
            "name": "AUDIT",
            "message": f"Deterministic code verified {sum(1 for a in audits if a.quote_verified)} quotes; cross-lab auditor: {auditor_model_used or 'Single Lab'}.",
            "progress": 75,
        }

        # Stage 4: Decision & Policy Evaluation
        verdict, final_answer, warnings = evaluate_policy_verdict(
            bundle=bundle,
            audits=audits,
            policy=policy,
            has_valid_sources=bool(valid_docs),
        )

        yield {
            "stage": 4,
            "name": "DECISION",
            "message": f"Applied {policy.value.upper()} policy -> Verdict: {verdict.value} ({verdict.decision_label}).",
            "progress": 90,
        }

        # Stage 5: Compilation
        fail_reason = getattr(self.router, "last_failure_reason", None) if not gen_provider else None
        examiner_mode = "rule_based_fallback" if is_rule_based else "llm"
        report = build_verification_report(
            verdict=verdict,
            final_answer=final_answer,
            model_used=f"{gen_provider.lab.value}:{gen_provider.model}" if gen_provider else "provider_exhausted",
            auditor_model_used=auditor_model_used,
            claim_audits=audits,
            warnings=warnings,
            failure_reason=fail_reason,
            examiner_mode=examiner_mode,
        )

        yield {
            "stage": 5,
            "name": "COMPLETE",
            "message": "Verification report generated successfully.",
            "progress": 100,
            "report": report.model_dump(),
        }


__all__ = [
    "Lab",
    "PolicyMode",
    "Verdict",
    "ClaimVerdict",
    "SourceDoc",
    "ExtractedClaim",
    "ExtractionBundle",
    "ClaimAuditResult",
    "RevisionSummary",
    "VerificationReport",
    "LLMProvider",
    "AnthropicProvider",
    "OpenAICompatProvider",
    "GeminiProvider",
    "VeritasRouter",
    "VeritasPipeline",
    "normalize_text",
    "verify_verbatim_quote",
    "extract_scaled_quantities",
    "extract_fy_tokens",
    "extract_period_tokens",
    "split_into_clauses",
    "check_numeric_and_fy_consistency",
    "deterministic_rule_based_extract",
    "retrieve_tiered_sources",
    "assemble_revision_from_audits",
    "UNIT_MULTIPLIERS",
    "strip_fences",
]
