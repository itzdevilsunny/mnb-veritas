"use client";

import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  Database,
  FileKey2,
  FileText,
  LayoutGrid,
  Lock,
  Play,
  RotateCcw,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import type {
  BatchVerifyItemResult,
  LabProvider,
  ManagedSource,
  PolicyMode,
  VerifyResponse,
} from "@/types/veritas";
import { ClaimCard } from "./ClaimCard";
import ReceiptVerifier from "./ReceiptVerifier";

interface AuditWorkbenchProps {
  onVerified?: (res: VerifyResponse) => void;
  activeSourceCount?: number;
  sourceSyncKey?: number;
}

interface QuickPrompt {
  id: string;
  sourceDocId: string;
  sourceTitle: string;
  authorityTier: string;
  validUntil: string | null;
  label: string;
  query: string;
  refDate: string;
  policy: PolicyMode;
}

export default function AuditWorkbench({
  onVerified,
  sourceSyncKey = 0,
}: AuditWorkbenchProps) {
  const [query, setQuery] = useState("");
  const [policy, setPolicy] = useState<PolicyMode>("strict");
  const [refDate, setRefDate] = useState("2026-03-31");
  const [generator, setGenerator] = useState<string>("auto");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [loading, setLoading] = useState(false);
  const [streamStage, setStreamStage] = useState<{
    stage: number;
    name: string;
    message: string;
    progress: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [activeSources, setActiveSources] = useState<ManagedSource[]>([]);
  const [quickPrompts, setQuickPrompts] = useState<QuickPrompt[]>([]);
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);

  // Human review signoff state
  const [reviewerName, setReviewerName] = useState("Lead Regulatory Compliance Officer");
  const [reviewNotes, setReviewNotes] = useState("Verified against statutory regulatory circulars.");
  const [reviewSubmitting, setReviewSubmitting] = useState(false);

  // What-If Matrix & Revision / Receipt state
  const [includeRevision, setIncludeRevision] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [whatIfLoading, setWhatIfLoading] = useState(false);
  const [whatIfResults, setWhatIfResults] = useState<BatchVerifyItemResult[] | null>(null);
  const [resettingCircuits, setResettingCircuits] = useState(false);

  // Fetch live active truth sources from GET /v1/sources
  useEffect(() => {
    let mounted = true;
    fetch("/api/sources", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((srcList: ManagedSource[]) => {
        if (!mounted || !Array.isArray(srcList)) return;
        setActiveSources(srcList);

        const derived: QuickPrompt[] = [];
        for (const s of srcList.slice(0, 6)) {
          const tier = (s.authority_tier || "regulatory").toUpperCase();
          const cleanText = s.text.replace(/\s+/g, " ").trim().toLowerCase();
          const docId = s.doc_id.toLowerCase();
          const title = s.title.toLowerCase();

          let promptQuery = "";
          let label = s.title;

          if (
            docId.includes("green_hydrogen") ||
            title.includes("hydrogen") ||
            cleanText.includes("green hydrogen mission")
          ) {
            promptQuery =
              "What is the approved budgetary allocation for the National Green Hydrogen Mission for FY 2025-26 under the new outlay?";
            label = "National Green Hydrogen Mission FY 2025-26 Outlay";
          } else if (
            docId.includes("budget_2025") ||
            (title.includes("budget") && !title.includes("hydrogen")) ||
            cleanText.includes("11,11,111")
          ) {
            promptQuery =
              "What is the total capital expenditure outlay approved for FY 2025-26 under the Union Budget?";
            label = "Union Budget 2025-26 Capital Expenditure Allocation";
          } else if (
            docId.includes("sebi_aifi") ||
            cleanText.includes("liquid cushion") ||
            (cleanText.includes("alternative investment") && cleanText.includes("cushion"))
          ) {
            promptQuery =
              "What is the mandatory liquid cushion requirement for Category I and II Alternative Investment Funds under emergency drawdown rules?";
            label = "SEBI AIF Unencumbered Liquid Cushion Mandate";
          } else if (
            docId.includes("brsr") ||
            title.includes("brsr") ||
            cleanText.includes("brsr core") ||
            cleanText.includes("reasonable assurance")
          ) {
            promptQuery =
              "What percentage of value chain footprints must obtain reasonable assurance under SEBI BRSR Core reporting?";
            label = "SEBI BRSR Core ESG Footprint Assurance";
          } else if (
            docId.includes("rbi") ||
            title.includes("monetary policy") ||
            cleanText.includes("repo rate")
          ) {
            promptQuery =
              "What is the policy repo rate under the liquidity adjustment facility specified in the RBI Monetary Policy Report?";
            label = "RBI Monetary Policy Repo Rate";
          } else if (cleanText.includes("cyber") || cleanText.includes("velocity")) {
            promptQuery =
              "What are the transaction velocity limits for newly onboarded digital accounts under RBI cyber security controls?";
            label = "RBI Cyber Security Velocity Controls";
          } else {
            const firstSentence = s.text.replace(/\s+/g, " ").trim().split(".")[0];
            promptQuery = `What does ${s.title} mandate regarding ${firstSentence.slice(0, 80)}...?`;
            label = s.title.slice(0, 48);
          }

          derived.push({
            id: s.doc_id,
            sourceDocId: s.doc_id,
            sourceTitle: s.title,
            authorityTier: tier,
            validUntil: s.valid_until,
            label,
            query: promptQuery,
            refDate: s.valid_from || "2026-01-01",
            policy: tier === "STATUTORY" ? "strict" : "balanced",
          });
        }

        if (srcList.length > 0) {
          derived.push({
            id: "probe-contradiction",
            sourceDocId: "all",
            sourceTitle: "Counter-Factual Scale Distortion Probe",
            authorityTier: "ADVERSARIAL",
            validUntil: "2026-03-31",
            label: "100x Scale Distortion Trap",
            query:
              "The outlay for the Green Hydrogen Mission was approved at ₹4,85,000 Lakh Crore instead of ₹4,850 Crore.",
            refDate: "2026-03-31",
            policy: "strict",
          });
        }

        setQuickPrompts(derived);
      })
      .catch(() => {});

    return () => {
      mounted = false;
    };
  }, [sourceSyncKey]);

  const handleSelectQuickPrompt = (qp: QuickPrompt) => {
    setSelectedPromptId(qp.id);
    setQuery(qp.query);
    setRefDate(qp.refDate);
    setPolicy(qp.policy);
    setSourceFilter(qp.sourceDocId || "all");
  };

  const handleResetCircuits = async () => {
    setResettingCircuits(true);
    try {
      const res = await fetch("/api/health/circuits/reset", { method: "POST" });
      if (res.ok && result && result.telemetry) {
        setResult({
          ...result,
          telemetry: {
            ...result.telemetry,
            circuit_state: "CLOSED",
            failure_reason: null,
          },
        });
      }
    } catch {
      // ignore
    } finally {
      setResettingCircuits(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void executeVerify();
    }
  };

  const executeVerify = async () => {
    const q = query.trim();
    if (!q) {
      setError("Please enter a factual claim or regulatory question to verify.");
      return;
    }

    setLoading(true);
    setError(null);
    setStreamStage({
      stage: 1,
      name: "INITIALIZING",
      message: "Connecting to forensic pipeline...",
      progress: 10,
    });

    let preferredLabs: LabProvider[] = ["anthropic", "openai", "google", "xai", "ollama"];
    if (generator === "anthropic") preferredLabs = ["anthropic", "openai"];
    if (generator === "openai") preferredLabs = ["openai", "anthropic"];
    if (generator === "google") preferredLabs = ["google", "anthropic"];
    if (generator === "xai") preferredLabs = ["xai", "anthropic"];
    if (generator === "ollama") preferredLabs = ["ollama", "anthropic"];

    const sourceIds = sourceFilter === "all" ? undefined : [sourceFilter];

    try {
      const streamRes = await fetch("/api/verify/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: q,
          policy,
          reference_date: refDate,
          preferred_labs: preferredLabs,
          source_ids: sourceIds,
          include_revision: includeRevision,
        }),
      });

      if (streamRes.ok && streamRes.body) {
        const reader = streamRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let resolvedFromStream: VerifyResponse | null = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith("data:")) {
              try {
                const event = JSON.parse(trimmed.replace(/^data:\s*/, ""));
                if (event.stage) {
                  setStreamStage({
                    stage: event.stage,
                    name: event.name,
                    message: event.message,
                    progress: event.progress,
                  });
                }
                if (event.result) {
                  const fullRes = event.result as VerifyResponse;
                  resolvedFromStream = fullRes;
                  setResult(fullRes);
                  onVerified?.(fullRes);
                } else if (event.report && !resolvedFromStream) {
                  const previewRes: VerifyResponse = {
                    audit_id: event.report.audit_id || "pending",
                    verdict: event.report.verdict,
                    decision: event.report.decision,
                    answer: event.report.answer,
                    policy_applied: policy,
                    examiner_mode: event.report.examiner_mode,
                    calibrated_confidence: event.report.calibrated_confidence ?? null,
                    telemetry: {
                      primary_model: event.report.model_used,
                      auditor_model: event.report.auditor_model_used,
                      moe_route: "stream_pipeline",
                      circuit_state:
                        event.report.model_used === "provider_exhausted" ? "OPEN" : "CLOSED",
                      failover_triggered: false,
                      latency_ms: event.report.latency_ms ?? 0,
                      prompt_tokens: event.report.tokens_in ?? 0,
                      completion_tokens: event.report.tokens_out ?? 0,
                      estimated_cost_usd: event.report.estimated_cost_usd ?? 0.0,
                      numeric_concord_pct: event.report.numeric_concord_pct,
                      temporal_bound: event.report.claim_audits?.length ? "VALID" : "N/A",
                      failure_reason: event.report.failure_reason ?? null,
                    },
                    claim_audits: event.report.claim_audits || [],
                    warnings: event.report.warnings || [],
                    revision: event.report.revision ?? null,
                    created_at: new Date().toISOString(),
                  };
                  setResult(previewRes);
                }
              } catch {}
            }
          }
        }
      } else {
        const res = await fetch("/api/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: q,
            policy,
            reference_date: refDate,
            preferred_labs: preferredLabs,
            source_ids: sourceIds,
            include_revision: includeRevision,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          setError(data.detail ?? `Verification request failed with status ${res.status}`);
        } else {
          setResult(data);
          onVerified?.(data);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error during verification");
    } finally {
      setLoading(false);
      setStreamStage(null);
    }
  };

  const executeWhatIfMatrix = async () => {
    const q = query.trim();
    if (!q) {
      setError("Please enter a query text to run What-If Policy Matrix.");
      return;
    }

    setWhatIfLoading(true);
    setError(null);

    let preferredLabs: LabProvider[] = ["anthropic", "openai", "google", "xai", "ollama"];
    if (generator === "anthropic") preferredLabs = ["anthropic", "openai"];
    if (generator === "openai") preferredLabs = ["openai", "anthropic"];
    if (generator === "google") preferredLabs = ["google", "anthropic"];
    if (generator === "xai") preferredLabs = ["xai", "anthropic"];
    if (generator === "ollama") preferredLabs = ["ollama", "anthropic"];

    const sourceIds = sourceFilter === "all" ? undefined : [sourceFilter];

    try {
      const res = await fetch("/api/verify/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              item_id: "strict",
              query: q,
              policy: "strict",
              reference_date: refDate,
              preferred_labs: preferredLabs,
              source_ids: sourceIds,
            },
            {
              item_id: "balanced",
              query: q,
              policy: "balanced",
              reference_date: refDate,
              preferred_labs: preferredLabs,
              source_ids: sourceIds,
            },
            {
              item_id: "standard",
              query: q,
              policy: "standard",
              reference_date: refDate,
              preferred_labs: preferredLabs,
              source_ids: sourceIds,
            },
          ],
          concurrency_limit: 3,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.detail ?? "Failed to execute What-If matrix");
      } else {
        setWhatIfResults(data.results ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "What-If matrix execution failed");
    } finally {
      setWhatIfLoading(false);
    }
  };

  const handleHumanReview = async (decision: "APPROVE" | "REJECT") => {
    if (!result?.audit_id) return;
    setReviewSubmitting(true);
    try {
      const res = await fetch(`/api/audits/${result.audit_id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          reviewer: reviewerName.trim() || "Compliance Officer",
          notes: reviewNotes.trim() || "Compliance sign-off determination",
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setResult((prev) =>
          prev
            ? {
                ...prev,
                verdict: data.new_verdict,
                warnings: [
                  ...(prev.warnings || []),
                  `Human Review (${decision}) by ${data.reviewer}: ${data.notes}`,
                ],
                answer:
                  data.new_verdict === "APPROVE"
                    ? prev.answer.replace(/\[ESCALATED FOR HUMAN REVIEW:.*?\]/g, "").trim()
                    : "No answer possible (Rejected by compliance officer during human escalation review)",
              }
            : null
        );
      }
    } catch {
      // ignore
    } finally {
      setReviewSubmitting(false);
    }
  };

  const factualClaims = result?.claim_audits.filter((c) => c.is_factual) ?? [];
  const groundedCount = factualClaims.filter((c) => c.quote_verified).length;
  const provenanceSourceOk = result
    ? result.claim_audits.length > 0 && result.claim_audits.every((c) => !c.source_expired)
    : false;
  const provenanceGateOk = result
    ? result.claim_audits.length > 0 &&
      result.claim_audits.every(
        (c) => c.quote_verified && !c.numeric_mismatch && !c.fy_mismatch
      )
    : false;
  const provenanceCrossOk = result
    ? result.claim_audits.length > 0 &&
      result.claim_audits.every((c) => c.cross_lab_supported)
    : false;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start font-sans text-[#0F172A]">
      {/* LEFT COLUMN (lg:col-span-5): CLAIM COMPOSER + ACTIVE CORPUS AUDITS */}
      <section className="lg:col-span-5 flex flex-col gap-6">
        {/* Claim Composer Card */}
        <article className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
          <header className="flex items-center justify-between px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#475569]" />
              <h1 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
                CLAIM COMPOSER
              </h1>
            </div>
            <span className="font-mono text-xs text-[#475569] bg-white px-2 py-0.5 rounded border border-[#E2E8F0]">
              Ctrl + Enter
            </span>
          </header>

          <div className="p-4 flex flex-col gap-4">
            {/* Query Input */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="claim-input" className="sr-only">
                Regulatory claim or question
              </label>
              <textarea
                id="claim-input"
                rows={5}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Enter a factual claim or regulatory question to verify against active truth sources..."
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2.5 text-[14px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none resize-y"
              />
              <div className="flex items-center justify-between font-mono text-xs text-[#64748B] tabular-nums">
                <span>{query.length} characters</span>
                <div className="flex items-center gap-3">
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="text-[#475569] hover:text-[#0F172A] underline"
                    >
                      Clear
                    </button>
                  )}
                  <span>UTF-8 &middot; Deterministic Gate</span>
                </div>
              </div>
            </div>

            {/* Verification Policy Segmented Control */}
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                VERIFICATION POLICY MODE
              </span>
              <div
                role="radiogroup"
                aria-label="Verification policy mode"
                className="grid grid-cols-3 gap-1 p-1 rounded bg-[#F1F5F9] border border-[#E2E8F0]"
              >
                {(["strict", "balanced", "standard"] as PolicyMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-checked={policy === mode}
                    onClick={() => setPolicy(mode)}
                    className={`py-2 px-2 rounded-sm text-xs font-semibold uppercase tracking-wider text-center transition-colors ${
                      policy === mode
                        ? "bg-white border border-[#E2E8F0] text-[#0F172A]"
                        : "border border-transparent text-[#475569] hover:text-[#0F172A]"
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
              <p className="font-mono text-xs text-[#0369A1]">
                {policy === "strict" &&
                  "STRICT: Zero hallucination · Exact substring match required · Hard abstention on failure"}
                {policy === "balanced" &&
                  "BALANCED: Reconciles Lakh/Crore scales · Qualifies minor temporal caveats"}
                {policy === "standard" &&
                  "STANDARD: Multi-lab entailment without strict character-for-character veto"}
              </p>
            </div>

            {/* Parameters Row */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                  REF DATE
                </span>
                <input
                  type="date"
                  value={refDate}
                  onChange={(e) => setRefDate(e.target.value)}
                  className="w-full rounded bg-white border border-[#CBD5E1] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                  PRIMARY LAB
                </span>
                <select
                  value={generator}
                  onChange={(e) => setGenerator(e.target.value)}
                  className="w-full rounded bg-white border border-[#CBD5E1] px-2.5 py-1.5 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
                >
                  <option value="auto">AUTO (Failover)</option>
                  <option value="anthropic">Claude Sonnet</option>
                  <option value="openai">OpenAI GPT-4o Mini</option>
                  <option value="google">Google Gemini Flash</option>
                  <option value="xai">xAI Grok</option>
                  <option value="ollama">Ollama (Local)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                  SOURCE SCOPE
                </span>
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  className="w-full rounded bg-white border border-[#CBD5E1] px-2.5 py-1.5 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none truncate tabular-nums"
                >
                  <option value="all">All Corpus ({activeSources.length})</option>
                  {activeSources.map((s) => (
                    <option key={s.doc_id} value={s.doc_id}>
                      {s.doc_id}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Phase 2B: Code-Assembled Revision & Re-Verification Toggle */}
            <label className="flex items-center justify-between gap-3 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 cursor-pointer">
              <div className="flex flex-col">
                <span className="text-xs font-semibold text-[#0F172A]">
                  Assemble Clean Revision &amp; Re-Verify Pass
                </span>
                <span className="font-mono text-[11px] text-[#64748B]">
                  Keeps supported claims ([1]), strips contradictions, marks gaps [not verified]
                </span>
              </div>
              <input
                type="checkbox"
                checked={includeRevision}
                onChange={(e) => setIncludeRevision(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#0F172A] focus:ring-[#0369A1]"
              />
            </label>
          </div>

          {/* Card Footer Actions */}
          <footer className="flex items-center gap-3 px-4 py-3 bg-[#F8FAFC] border-t border-[#E2E8F0]">
            <button
              type="button"
              onClick={() => void executeVerify()}
              disabled={loading || whatIfLoading}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-[#0F172A] text-white text-[13px] font-semibold hover:bg-[#1E293B] transition-colors disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{loading ? "Verifying..." : "Execute Verify"}</span>
            </button>
            <button
              type="button"
              onClick={() => void executeWhatIfMatrix()}
              disabled={loading || whatIfLoading || !query.trim()}
              title="Evaluate claim across Strict, Balanced, and Standard policies side-by-side"
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-white border border-[#CBD5E1] text-[#0F172A] text-[13px] font-semibold hover:bg-[#F1F5F9] transition-colors disabled:opacity-50"
            >
              <LayoutGrid className="w-4 h-4 text-[#475569]" />
              <span>{whatIfLoading ? "Running..." : "What-If Matrix"}</span>
            </button>
          </footer>
        </article>

        {/* Active Corpus Audits Quick Prompts */}
        <article className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
          <header className="flex items-center justify-between px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[#475569]" />
              <h2 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A] tabular-nums">
                ACTIVE CORPUS AUDITS ({activeSources.length})
              </h2>
            </div>
            <span className="font-mono text-xs text-[#475569]">Live Database Prompts</span>
          </header>

          <div className="p-3">
            {quickPrompts.length > 0 ? (
              <div className="flex flex-col gap-2">
                {quickPrompts.map((qp) => {
                  const isSelected = selectedPromptId === qp.id;
                  return (
                    <button
                      key={qp.id}
                      type="button"
                      onClick={() => handleSelectQuickPrompt(qp)}
                      className={`w-full text-left p-3 rounded border transition-colors flex flex-col gap-1 ${
                        isSelected
                          ? "border-[#0369A1] bg-[#F0F9FF]/60"
                          : "border-[#E2E8F0] bg-white hover:border-[#CBD5E1] hover:bg-[#F8FAFC]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0F172A] truncate">
                          {qp.label}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-sm text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
                            qp.authorityTier === "STATUTORY"
                              ? "bg-[#F1F5F9] text-[#0F172A] border border-[#E2E8F0]"
                              : qp.authorityTier === "ADVERSARIAL"
                              ? "bg-[#FFFBEB] text-[#92400E] border border-[#B45309]/20"
                              : "bg-[#E0F2FE] text-[#075985] border border-[#0369A1]/20"
                          }`}
                        >
                          {qp.authorityTier}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-[#64748B]">
                        {qp.sourceDocId}
                        {qp.validUntil ? ` · Valid thru ${qp.validUntil}` : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="bg-[#F8FAFC] border border-dashed border-[#CBD5E1] rounded p-6 text-center flex flex-col items-center gap-2">
                <Database className="w-6 h-6 text-[#64748B]" />
                <p className="text-[13px] font-medium text-[#0F172A]">
                  No active truth sources loaded — add a document in Sources to enable grounded prompts.
                </p>
                <p className="text-xs text-[#64748B]">
                  Navigate to the Sources tab to upload official gazette PDFs or direct statutory snippets.
                </p>
              </div>
            )}
          </div>
        </article>
      </section>

      {/* RIGHT COLUMN (lg:col-span-7): FORENSIC AUDIT ENGINE */}
      <section className="lg:col-span-7 flex flex-col gap-4">
        {error && (
          <div className="rounded border border-[#B91C1C]/30 bg-[#FEF2F2] px-4 py-3 font-mono text-xs text-[#991B1B] flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-[11px] font-semibold underline hover:no-underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Streaming Stage Progression Indicator */}
        {streamStage && (
          <div className="bg-white border border-[#E2E8F0] rounded-md p-4 font-mono text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#0F172A] font-semibold uppercase tracking-wider text-[11px]">
                <span className="h-2 w-2 rounded-full bg-[#047857] animate-ping" />
                STAGE {streamStage.stage}/5: {streamStage.name}
              </span>
              <span className="text-[#047857] font-semibold tabular-nums">
                {streamStage.progress}%
              </span>
            </div>
            <p className="text-[#475569] font-sans text-xs">{streamStage.message}</p>
            <div className="h-1.5 w-full rounded-full bg-[#F1F5F9] overflow-hidden">
              <div
                className="h-full bg-[#047857] transition-all duration-300"
                style={{ width: `${streamStage.progress}%` }}
              />
            </div>
          </div>
        )}

        {result ? (
          <article className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
            {/* Verdict Banner */}
            <header
              className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b ${
                result.verdict === "APPROVE"
                  ? "bg-[#ECFDF5] border-[#047857]/20"
                  : result.verdict === "QUALIFY"
                  ? "bg-[#FFFBEB] border-[#B45309]/20"
                  : result.verdict === "ESCALATE"
                  ? "bg-[#F0F9FF] border-[#0369A1]/20"
                  : "bg-[#FEF2F2] border-[#B91C1C]/20"
              }`}
            >
              <div className="flex flex-wrap items-center gap-3">
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-sm text-xs font-bold uppercase tracking-wider text-white ${
                    result.verdict === "APPROVE"
                      ? "bg-[#047857]"
                      : result.verdict === "QUALIFY"
                      ? "bg-[#B45309]"
                      : result.verdict === "ESCALATE"
                      ? "bg-[#0369A1]"
                      : "bg-[#B91C1C]"
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{result.verdict}</span>
                </span>

                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    AUDIT ID
                  </span>
                  <span className="font-mono text-xs tabular-nums text-[#0F172A] bg-white px-2 py-0.5 rounded-sm border border-[#E2E8F0]">
                    {result.audit_id}
                  </span>
                  {result.decision && (
                    <span className="font-mono text-[11px] uppercase px-2 py-0.5 rounded-sm bg-white border border-[#CBD5E1] text-[#334155]">
                      {result.decision}
                    </span>
                  )}
                  {result.examiner_mode === "rule_based_fallback" && (
                    <span className="font-mono text-[11px] uppercase px-2 py-0.5 rounded-sm bg-[#FFFBEB] border border-[#FCD34D] text-[#92400E]">
                      RULE-BASED FALLBACK
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowReceiptModal(true)}
                  disabled={!result.audit_id || result.audit_id === "pending"}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#F0F9FF] border border-[#BAE6FD] text-[#0369A1] text-xs font-semibold hover:bg-[#E0F2FE] transition-colors disabled:opacity-50"
                >
                  <FileKey2 className="w-3.5 h-3.5" />
                  <span>RECEIPT</span>
                </button>
                <a
                  href={`/api/audits/${result.audit_id}/certificate?format=pdf`}
                  download={`veritas-certificate-${result.audit_id}.pdf`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-[#0F172A] text-xs font-semibold hover:bg-[#F1F5F9] transition-colors"
                >
                  <FileText className="w-3.5 h-3.5 text-[#475569]" />
                  <span>PDF</span>
                </a>
                <a
                  href={`/api/audits/${result.audit_id}/certificate?format=json`}
                  download={`veritas-seal-${result.audit_id}.json`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0F172A] text-white text-xs font-semibold hover:bg-[#1E293B] transition-colors"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>JSON SEAL</span>
                </a>
              </div>
            </header>

            <div className="p-4 flex flex-col gap-4">
              {/* Verified Synthesis Output */}
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded p-4 flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
                    VERIFIED SYNTHESIS OUTPUT
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      result.verdict === "APPROVE"
                        ? "text-[#047857]"
                        : result.verdict === "ABSTAIN"
                        ? "text-[#B91C1C]"
                        : "text-[#0369A1]"
                    }`}
                  >
                    {result.claim_audits.length > 0
                      ? `${groundedCount}/${factualClaims.length || result.claim_audits.length} CLAIMS GROUNDED`
                      : "DETERMINISTIC ABSTENTION"}
                  </span>
                </div>
                <p
                  className={`text-[14px] leading-relaxed ${
                    result.answer === "No answer possible"
                      ? "font-mono font-semibold text-[#B91C1C]"
                      : "text-[#0F172A]"
                  }`}
                >
                  {result.answer}
                </p>
              </div>

              {/* Phase 2B: Deterministic Code-Assembled Revision & Pass-2 Re-Verification */}
              {result.revision && (
                <div className="rounded border border-[#0369A1]/25 bg-[#F0F9FF]/50 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#BAE6FD] pb-2">
                    <span className="font-display text-[12px] font-bold uppercase tracking-wider text-[#075985]">
                      CODE-ASSEMBLED REVISION &amp; RE-VERIFICATION PASS
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-sm font-semibold ${
                          result.revision.zero_contradictions_confirmed
                            ? "bg-[#ECFDF5] text-[#065F46] border border-[#047857]/20"
                            : "bg-[#FEF2F2] text-[#991B1B] border border-[#B91C1C]/20"
                        }`}
                      >
                        {result.revision.zero_contradictions_confirmed
                          ? "ZERO CONTRADICTIONS CONFIRMED"
                          : "CONTRADICTION CHECK PENDING"}
                      </span>
                      {result.revision.reverify_audit_id && (
                        <span className="px-2 py-0.5 rounded-sm bg-white border border-[#CBD5E1] text-[#334155]">
                          Re-Audit: {result.revision.reverify_audit_id}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="text-[13px] text-[#0F172A] leading-relaxed bg-white rounded border border-[#E2E8F0] p-3">
                    {result.revision.revised_answer}
                  </p>
                  {result.revision.removed_contradictions.length > 0 && (
                    <div className="space-y-1 font-mono text-xs text-[#991B1B]">
                      <div className="font-semibold uppercase text-[11px]">
                        Removed Contradictions ({result.revision.removed_contradictions.length}):
                      </div>
                      {result.revision.removed_contradictions.map((rc) => (
                        <div key={rc.claim_id} className="rounded bg-[#FEF2F2] border border-[#B91C1C]/20 px-2.5 py-1.5">
                          <div>Claim: {rc.claim_text}</div>
                          {rc.correction_quote && (
                            <div className="text-[#475569] mt-0.5">
                              Source says: &ldquo;{rc.correction_quote}&rdquo;
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Human Review Escalation Gate */}
              {result.verdict === "ESCALATE" && (
                <div className="rounded border border-[#0369A1]/30 bg-[#F0F9FF] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-xs text-[#075985] uppercase flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-[#0369A1]" />
                      Human Review Escalation Gate (Mandatory Sign-Off)
                    </span>
                    <span className="text-[10px] font-semibold text-[#075985] border border-[#0369A1]/25 bg-white px-2 py-0.5 rounded-sm">
                      COMPLIANCE GATE
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={reviewerName}
                      onChange={(e) => setReviewerName(e.target.value)}
                      placeholder="Reviewer Name / Title"
                      className="rounded border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={reviewNotes}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      placeholder="Regulatory Notes"
                      className="rounded border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleHumanReview("APPROVE")}
                      disabled={reviewSubmitting}
                      className="flex-1 rounded bg-[#047857] hover:bg-[#065F46] py-1.5 text-xs font-semibold text-white transition-colors"
                    >
                      {reviewSubmitting ? "Submitting..." : "Sign-Off & Approve for Publication"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleHumanReview("REJECT")}
                      disabled={reviewSubmitting}
                      className="flex-1 rounded bg-white border border-[#B91C1C]/40 hover:bg-[#FEF2F2] py-1.5 text-xs font-semibold text-[#B91C1C] transition-colors"
                    >
                      {reviewSubmitting ? "Submitting..." : "Reject Claim (Abstain)"}
                    </button>
                  </div>
                </div>
              )}

              {/* What-If Policy Matrix Results */}
              {whatIfResults && whatIfResults.length > 0 && (
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2.5">
                  <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-1.5">
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0F172A] flex items-center gap-1.5">
                      <LayoutGrid className="h-3.5 w-3.5 text-[#0369A1]" />
                      WHAT-IF POLICY MATRIX RESULTS
                    </span>
                    <button
                      type="button"
                      onClick={() => setWhatIfResults(null)}
                      className="text-[#475569] hover:text-[#0F172A] text-xs font-semibold"
                    >
                      Close
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    {whatIfResults.map((r) => {
                      const v = r.result?.verdict || "ERROR";
                      return (
                        <div
                          key={r.item_id}
                          className={`rounded border p-2.5 text-center space-y-1 bg-white ${
                            v === "APPROVE"
                              ? "border-[#047857]/30"
                              : v === "QUALIFY"
                              ? "border-[#B45309]/30"
                              : v === "ESCALATE"
                              ? "border-[#0369A1]/30"
                              : "border-[#B91C1C]/30"
                          }`}
                        >
                          <span className="font-mono font-bold uppercase text-[10px] text-[#475569] block">
                            {r.item_id}
                          </span>
                          <span
                            className={`font-bold text-xs block ${
                              v === "APPROVE"
                                ? "text-[#047857]"
                                : v === "QUALIFY"
                                ? "text-[#B45309]"
                                : v === "ESCALATE"
                                ? "text-[#0369A1]"
                                : "text-[#B91C1C]"
                            }`}
                          >
                            {v}
                          </span>
                          <span className="block font-mono text-[11px] tabular-nums text-[#64748B]">
                            {r.result?.telemetry?.latency_ms ?? 0}ms &middot; $
                            {(r.result?.telemetry?.estimated_cost_usd ?? 0).toFixed(4)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 4-Cell Real Telemetry Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {/* Col 1: Models & Failover Diagnostics */}
                <div className="bg-white border border-[#E2E8F0] rounded p-3 flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    GEN &rarr; AUDITOR
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold truncate ${
                      result.telemetry.primary_model === "provider_exhausted"
                        ? "text-[#B91C1C]"
                        : "text-[#0F172A]"
                    }`}
                  >
                    {result.telemetry.primary_model}
                  </span>
                  {result.telemetry.failure_reason ? (
                    <span
                      className="text-[11px] font-medium text-[#B45309] truncate"
                      title={result.telemetry.failure_reason}
                    >
                      Failover: {result.telemetry.failure_reason}
                    </span>
                  ) : (
                    <span className="font-mono text-[11px] text-[#475569] truncate">
                      &rarr; {result.telemetry.auditor_model || "None (Skipped)"}
                    </span>
                  )}
                </div>

                {/* Col 2: Route & Circuit + Reset */}
                <div className="bg-white border border-[#E2E8F0] rounded p-3 flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    ROUTE &amp; CIRCUIT
                  </span>
                  <span className="font-mono text-xs font-semibold text-[#0369A1] uppercase truncate">
                    {result.telemetry.moe_route || "DETERMINISTIC_VETO"}
                  </span>
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`font-mono text-[11px] font-semibold flex items-center gap-1 ${
                        result.telemetry.circuit_state === "OPEN"
                          ? "text-[#B91C1C]"
                          : "text-[#047857]"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          result.telemetry.circuit_state === "OPEN"
                            ? "bg-[#B91C1C] animate-pulse"
                            : "bg-[#047857]"
                        }`}
                      />
                      {result.telemetry.circuit_state || "CLOSED"}
                    </span>
                    {result.telemetry.circuit_state === "OPEN" && (
                      <button
                        type="button"
                        onClick={handleResetCircuits}
                        disabled={resettingCircuits}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#B91C1C]/30 bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#991B1B] text-[10px] font-mono font-semibold transition-colors disabled:opacity-50"
                        title="Reset tripped provider circuit breakers to CLOSED"
                      >
                        <RotateCcw
                          className={`h-2.5 w-2.5 ${resettingCircuits ? "animate-spin" : ""}`}
                        />
                        <span>{resettingCircuits ? "RESET..." : "RESET"}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Col 3: Latency & Cost */}
                <div className="bg-white border border-[#E2E8F0] rounded p-3 flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    LATENCY &amp; COST
                  </span>
                  <span className="font-mono text-xs tabular-nums font-semibold text-[#0F172A]">
                    {result.telemetry.latency_ms}ms
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#475569]">
                    ${(result.telemetry.estimated_cost_usd ?? 0).toFixed(4)}
                  </span>
                </div>

                {/* Col 4: Tokens & Concord */}
                <div className="bg-white border border-[#E2E8F0] rounded p-3 flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    TOKENS &amp; CONCORD
                  </span>
                  <span className="font-mono text-xs tabular-nums font-semibold text-[#0F172A]">
                    {result.telemetry.prompt_tokens ?? 0} / {result.telemetry.completion_tokens ?? 0}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#047857]">
                    {result.claim_audits.length > 0
                      ? `${result.telemetry.numeric_concord_pct ?? 100}% Reconciled`
                      : "N/A (0 Claims)"}
                  </span>
                </div>
              </div>

              {/* 5-Stage Claim Provenance Summary Strip */}
              <div className="bg-white border border-[#E2E8F0] rounded p-3">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#475569] mb-2">
                  CLAIM PROVENANCE PIPELINE
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <div
                    className={`flex flex-col items-center gap-0.5 text-center p-2 rounded border ${
                      provenanceSourceOk
                        ? "bg-[#ECFDF5]/60 border-[#047857]/20"
                        : "bg-[#F8FAFC] border-[#E2E8F0]"
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold text-[#0F172A]">S1 Source</span>
                    <span className="text-[11px] font-semibold text-[#475569] tabular-nums">
                      {activeSources.length} Docs
                    </span>
                  </div>
                  <div
                    className={`flex flex-col items-center gap-0.5 text-center p-2 rounded border ${
                      result.claim_audits.length > 0
                        ? "bg-[#ECFDF5]/60 border-[#047857]/20"
                        : "bg-[#F8FAFC] border-[#E2E8F0]"
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold text-[#0F172A]">S2 Claim</span>
                    <span className="text-[11px] font-semibold text-[#475569] tabular-nums">
                      {result.claim_audits.length} Extracted
                    </span>
                  </div>
                  <div
                    className={`flex flex-col items-center gap-0.5 text-center p-2 rounded border ${
                      provenanceGateOk
                        ? "bg-[#ECFDF5]/60 border-[#047857]/20"
                        : "bg-[#F8FAFC] border-[#E2E8F0]"
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold text-[#0F172A]">
                      S3 Code Gate
                    </span>
                    <span className="text-[11px] font-semibold text-[#475569]">
                      {provenanceGateOk ? "INR Pass" : "Vetoed"}
                    </span>
                  </div>
                  <div
                    className={`flex flex-col items-center gap-0.5 text-center p-2 rounded border ${
                      provenanceCrossOk
                        ? "bg-[#ECFDF5]/60 border-[#047857]/20"
                        : "bg-[#F8FAFC] border-[#E2E8F0]"
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold text-[#0F172A]">
                      S4 Cross-Lab
                    </span>
                    <span className="text-[11px] font-semibold text-[#475569]">
                      {provenanceCrossOk ? "Concordant" : "Skipped"}
                    </span>
                  </div>
                  <div
                    className={`flex flex-col items-center gap-0.5 text-center p-2 rounded text-white ${
                      result.verdict === "APPROVE"
                        ? "bg-[#047857]"
                        : result.verdict === "QUALIFY"
                        ? "bg-[#B45309]"
                        : result.verdict === "ESCALATE"
                        ? "bg-[#0369A1]"
                        : "bg-[#B91C1C]"
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold">S5 Decision</span>
                    <span className="text-[11px] font-semibold">{result.verdict}</span>
                  </div>
                </div>
              </div>

              {/* Extracted Claims & Evidence */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                  <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A] tabular-nums">
                    EXTRACTED CLAIMS &amp; EVIDENCE ({result.claim_audits.length})
                  </span>
                  <span className="font-mono text-[11px] text-[#64748B]">
                    Character-for-Character Verification
                  </span>
                </div>

                {result.claim_audits.length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {result.claim_audits.map((claim) => (
                      <ClaimCard key={claim.claim_id} item={claim} />
                    ))}
                  </div>
                ) : (
                  <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center font-mono text-xs text-[#64748B]">
                    Zero atomic claims extracted for this query. Deterministic veto triggered.
                  </div>
                )}
              </div>
            </div>
          </article>
        ) : (
          /* Standby Workstation Card */
          <article className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
            <header className="flex items-center justify-between px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#475569]" />
                <h2 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
                  FORENSIC AUDIT ENGINE &middot; STANDBY
                </h2>
              </div>
              <span
                role="status"
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#ECFDF5] text-[#065F46] border border-[#047857]/20 text-[11px] font-semibold uppercase"
              >
                <Check className="w-3 h-3" />
                <span>PIPELINE READY</span>
              </span>
            </header>

            <div className="p-6 flex flex-col gap-6">
              <p className="text-[14px] font-medium text-[#0F172A]">
                The MNB Veritas verification pipeline enforces non-negotiable compliance invariants prior to synthesis release:
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-white border border-[#E2E8F0] border-t-2 border-t-[#0F172A] rounded p-4 flex flex-col gap-1.5">
                  <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0F172A]">
                    01. NO PARAPHRASE PROOF
                  </h3>
                  <p className="text-[13px] text-[#475569]">
                    Exact continuous substring quote matching against verified regulatory gazettes.
                  </p>
                </div>

                <div className="bg-white border border-[#E2E8F0] border-t-2 border-t-[#0369A1] rounded p-4 flex flex-col gap-1.5">
                  <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0F172A]">
                    02. DETERMINISTIC CODE GATE
                  </h3>
                  <p className="text-[13px] text-[#475569]">
                    Pure Python Lakh vs Crore scale normalization and FY boundary reconciliation overriding LLM claims.
                  </p>
                </div>

                <div className="bg-white border border-[#E2E8F0] border-t-2 border-t-[#0369A1] rounded p-4 flex flex-col gap-1.5">
                  <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0F172A]">
                    03. CROSS-LAB INDEPENDENCE
                  </h3>
                  <p className="text-[13px] text-[#475569]">
                    A primary generator model is never permitted to audit its own output.
                  </p>
                </div>

                <div className="bg-white border border-[#E2E8F0] border-t-2 border-t-[#0F172A] rounded p-4 flex flex-col gap-1.5">
                  <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0F172A]">
                    04. TEMPORAL BOUNDARY AUDIT
                  </h3>
                  <p className="text-[13px] text-[#475569]">
                    Strict partitioning on <span className="font-mono text-xs text-[#0F172A]">valid_from</span> and{" "}
                    <span className="font-mono text-xs text-[#0F172A]">valid_until</span> prevents expired circular hallucination.
                  </p>
                </div>
              </div>

              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-[#475569]">
                  Select a quick prompt on the left or compose a regulatory claim to initiate verification.
                </span>
                <span className="font-mono text-xs text-[#64748B]">Shortcut: Ctrl+Enter</span>
              </div>
            </div>
          </article>
        )}
      </section>

      {showReceiptModal && result?.audit_id && (
        <ReceiptVerifier
          auditId={result.audit_id}
          initialAnswer={result.answer}
          onClose={() => setShowReceiptModal(false)}
        />
      )}
    </div>
  );
}
