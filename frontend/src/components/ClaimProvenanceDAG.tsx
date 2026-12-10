"use client";

import type { ClaimAuditItem, Verdict } from "@/types/veritas";

interface ClaimProvenanceDAGProps {
  claim: ClaimAuditItem;
  overallVerdict: Verdict;
  auditorModel?: string | null;
  policy?: string;
  sourceAuthorityTier?: string;
}

export function ClaimProvenanceDAG({
  claim,
  overallVerdict,
  auditorModel,
  policy = "strict",
  sourceAuthorityTier = "regulatory",
}: ClaimProvenanceDAGProps) {
  const codeGatePassed = claim.quote_verified && !claim.numeric_mismatch && !claim.fy_mismatch;
  const sourcePassed = !claim.source_expired && !!claim.matched_doc_id;
  const crossLabPassed = claim.cross_lab_supported;
  const isStrict = policy.toLowerCase() === "strict";

  return (
    <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2.5 font-sans">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#475569] pb-1.5 border-b border-[#E2E8F0]">
        <span className="flex items-center gap-1.5 font-semibold text-[#0F172A] tabular-nums">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#0369A1]" />
          CLAIM PROVENANCE PIPELINE · {claim.claim_id}
        </span>
        <span className="uppercase text-[10px] text-[#64748B]">
          S1 Source &rarr; S2 Claim &rarr; S3 Code Gate &rarr; S4 Cross-Lab &rarr; S5 Decision
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-5 gap-2 items-stretch text-xs font-mono">
        {/* Stage 1: Truth Source */}
        <div
          className={`rounded border p-2.5 flex flex-col justify-between ${
            sourcePassed
              ? "border-[#047857]/25 bg-[#ECFDF5]/60 text-[#0F172A]"
              : "border-[#B91C1C]/25 bg-[#FEF2F2]/60 text-[#0F172A]"
          }`}
        >
          <div>
            <div className="text-[10px] font-semibold tracking-wider uppercase text-[#475569] flex items-center justify-between gap-1">
              <span>S1 Source</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded-sm bg-white border border-[#E2E8F0] text-[#0F172A]">
                {sourceAuthorityTier.toUpperCase()}
              </span>
            </div>
            <p className="mt-1 font-semibold truncate text-[11px] text-[#0F172A] tabular-nums">
              {claim.matched_doc_id || "MISSING SOURCE"}
            </p>
          </div>
          <div className="mt-2 text-[10px] flex items-center gap-1 font-semibold">
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                sourcePassed ? "bg-[#047857]" : "bg-[#B91C1C]"
              }`}
            />
            <span className={sourcePassed ? "text-[#065F46]" : "text-[#991B1B]"}>
              {sourcePassed ? "Valid Window" : "Expired / Missing"}
            </span>
          </div>
        </div>

        {/* Stage 2: Atomic Claim */}
        <div className="rounded border border-[#E2E8F0] bg-white p-2.5 flex flex-col justify-between text-[#0F172A]">
          <div>
            <div className="text-[10px] font-semibold tracking-wider uppercase text-[#475569] flex items-center justify-between gap-1">
              <span>S2 Claim</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded-sm bg-[#E0F2FE] text-[#075985]">
                {claim.is_factual ? "FACTUAL" : "GENERAL"}
              </span>
            </div>
            <p className="mt-1 line-clamp-2 text-[11px] text-[#475569] font-sans">
              &ldquo;{claim.claim_text}&rdquo;
            </p>
          </div>
          <div className="mt-2 text-[10px] text-[#64748B] tabular-nums">
            ID: {claim.claim_id}
          </div>
        </div>

        {/* Stage 3: Deterministic Code Gate */}
        <div
          className={`rounded border p-2.5 flex flex-col justify-between ${
            codeGatePassed
              ? "border-[#047857]/25 bg-[#ECFDF5]/60 text-[#0F172A]"
              : "border-[#B91C1C]/25 bg-[#FEF2F2]/60 text-[#0F172A]"
          }`}
        >
          <div>
            <div className="text-[10px] font-semibold tracking-wider uppercase text-[#475569]">
              S3 Code Gate
            </div>
            <div className="mt-1 space-y-0.5 text-[10px]">
              <div className="flex justify-between">
                <span className="text-[#475569]">Quote:</span>
                <span className={claim.quote_verified ? "text-[#065F46] font-semibold" : "text-[#991B1B] font-semibold"}>
                  {claim.quote_verified ? "MATCH" : "VETO"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#475569]">Numbers:</span>
                <span className={!claim.numeric_mismatch ? "text-[#065F46] font-semibold" : "text-[#991B1B] font-semibold"}>
                  {!claim.numeric_mismatch ? "CONCORD" : "100x MISMATCH"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#475569]">FY Term:</span>
                <span className={!claim.fy_mismatch ? "text-[#065F46] font-semibold" : "text-[#991B1B] font-semibold"}>
                  {!claim.fy_mismatch ? "ALIGNED" : "MISMATCH"}
                </span>
              </div>
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-semibold flex items-center gap-1">
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                codeGatePassed ? "bg-[#047857]" : "bg-[#B91C1C]"
              }`}
            />
            <span className={codeGatePassed ? "text-[#065F46]" : "text-[#991B1B]"}>
              {codeGatePassed ? "Gate Cleared" : "Deterministic Veto"}
            </span>
          </div>
        </div>

        {/* Stage 4: Cross-Lab Auditor */}
        <div
          className={`rounded border p-2.5 flex flex-col justify-between ${
            crossLabPassed
              ? "border-[#047857]/25 bg-[#ECFDF5]/60 text-[#0F172A]"
              : isStrict
              ? "border-[#B91C1C]/25 bg-[#FEF2F2]/60 text-[#0F172A]"
              : "border-[#B45309]/25 bg-[#FFFBEB]/60 text-[#0F172A]"
          }`}
        >
          <div>
            <div className="text-[10px] font-semibold tracking-wider uppercase text-[#475569]">
              S4 Cross-Lab
            </div>
            <p className="mt-1 font-semibold truncate text-[11px] text-[#0F172A]">
              {auditorModel ? auditorModel.split(":")[0].toUpperCase() : "SINGLE LAB"}
            </p>
            <p className="text-[10px] text-[#64748B] truncate">{auditorModel || "No Auditor"}</p>
          </div>
          <div className="mt-2 text-[10px] flex items-center gap-1 font-semibold">
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                crossLabPassed
                  ? "bg-[#047857]"
                  : isStrict
                  ? "bg-[#B91C1C]"
                  : "bg-[#B45309]"
              }`}
            />
            <span
              className={
                crossLabPassed
                  ? "text-[#065F46]"
                  : isStrict
                  ? "text-[#991B1B]"
                  : "text-[#92400E]"
              }
            >
              {crossLabPassed ? "Concordant" : isStrict ? "Veto (Strict)" : "Single Lab"}
            </span>
          </div>
        </div>

        {/* Stage 5: Final Decision */}
        <div
          className={`rounded border p-2.5 flex flex-col justify-between ${
            overallVerdict === "APPROVE"
              ? "border-[#047857] bg-[#047857] text-white"
              : overallVerdict === "QUALIFY"
              ? "border-[#B45309] bg-[#B45309] text-white"
              : overallVerdict === "ESCALATE"
              ? "border-[#0369A1] bg-[#0369A1] text-white"
              : "border-[#B91C1C] bg-[#B91C1C] text-white"
          }`}
        >
          <div>
            <div className="text-[10px] font-semibold tracking-wider uppercase opacity-90">
              S5 Decision
            </div>
            <div className="mt-1 text-sm font-bold tracking-wide">{overallVerdict}</div>
          </div>
          <div className="mt-2 text-[10px] font-semibold opacity-95">
            {overallVerdict === "APPROVE" ? "SAFE TO PUBLISH" : "GATED OUTPUT"}
          </div>
        </div>
      </div>
    </div>
  );
}
