"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { ClaimAudit } from "@/types/veritas";
import { ClaimProvenanceDAG } from "./ClaimProvenanceDAG";

export function ClaimCard({
  item,
}: {
  item: ClaimAudit;
  sourceDocText?: string;
}) {
  const [showDAG, setShowDAG] = useState(false);
  const passed =
    item.is_factual &&
    item.quote_verified &&
    !item.numeric_mismatch &&
    !item.fy_mismatch &&
    item.cross_lab_supported;

  const cv = item.claim_verdict;
  const tag =
    cv === "not_applicable" || !item.is_factual
      ? "NOT APPLICABLE"
      : cv === "contradicted"
      ? "CONTRADICTED"
      : cv === "insufficient_evidence"
      ? "INSUFFICIENT EVIDENCE"
      : cv === "unverifiable"
      ? "UNVERIFIABLE"
      : cv === "supported" || item.included_in_answer || passed
      ? "SUPPORTED · EXACT QUOTE"
      : "VETOED CLAIM";

  const tagCls =
    cv === "not_applicable" || !item.is_factual
      ? "border-[#CBD5E1] bg-[#F1F5F9] text-[#475569]"
      : cv === "insufficient_evidence"
      ? "border-[#B45309]/25 bg-[#FFFBEB] text-[#92400E]"
      : cv === "supported" || item.included_in_answer || passed
      ? "border-[#047857]/20 bg-[#ECFDF5] text-[#065F46]"
      : "border-[#B91C1C]/20 bg-[#FEF2F2] text-[#991B1B]";

  const renderSourceQuoteHighlight = () => {
    if (!item.verbatim_quote) return null;

    return (
      <div className="space-y-1.5 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#475569]">
          <span className="flex items-center gap-1.5 font-semibold uppercase tracking-wider text-[#475569]">
            <FileText className="h-3.5 w-3.5 text-[#0369A1]" />
            Cited Verbatim Evidence Chunk
            {item.matched_doc_id ? ` [${item.matched_doc_id}]` : ""}
          </span>
          {item.quote_verified ? (
            <span className="inline-flex items-center gap-1 text-[#047857] font-semibold">
              <CheckCircle2 className="h-3.5 w-3.5" />
              100% Exact Substring Proof
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[#B91C1C] font-semibold">
              <XCircle className="h-3.5 w-3.5" />
              Paraphrase / Substring Missing
            </span>
          )}
        </div>

        <blockquote
          className={`rounded border-l-2 bg-[#F8FAFC] px-3 py-2.5 font-mono text-xs leading-relaxed ${
            item.quote_verified
              ? "border-[#047857] text-[#0F172A]"
              : "border-[#B91C1C] text-[#991B1B]"
          }`}
        >
          <span className="text-[#64748B] select-none mr-1">&ldquo;</span>
          <mark
            className={`rounded-sm px-1 py-0.5 font-semibold ${
              item.quote_verified
                ? "bg-[#ECFDF5] text-[#065F46]"
                : "bg-[#FEF2F2] text-[#991B1B]"
            }`}
          >
            {item.verbatim_quote}
          </mark>
          <span className="text-[#64748B] select-none ml-1">&rdquo;</span>
        </blockquote>
      </div>
    );
  };

  return (
    <div className="space-y-3 rounded-md border border-[#E2E8F0] bg-white p-4 text-xs font-sans transition-colors hover:border-[#CBD5E1]">
      {/* Claim Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] pb-2.5">
        <div className="space-y-1 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#475569] tabular-nums">
            <span className="font-semibold text-[#0F172A]">{item.claim_id}</span>
            {item.matched_doc_id && (
              <span>
                &middot;{" "}
                <span className="text-[#0F172A] font-semibold">{item.matched_doc_id}</span>
              </span>
            )}
            {item.page_number != null && (
              <span className="text-[#64748B]">&middot; Page {item.page_number}</span>
            )}
          </div>
          <p className="text-[13px] font-medium text-[#0F172A] leading-snug">
            {item.claim_text}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowDAG(!showDAG)}
            className="inline-flex items-center gap-1 rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#0369A1]" />
            <span>DAG</span>
            {showDAG ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          <span
            className={`rounded-sm border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${tagCls}`}
          >
            {tag}
          </span>
        </div>
      </div>

      {/* Deterministic Verification Check Chips */}
      {item.is_factual && (
        <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
          <span
            className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 ${
              item.quote_verified
                ? "border-[#047857]/20 bg-[#ECFDF5] text-[#065F46]"
                : "border-[#B91C1C]/20 bg-[#FEF2F2] text-[#991B1B]"
            }`}
          >
            {item.quote_verified ? (
              <CheckCircle2 className="h-3 w-3 text-[#047857]" />
            ) : (
              <XCircle className="h-3 w-3 text-[#B91C1C]" />
            )}
            <span>Quote: {item.quote_verified ? "Exact Substring" : "Missing / Paraphrase"}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 ${
              !item.numeric_mismatch
                ? "border-[#047857]/20 bg-[#ECFDF5] text-[#065F46]"
                : "border-[#B91C1C]/20 bg-[#FEF2F2] text-[#991B1B]"
            }`}
          >
            {!item.numeric_mismatch ? (
              <CheckCircle2 className="h-3 w-3 text-[#047857]" />
            ) : (
              <XCircle className="h-3 w-3 text-[#B91C1C]" />
            )}
            <span>Scale/Crore: {!item.numeric_mismatch ? "Reconciled" : "Scale Contradiction"}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 ${
              !item.fy_mismatch
                ? "border-[#047857]/20 bg-[#ECFDF5] text-[#065F46]"
                : "border-[#B91C1C]/20 bg-[#FEF2F2] text-[#991B1B]"
            }`}
          >
            {!item.fy_mismatch ? (
              <CheckCircle2 className="h-3 w-3 text-[#047857]" />
            ) : (
              <XCircle className="h-3 w-3 text-[#B91C1C]" />
            )}
            <span>FY Window: {!item.fy_mismatch ? "Matched" : "Boundary Mismatch"}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 ${
              item.cross_lab_supported
                ? "border-[#047857]/20 bg-[#ECFDF5] text-[#065F46]"
                : "border-[#B91C1C]/20 bg-[#FEF2F2] text-[#991B1B]"
            }`}
          >
            {item.cross_lab_supported ? (
              <CheckCircle2 className="h-3 w-3 text-[#047857]" />
            ) : (
              <XCircle className="h-3 w-3 text-[#B91C1C]" />
            )}
            <span>Cross-Lab: {item.cross_lab_supported ? "Concordant" : "Not Entailed"}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 ${
              !item.source_expired
                ? "border-[#047857]/20 bg-[#ECFDF5] text-[#065F46]"
                : "border-[#B91C1C]/20 bg-[#FEF2F2] text-[#991B1B]"
            }`}
          >
            {!item.source_expired ? (
              <CheckCircle2 className="h-3 w-3 text-[#047857]" />
            ) : (
              <AlertTriangle className="h-3 w-3 text-[#B91C1C]" />
            )}
            <span>Temporal: {!item.source_expired ? "In-Bound" : "Expired Gazette"}</span>
          </span>
        </div>
      )}

      {/* Collapsible Claim Provenance DAG */}
      {showDAG && (
        <div className="pt-1">
          <ClaimProvenanceDAG
            claim={item}
            overallVerdict={passed ? "APPROVE" : "ABSTAIN"}
            auditorModel={item.cross_lab_supported ? "Concordant" : null}
            sourceAuthorityTier="regulatory"
          />
        </div>
      )}

      {/* Verbatim Substring Highlight */}
      {renderSourceQuoteHighlight()}

      {/* Discrepancy Warnings */}
      {item.reasons.length > 0 && (
        <div className="rounded border border-[#B91C1C]/20 bg-[#FEF2F2] p-2.5 text-[#991B1B] font-mono text-xs space-y-1">
          <div className="font-semibold uppercase tracking-wider flex items-center gap-1.5 text-[11px]">
            <AlertTriangle className="h-3.5 w-3.5 text-[#B91C1C]" />
            Forensic Discrepancy Findings
          </div>
          <ul className="list-disc pl-4 space-y-0.5 font-sans text-[12px]">
            {item.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
