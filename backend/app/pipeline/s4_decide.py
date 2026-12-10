from __future__ import annotations

from app.models.schemas import ClaimAuditResult, ClaimVerdict, ExtractionBundle, PolicyMode, Verdict

NO_ANSWER_POSSIBLE = "No answer possible"


def evaluate_policy_verdict(
    bundle: ExtractionBundle,
    audits: list[ClaimAuditResult],
    policy: PolicyMode,
    has_valid_sources: bool,
) -> tuple[Verdict, str, list[str]]:
    """
    Stage 4: Hard-Coded Policy Engine.
    Enforces deterministic policy decisions (approve, qualify, abstain, human_review)
    over 5-state claim verdicts without LLM overrides.
    """
    warnings: list[str] = []
    factual_audits = [a for a in audits if a.is_factual]

    # Invariant 4: If no valid source or no factual audits present, ABSTAIN
    if not has_valid_sources or not factual_audits:
        return (
            Verdict.ABSTAIN,
            NO_ANSWER_POSSIBLE,
            ["No valid approved source backing for factual claims."],
        )

    for a in factual_audits:
        # Contradictions (numeric/FY/period or explicit CONTRADICTED state) always block APPROVE
        if a.numeric_mismatch or a.fy_mismatch or a.claim_verdict == ClaimVerdict.CONTRADICTED:
            return Verdict.ABSTAIN, NO_ANSWER_POSSIBLE, a.reasons or ["Claim contradicts approved source evidence."]

        # Uncited, unverifiable, or insufficient-evidence claims force abstention
        if not a.quote_verified or a.claim_verdict in {ClaimVerdict.INSUFFICIENT_EVIDENCE, ClaimVerdict.UNVERIFIABLE}:
            return Verdict.ABSTAIN, NO_ANSWER_POSSIBLE, a.reasons or ["Uncited or missing verbatim quote in approved sources."]

        # High-risk / critical claims in BALANCED & STRICT require primary sources
        if policy in {PolicyMode.BALANCED, PolicyMode.STRICT} and getattr(a, "is_critical", False) and not getattr(a, "source_is_primary", True):
            return (
                Verdict.ABSTAIN,
                NO_ANSWER_POSSIBLE,
                [f"High-risk critical claim '{a.claim_id}' requires an approved primary source under {policy.value.upper()} policy."],
            )

        # Cross-lab audit check:
        # - STRICT: Mandatory. If secondary lab unconfirmed or unavailable -> ABSTAIN ("No answer possible")
        # - BALANCED: Mandatory agreement or flagged qualification caveat when secondary lab unavailable
        # - STANDARD: Cross-lab audit is optional; single-lab verified quote approved
        if not a.cross_lab_supported:
            if policy == PolicyMode.STRICT:
                return Verdict.ABSTAIN, NO_ANSWER_POSSIBLE, a.reasons or ["Cross-lab audit could not independently verify claim."]
            elif policy == PolicyMode.BALANCED:
                warnings.append("Cross-lab audit unconfirmed or unavailable from secondary lab.")

        if a.source_expired:
            warnings.extend(a.reasons)

    # If any sources were expired or cross-lab confirmation absent in BALANCED
    if warnings:
        if policy == PolicyMode.STRICT:
            return Verdict.ABSTAIN, NO_ANSWER_POSSIBLE, warnings
        return (
            Verdict.QUALIFY,
            f"{bundle.draft_answer}\n\n[Temporal Caveat: {' | '.join(warnings)}]",
            warnings,
        )

    # Invariant: Critical claims in STRICT mode escalate for mandatory human review sign-off
    if policy == PolicyMode.STRICT:
        critical_audits = [a for a in factual_audits if getattr(a, "is_critical", False)]
        if critical_audits:
            crit_reasons = ["Critical regulatory claim requires compliance officer sign-off before publication."]
            return (
                Verdict.ESCALATE,
                f"{bundle.draft_answer}\n\n[ESCALATED FOR HUMAN REVIEW: Compliance officer sign-off required.]",
                crit_reasons,
            )

    return Verdict.APPROVE, bundle.draft_answer, warnings
