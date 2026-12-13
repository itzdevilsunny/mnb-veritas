export type LabProvider = "anthropic" | "openai" | "google" | "xai" | "ollama" | "auto";
export type PolicyMode = "standard" | "balanced" | "strict";
export type Verdict = "APPROVE" | "QUALIFY" | "ABSTAIN" | "ESCALATE";
export type VeritasVerdict = Verdict;
export type ClaimVerdict =
  | "supported"
  | "contradicted"
  | "insufficient_evidence"
  | "unverifiable"
  | "not_applicable";
export type DecisionLabel = "approve" | "qualify" | "abstain" | "human_review";

export type CrossLabStatus = "entailed" | "rejected" | "unavailable" | "skipped";
export type SourceStatus = "valid" | "expired" | "not_yet_valid" | "missing";
export type AuthorityTier = "statutory" | "regulatory" | "advisory" | "draft";

export interface SourceInput {
  doc_id: string;
  title: string;
  text: string;
  valid_from: string; // YYYY-MM-DD
  valid_until?: string | null;
  is_primary?: boolean;
  authority_tier?: AuthorityTier;
}

export type SourceDocumentInput = SourceInput;

export interface ManagedSource {
  id: string;
  doc_id: string;
  title: string;
  text: string;
  valid_from: string;
  valid_until: string | null;
  is_primary: boolean;
  is_active: boolean;
  is_currently_valid: boolean;
  authority_tier?: AuthorityTier | string;
  has_embedding?: boolean;
  page_count?: number | null;
  chunk_count?: number | null;
  created_at: string;
}

export type SourceRow = ManagedSource;

export interface ClaimAudit {
  claim_id: string;
  claim_text: string;
  is_factual: boolean;
  is_critical?: boolean;
  claim_verdict?: ClaimVerdict;
  matched_doc_id: string | null;
  verbatim_quote: string | null;
  source_status?: SourceStatus;
  source_is_primary?: boolean;
  source_expired: boolean;
  quote_verified: boolean;
  numeric_mismatch: boolean;
  fy_mismatch: boolean;
  cross_lab_status?: CrossLabStatus;
  cross_lab_supported: boolean;
  calibrated_confidence?: number | null;
  included_in_answer?: boolean;
  reasons: string[];
  page_number?: number | null;
  chunk_index?: number | null;
}

export interface RevisionClaimEntry {
  claim_id: string;
  claim_text: string;
  claim_verdict: ClaimVerdict;
  action: "kept" | "removed_with_correction" | "marked_unverified" | "not_applicable";
  citation_index?: number | null;
  matched_doc_id?: string | null;
  correction_quote?: string | null;
  reasons?: string[];
}

export interface RevisionSummary {
  revised_answer: string;
  citations: Array<Record<string, string>>;
  removed_contradictions: RevisionClaimEntry[];
  marked_unverified: RevisionClaimEntry[];
  reverify_audit_id?: string | null;
  reverify_verdict?: Verdict | null;
  reverify_decision?: DecisionLabel | null;
  zero_contradictions_confirmed: boolean;
}

export type ClaimAuditItem = ClaimAudit;

export interface GatewayTelemetry {
  primary_model: string;
  auditor_model: string | null;
  moe_route?: string;
  circuit_state?: string;
  failover_triggered: boolean;
  failed_attempts?: string[];
  latency_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  estimated_cost_usd?: number;
  numeric_concord_pct?: number;
  temporal_bound?: string;
  failure_reason?: string | null;
}

export interface VerifyRequest {
  query: string;
  policy?: PolicyMode;
  policy_mode?: PolicyMode;
  preferred_labs?: LabProvider[];
  reference_date?: string;
  inline_sources?: SourceInput[];
  source_ids?: string[];
  include_revision?: boolean;
}

export interface VerifyResponse {
  audit_id: string;
  verdict: Verdict;
  decision?: DecisionLabel;
  answer: string;
  policy_applied: PolicyMode;
  examiner_mode?: string;
  calibrated_confidence?: number | null;
  telemetry: GatewayTelemetry;
  claim_audits: ClaimAudit[];
  warnings: string[];
  revision?: RevisionSummary | null;
  parent_audit_id?: string | null;
  created_at: string;
}

export interface AuditRow {
  audit_id: string;
  org_id?: string;
  project_id?: string;
  query_text: string | null;
  verdict: Verdict;
  answer: string | null;
  query_sha256?: string | null;
  answer_sha256?: string | null;
  answer_length?: number | null;
  content_redacted?: boolean;
  policy_applied: PolicyMode | string;
  primary_model: string;
  auditor_model: string | null;
  failover_triggered?: boolean;
  latency_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  estimated_cost_usd?: number | null;
  claim_audits: ClaimAudit[];
  warnings: string[];
  created_at: string;
  prev_hash?: string | null;
  record_hash?: string | null;
}

export type AuditLogItem = AuditRow;

export interface AuditChainStatus {
  valid: boolean;
  checked_count: number;
  latest_record_hash: string | null;
  first_broken_audit_id: string | null;
  details: string;
}

export interface BatchVerifyItemRequest {
  item_id?: string;
  query: string;
  policy?: PolicyMode;
  preferred_labs?: LabProvider[];
  reference_date?: string;
  source_ids?: string[];
}

