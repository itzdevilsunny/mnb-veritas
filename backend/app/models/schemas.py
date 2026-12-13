from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from enum import Enum
from typing import Any, Literal
from pydantic import BaseModel, Field, model_validator


class Lab(str, Enum):
    ANTHROPIC = "anthropic"
    OPENAI = "openai"
    GOOGLE = "google"
    XAI = "xai"
    OLLAMA = "ollama"
    AUTO = "auto"


class PolicyMode(str, Enum):
    STANDARD = "standard"
    BALANCED = "balanced"
    STRICT = "strict"


class Verdict(str, Enum):
    APPROVE = "APPROVE"
    QUALIFY = "QUALIFY"
    ABSTAIN = "ABSTAIN"
    ESCALATE = "ESCALATE"

    @property
    def decision_label(self) -> str:
        mapping = {
            Verdict.APPROVE: "approve",
            Verdict.QUALIFY: "qualify",
            Verdict.ABSTAIN: "abstain",
            Verdict.ESCALATE: "human_review",
        }
        return mapping[self]


class ClaimVerdict(str, Enum):
    SUPPORTED = "supported"
    CONTRADICTED = "contradicted"
    INSUFFICIENT_EVIDENCE = "insufficient_evidence"
    UNVERIFIABLE = "unverifiable"
    NOT_APPLICABLE = "not_applicable"


class AuthorityTier(str, Enum):
    STATUTORY = "statutory"
    REGULATORY = "regulatory"
    ADVISORY = "advisory"
    DRAFT = "draft"


@dataclass
class SourceDoc:
    doc_id: str
    title: str
    text: str
    valid_from: date
    valid_until: date | None = None
    is_primary: bool = True
    is_active: bool = True
    authority_tier: AuthorityTier | str = AuthorityTier.REGULATORY
    metadata: dict[str, Any] = field(default_factory=dict)
    embedding: list[float] | None = None

    def is_valid_on(self, ref_date: date) -> bool:
        if ref_date < self.valid_from:
            return False
        if self.valid_until is not None and ref_date > self.valid_until:
            return False
        return True


class ExtractedClaim(BaseModel):
    claim_id: str
    claim_text: str
    is_factual: bool = True
    is_critical: bool = False
    verbatim_quote: str | None = Field(
        default=None,
        description="Exact substring copied from the source text if supported.",
    )
    cited_doc_id: str | None = None


class ExtractionBundle(BaseModel):
    draft_answer: str
    claims: list[ExtractedClaim]


class ClaimAuditResult(BaseModel):
    claim_id: str
    claim_text: str
    is_factual: bool = True
    is_critical: bool = False
    claim_verdict: ClaimVerdict | None = None
    quote_verified: bool = False
    source_expired: bool = False
    source_is_primary: bool = True
    numeric_mismatch: bool = False
    fy_mismatch: bool = False
    cross_lab_supported: bool = False
    cross_lab_status: str | None = None
    calibrated_confidence: float | None = Field(
        default=None,
        description="Strictly null unless calibrated against labelled benchmark data.",
    )
    reasons: list[str] = Field(default_factory=list)
    matched_doc_id: str | None = None
    verbatim_quote: str | None = None
    page_number: int | None = None
    chunk_index: int | None = None


class RevisionClaimEntry(BaseModel):
    claim_id: str
    claim_text: str
    claim_verdict: ClaimVerdict
    action: Literal["kept", "removed_with_correction", "marked_unverified", "not_applicable"]
    citation_index: int | None = None
    matched_doc_id: str | None = None
    correction_quote: str | None = None
    reasons: list[str] = Field(default_factory=list)


class RevisionSummary(BaseModel):
    revised_answer: str
    citations: list[dict[str, str]] = Field(default_factory=list)
    removed_contradictions: list[RevisionClaimEntry] = Field(default_factory=list)
    marked_unverified: list[RevisionClaimEntry] = Field(default_factory=list)
    reverify_audit_id: str | None = None
    reverify_verdict: Verdict | None = None
    reverify_decision: str | None = None
    zero_contradictions_confirmed: bool = False


class VerificationReport(BaseModel):
    verdict: Verdict
    decision: str | None = None
    answer: str
    model_used: str
    auditor_model_used: str | None
    claim_audits: list[ClaimAuditResult]
    warnings: list[str] = Field(default_factory=list)
    numeric_concord_pct: float = 100.0
    calibrated_confidence: float | None = None
    tokens_in: int = 0
    tokens_out: int = 0
    estimated_cost_usd: float = 0.0
    failure_reason: str | None = None
    examiner_mode: str = "llm"
    revision: RevisionSummary | None = None


# --- API Request & Response Schemas ---

