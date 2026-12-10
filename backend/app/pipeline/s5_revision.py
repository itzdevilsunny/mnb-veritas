from __future__ import annotations

from app.models.schemas import ClaimAuditResult, ClaimVerdict, RevisionClaimEntry, RevisionSummary


def assemble_revision_from_audits(claim_audits: list[ClaimAuditResult]) -> RevisionSummary:
    """
    Phase 2B: Deterministic Code-Assembled Revision.
    Constructs a clean revised text directly in Python from audited claim verdicts:
      - SUPPORTED claims are kept verbatim with inline numbered citations [1], [2], ...
      - CONTRADICTED claims are stripped from the revised answer and logged with
        their contradicting source quote / correction reason.
      - INSUFFICIENT_EVIDENCE and UNVERIFIABLE claims are kept tagged with [not verified].
      - NOT_APPLICABLE statements (opinions/non-factual prose) are preserved cleanly.
    Zero LLM generation is invoked in assembling this revision.
    """
    revised_parts: list[str] = []
    citations: list[dict[str, str]] = []
    removed_contradictions: list[RevisionClaimEntry] = []
    marked_unverified: list[RevisionClaimEntry] = []

    citation_counter = 0

    for audit in claim_audits:
        cv = audit.claim_verdict
        if cv is None:
            if not audit.is_factual:
                cv = ClaimVerdict.NOT_APPLICABLE
            elif audit.numeric_mismatch or audit.fy_mismatch or audit.cross_lab_status == "rejected":
                cv = ClaimVerdict.CONTRADICTED
            elif audit.quote_verified:
                cv = ClaimVerdict.SUPPORTED
            elif audit.matched_doc_id:
                cv = ClaimVerdict.INSUFFICIENT_EVIDENCE
            else:
                cv = ClaimVerdict.UNVERIFIABLE

        claim_body = audit.claim_text.strip()
        if not claim_body:
            continue

        if cv == ClaimVerdict.SUPPORTED:
            citation_counter += 1
            citations.append(
                {
                    "index": str(citation_counter),
                    "claim_id": audit.claim_id,
                    "doc_id": audit.matched_doc_id or "",
                    "verbatim_quote": audit.verbatim_quote or "",
                }
            )
            trimmed = claim_body.rstrip(".")
            revised_parts.append(f"{trimmed} [{citation_counter}].")

        elif cv == ClaimVerdict.CONTRADICTED:
            removed_contradictions.append(
                RevisionClaimEntry(
                    claim_id=audit.claim_id,
                    claim_text=claim_body,
                    claim_verdict=ClaimVerdict.CONTRADICTED,
                    action="removed_with_correction",
                    matched_doc_id=audit.matched_doc_id,
                    correction_quote=audit.verbatim_quote,
                    reasons=list(audit.reasons) or ["Contradicts approved source evidence."],
                )
            )

        elif cv in {ClaimVerdict.INSUFFICIENT_EVIDENCE, ClaimVerdict.UNVERIFIABLE}:
            marked_unverified.append(
                RevisionClaimEntry(
                    claim_id=audit.claim_id,
                    claim_text=claim_body,
                    claim_verdict=cv,
                    action="marked_unverified",
                    matched_doc_id=audit.matched_doc_id,
                    correction_quote=audit.verbatim_quote,
                    reasons=list(audit.reasons) or ["Not established in approved sources."],
                )
            )
            trimmed = claim_body.rstrip(".")
            revised_parts.append(f"{trimmed} [not verified].")

        else:  # NOT_APPLICABLE
            revised_parts.append(claim_body)

    revised_answer = (
        " ".join(revised_parts).strip()
        if revised_parts
        else "No verified factual claims remain after contradiction removal."
    )
    return RevisionSummary(
        revised_answer=revised_answer,
        citations=citations,
        removed_contradictions=removed_contradictions,
        marked_unverified=marked_unverified,
        zero_contradictions_confirmed=False,
    )