export interface BatchVerifyRequest {
  items: BatchVerifyItemRequest[];
  policy?: PolicyMode;
  preferred_labs?: LabProvider[];
  reference_date?: string;
  source_ids?: string[];
  concurrency_limit?: number;
}

export interface BatchVerifyItemResult {
  index: number;
  item_id?: string | null;
  success: boolean;
  result?: VerifyResponse | null;
  error?: string | null;
}

export interface BatchVerifySummary {
  total_items: number;
  approved_count: number;
  abstained_count: number;
  qualified_count: number;
  escalated_count: number;
  error_count: number;
  total_latency_ms: number;
  total_cost_usd: number;
}

export interface BatchVerifyResponse {
  summary: BatchVerifySummary;
  results: BatchVerifyItemResult[];
}

export interface VerifiedQuoteClaim {
  claim_id: string;
  verbatim_quote?: string | null;
  matched_doc_id?: string | null;
  quote_verified: boolean;
  numeric_mismatch: boolean;
  fy_mismatch: boolean;
  cross_lab_supported: boolean;
}

export interface ComplianceCertificate {
  audit_id: string;
  issued_at_utc: string;
  verdict: Verdict;
  policy_applied: PolicyMode | string;
  safe_to_publish: boolean;
  primary_model: string;
  auditor_model?: string | null;
  prev_hash?: string | null;
  record_hash?: string | null;
  chain_verified: boolean;
  latency_ms: number;
  estimated_cost_usd?: number | null;
  verified_quotes: VerifiedQuoteClaim[];
  certificate_seal_sha256: string;
  issuer: string;
}

export interface PdfUploadResult {
  base_doc_id: string;
  title?: string;
  filename: string;
  total_pages: number;
  chunks_created: number;
}

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN" | "UNREACHABLE";

export interface ProviderHealth {
  lab: LabProvider;
  configured: boolean;
  model: string | null;
  state: CircuitState;
  consecutive_failures: number;
  retry_after_s: number;
  backend: string;
  reachable?: boolean;
}

export interface ProvidersHealth {
  backend: string;
  redis_connected?: boolean;
  providers: ProviderHealth[];
}

export interface BenchmarkCaseResult {
  case_id: string;
  name: string;
  category: string;
  query: string;
  policy: PolicyMode;
  expected_verdict: string;
  actual_verdict: string;
  passed: boolean;
  latency_ms: number;
  claims_verified: number;
  details: string;
  answer_preview: string;
  audit_id?: string;
  prompt_tokens?: number;
  completion_tokens?: number;
  estimated_cost_usd?: number;
  quote_verified?: boolean;
  scale_check_passed?: boolean;
  fy_check_passed?: boolean;
  cross_lab_passed?: boolean;
  verbatim_quotes?: string[];
  rejection_reasons?: string[];
}

export interface BenchmarkSuiteReport {
  suite_id: string;
  executed_at: string;
  total_cases: number;
  passed_cases: number;
  accuracy_pct: number;
  hallucination_catch_rate_pct: number;
  avg_latency_ms: number;
  total_estimated_cost_usd: number;
  negative_cases_count?: number;
  false_approvals_count?: number;
  false_approval_rate?: number;
  wilson_95_ci_low?: number;
  wilson_95_ci_high?: number;
  release_gate_passed?: boolean;
  cases: BenchmarkCaseResult[];
}

export interface CustomTestCase {
  case_id: string;
  name: string;
  query: string;
  policy: PolicyMode;
  ref_date: string;
  expected_verdict: "APPROVE" | "ABSTAIN" | "QUALIFY" | "ESCALATE";
  category: string;
  test_goal: string;
}

export interface PublicSigningKey {
  key_id: string;
  algorithm: string;
  public_key_b64u: string;
}

export interface ProofReceiptClaimDigest {
  claim_id: string;
  claim_text_sha256: string;
  claim_verdict: string;
  matched_doc_id?: string | null;
  quote_verified: boolean;
}

export interface ProofReceipt {
  receipt_version: string;
  audit_id: string;
  seq_index?: number | null;
  leaf_hash?: string | null;
  receipt_sha256: string;
  policy: string;
  decision: string;
  verdict: string;
  timestamp: string;
  query_sha256: string;
  answer_sha256: string;
  answer_length: number;
  claims_digest: string;
  claim_verdicts: ProofReceiptClaimDigest[];
  source_ids: string[];
  primary_model: string;
  auditor_model?: string | null;
  record_hash?: string | null;
  key_id: string;
  algorithm: string;
  public_key_b64u: string;
  signature_ed25519: string;
}

export interface LedgerSnapshot {
  snapshot_id: string;
  tree_size: number;
  root_hash: string;
  key_id: string;
  public_key_b64u: string;
  signature_ed25519: string;
  immutable_mode?: boolean;
  created_at: string;
}

export interface ProjectPolicy {
  org_id: string;
  project_id: string;
  no_content_mode: boolean;
  retention_days: number | null;
  updated_at: string;
}

export interface RetentionSweepResult {
  status: string;
  scrubbed_rows: number;
  policies_checked: number;
  details: string;
}

export interface LedgerProof {
  audit_id: string;
  seq_index: number;
  tree_size: number;
  leaf_hash: string;
  receipt_sha256: string;
  root_hash: string;
  snapshot_id: string;
  snapshot_key_id: string;
  snapshot_signature_ed25519: string;
  audit_path: string[];
  verified_locally: boolean;
}