class SourceCreateRequest(BaseModel):
    doc_id: str = Field(..., min_length=2, max_length=64)
    title: str = Field(..., min_length=2, max_length=255)
    text: str = Field(..., min_length=5)
    valid_from: date
    valid_until: date | None = None
    is_primary: bool = True
    authority_tier: AuthorityTier | str = Field(
        default=AuthorityTier.REGULATORY,
        description="Source authority tier: statutory > regulatory > advisory > draft",
    )
    embedding: list[float] | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class SourceExpiryUpdateRequest(BaseModel):
    valid_until: date | None = None
    is_active: bool | None = None


class SourceOut(BaseModel):
    id: str
    doc_id: str
    title: str
    text: str
    valid_from: date
    valid_until: date | None
    is_primary: bool
    is_active: bool
    is_currently_valid: bool
    authority_tier: str = "regulatory"
    has_embedding: bool = False
    page_count: int | None = None
    chunk_count: int | None = None
    created_at: datetime


class GatewayTelemetry(BaseModel):
    primary_model: str
    auditor_model: str | None = None
    moe_route: str = "fast_extraction"
    circuit_state: str = "CLOSED"
    failover_triggered: bool = False
    latency_ms: int
    prompt_tokens: int = 0
    completion_tokens: int = 0
    estimated_cost_usd: float = 0.0
    numeric_concord_pct: float = 100.0
    temporal_bound: str = "VALID"
    failure_reason: str | None = None



class VerifyApiRequest(BaseModel):
    query: str = Field(..., min_length=2)
    policy: PolicyMode = PolicyMode.STRICT
    preferred_labs: list[Lab] | None = None
    reference_date: date | None = None
    inline_sources: list[SourceCreateRequest] | None = None
    source_ids: list[str] | None = None
    include_revision: bool = False

    @model_validator(mode="before")
    @classmethod
    def resolve_policy_alias(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if "policy_mode" in data and "policy" not in data:
                data["policy"] = data["policy_mode"]
        return data


class VerifyApiResponse(BaseModel):
    audit_id: str
    verdict: Verdict
    decision: str | None = None
    answer: str
    policy_applied: PolicyMode
    examiner_mode: str = "llm"
    telemetry: GatewayTelemetry
    claim_audits: list[ClaimAuditResult]
    warnings: list[str]
    created_at: datetime
    calibrated_confidence: float | None = None
    revision: RevisionSummary | None = None
    parent_audit_id: str | None = None


class AuditLogListItem(BaseModel):
    audit_id: str
    org_id: str = "default_org"
    project_id: str = "default_project"
    query_text: str | None = None
    verdict: str
    answer: str | None = None
    query_sha256: str | None = None
    answer_sha256: str | None = None
    answer_length: int | None = None
    content_redacted: bool = False
    policy_applied: str
    primary_model: str
    auditor_model: str | None
    latency_ms: int
    estimated_cost_usd: float | None = None
    claim_audits: list[dict[str, Any]]
    warnings: list[str]
    created_at: datetime
    prev_hash: str | None = None
    record_hash: str | None = None


class AuditChainVerificationResponse(BaseModel):
    valid: bool
    checked_count: int
    latest_record_hash: str | None = None
    first_broken_audit_id: str | None = None
    details: str


# --- Batch Verification Schemas ---

class BatchVerifyItemRequest(BaseModel):
    item_id: str | None = None
    query: str = Field(..., min_length=2)
    policy: PolicyMode | None = None
    preferred_labs: list[Lab] | None = None
    reference_date: date | None = None
    source_ids: list[str] | None = None


class BatchVerifyRequest(BaseModel):
    items: list[BatchVerifyItemRequest] = Field(..., min_length=1, max_length=50)
    policy: PolicyMode = PolicyMode.STRICT
    preferred_labs: list[Lab] | None = None
    reference_date: date | None = None
    source_ids: list[str] | None = None
    concurrency_limit: int = Field(default=5, ge=1, le=10)


class BatchVerifyItemResult(BaseModel):
    index: int
    item_id: str | None = None
    success: bool
    result: VerifyApiResponse | None = None
    error: str | None = None


class BatchVerifySummary(BaseModel):
    total_items: int
    approved_count: int = 0
    abstained_count: int = 0
    qualified_count: int = 0
    escalated_count: int = 0
    error_count: int = 0
    total_latency_ms: int = 0
    total_cost_usd: float = 0.0


class BatchVerifyResponse(BaseModel):
    summary: BatchVerifySummary
    results: list[BatchVerifyItemResult]


# --- Compliance Certificate Schemas ---

class VerifiedQuoteClaim(BaseModel):
    claim_id: str
    verbatim_quote: str | None = None
    matched_doc_id: str | None = None
    quote_verified: bool = False
    numeric_mismatch: bool = False
    fy_mismatch: bool = False
    cross_lab_supported: bool = False


class ComplianceCertificateResponse(BaseModel):
    audit_id: str
    issued_at_utc: str
    verdict: str
    policy_applied: str
    safe_to_publish: bool
    primary_model: str
    auditor_model: str | None = None
    prev_hash: str | None = None
    record_hash: str | None = None
    chain_verified: bool
    latency_ms: int = 0
    estimated_cost_usd: float | None = None
    verified_quotes: list[VerifiedQuoteClaim] = Field(default_factory=list)
    certificate_seal_sha256: str
    ed25519_key_id: str | None = None
    ed25519_signature: str | None = None
    ledger_seq_index: int | None = None
    ledger_leaf_hash: str | None = None
    issuer: str = "MNB Veritas Forensic Evidence Engine"


# --- Cryptographic Signing & RFC 9162 Ledger Schemas (Phase 3 & 4) ---

class PublicSigningKeyResponse(BaseModel):
    key_id: str
    algorithm: str = "Ed25519"
    public_key_b64u: str


class ProofReceiptClaimDigest(BaseModel):
    claim_id: str
    claim_text_sha256: str
    claim_verdict: str
    matched_doc_id: str | None = None
    quote_verified: bool = False


class ProofReceiptResponse(BaseModel):
    receipt_version: str = "1.0"
    audit_id: str
    seq_index: int | None = None
    leaf_hash: str | None = None
    receipt_sha256: str
    policy: str
    decision: str
    verdict: str
    timestamp: str
    query_sha256: str
    answer_sha256: str
    answer_length: int
    claims_digest: str
    claim_verdicts: list[ProofReceiptClaimDigest] = Field(default_factory=list)
    source_ids: list[str] = Field(default_factory=list)
    primary_model: str
    auditor_model: str | None = None
    record_hash: str | None = None
    key_id: str
    algorithm: str = "Ed25519"
    public_key_b64u: str
    signature_ed25519: str


class LedgerSnapshotResponse(BaseModel):
    snapshot_id: str
    tree_size: int
    root_hash: str
    key_id: str
    public_key_b64u: str
    signature_ed25519: str
    immutable_mode: bool = True
    created_at: datetime


class LedgerProofResponse(BaseModel):
    audit_id: str
    seq_index: int
    tree_size: int
    leaf_hash: str
    receipt_sha256: str
    root_hash: str
    snapshot_id: str
    snapshot_key_id: str
    snapshot_signature_ed25519: str
    audit_path: list[str] = Field(default_factory=list)
    verified_locally: bool = True


# --- App Key Schemas ---

class AppKeyCreateRequest(BaseModel):
    app_name: str = Field(..., min_length=2, max_length=64)
    rate_limit_per_minute: int = Field(default=60, ge=1, le=10000)
    org_id: str | None = Field(default=None, min_length=2, max_length=64)
    project_id: str | None = Field(default=None, min_length=2, max_length=64)
    allowed_policies: list[PolicyMode] = Field(
        default_factory=lambda: [PolicyMode.STANDARD, PolicyMode.BALANCED, PolicyMode.STRICT]
    )


class AppKeyOut(BaseModel):
    id: str
    app_name: str
    org_id: str = "default_org"
    project_id: str = "default_project"
    key_prefix: str
    rate_limit_per_minute: int
    allowed_policies: list[str] = Field(default_factory=lambda: ["standard", "balanced", "strict"])
    is_active: bool
    created_at: datetime
    last_used_at: datetime | None = None


class ProjectPolicyUpdateRequest(BaseModel):
    no_content_mode: bool = False
    retention_days: int | None = Field(default=None, ge=0, le=3650)


class ProjectPolicyResponse(BaseModel):
    org_id: str
    project_id: str
    no_content_mode: bool
    retention_days: int | None = None
    updated_at: datetime


class RetentionSweepRequest(BaseModel):
    org_id: str | None = None
    retention_days_override: int | None = Field(default=None, ge=0, le=3650)


class RetentionSweepResponse(BaseModel):
    status: str = "ok"
    scrubbed_rows: int
    policies_checked: int
    details: str


class AppKeyCreatedResponse(AppKeyOut):
    raw_key: str


# --- Human Escalation Review Schemas ---

class HumanReviewRequest(BaseModel):
    decision: str = Field(..., description="'APPROVE' or 'REJECT'")
    reviewer: str = Field(..., min_length=2)
    notes: str = Field(default="", max_length=1000)


class HumanReviewResponse(BaseModel):
    audit_id: str
    previous_verdict: str
    new_verdict: str
    reviewer: str
    reviewed_at: datetime
    notes: str
    is_safe_to_publish: bool
