"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileCheck2,
  FileKey2,
  FileSearch,
  FileText,
  Link2,
  Lock,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import type { AuditChainStatus, AuditLogItem, LedgerSnapshot } from "@/types/veritas";
import ReceiptVerifier from "@/components/ReceiptVerifier";

interface AuditLogsViewProps {
  refreshKey?: number;
}

type VerdictFilter = "ALL" | "APPROVE" | "QUALIFY" | "ABSTAIN" | "ESCALATE";

export default function AuditLogsView({ refreshKey = 0 }: AuditLogsViewProps) {
  const [audits, setAudits] = useState<AuditLogItem[]>([]);
  const [filter, setFilter] = useState<VerdictFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [chainStatus, setChainStatus] = useState<AuditChainStatus | null>(null);
  const [chainLoading, setChainLoading] = useState<boolean>(false);
  const [ledgerSnapshot, setLedgerSnapshot] = useState<LedgerSnapshot | null>(null);
  const [receiptAuditTarget, setReceiptAuditTarget] = useState<{
    auditId: string;
    answer: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState<boolean>(false);
  const [clearingAll, setClearingAll] = useState<boolean>(false);

  const fetchAudits = useCallback(async () => {
    setLoading(true);
    try {
      const qs = filter !== "ALL" ? `?verdict=${filter}&limit=150` : "?limit=150";
      const res = await fetch(`/api/audits${qs}`, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`Failed to load audits (HTTP ${res.status})`);
      }
      const data: AuditLogItem[] = await res.json();
      setAudits(Array.isArray(data) ? data : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load audit records");
      setAudits([]);
    } finally {
      setLoading(false);
    }
  }, [filter]);

  const verifyChain = useCallback(async () => {
    setChainLoading(true);
    try {
      const [res, snapRes] = await Promise.all([
        fetch("/api/audits/verify-chain", { cache: "no-store" }),
        fetch("/api/veritas/v1/ledger/snapshot/latest", { cache: "no-store" }),
      ]);
      if (res.ok) {
        const data: AuditChainStatus = await res.json();
        setChainStatus(data);
      }
      if (snapRes.ok) {
        const snap: LedgerSnapshot = await snapRes.json();
        setLedgerSnapshot(snap);
      }
    } catch {
      // Non-fatal
    } finally {
      setChainLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAudits();
    void verifyChain();
  }, [fetchAudits, verifyChain, refreshKey]);

  const copyToClipboard = (text: string, id: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDeleteAudit = async (auditId: string) => {
    setDeletingId(auditId);
    setError(null);
    try {
      const res = await fetch(`/api/audits/${encodeURIComponent(auditId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Failed to delete audit ${auditId}`);
      }
      setConfirmDeleteId(null);
      if (expandedId === auditId) setExpandedId(null);
      await fetchAudits();
      await verifyChain();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete audit log");
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearAllAudits = async () => {
    setClearingAll(true);
    setError(null);
    try {
      const res = await fetch("/api/audits", { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to clear audit logs");
      }
      setConfirmClearAll(false);
      setExpandedId(null);
      await fetchAudits();
      await verifyChain();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear audit logs");
    } finally {
      setClearingAll(false);
    }
  };

  const formatDate = (iso: string) => {
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toISOString().replace("T", " ").slice(0, 19);
    } catch {
      return iso;
    }
  };

  const filteredAudits = useMemo(() => {
    if (!searchQuery.trim()) return audits;
    const q = searchQuery.toLowerCase().trim();
    return audits.filter(
      (a) =>
        a.audit_id.toLowerCase().includes(q) ||
        a.query_text?.toLowerCase().includes(q) ||
        a.primary_model?.toLowerCase().includes(q) ||
        (a.auditor_model && a.auditor_model.toLowerCase().includes(q)) ||
        (a.record_hash && a.record_hash.toLowerCase().includes(q))
    );
  }, [audits, searchQuery]);

  const exportToJson = () => {
    if (!filteredAudits.length) return;
    const blob = new Blob([JSON.stringify(filteredAudits, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mnb_veritas_audit_trail_${filter.toLowerCase()}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportToCsv = () => {
    if (!filteredAudits.length) return;
    const headers = [
      "audit_id",
      "verdict",
      "policy_applied",
      "primary_model",
      "auditor_model",
      "latency_ms",
      "estimated_cost_usd",
      "claims_count",
      "prev_hash",
      "record_hash",
      "created_at",
      "query_text",
      "answer",
    ];
    const rows = filteredAudits.map((a) => [
      `"${a.audit_id}"`,
      `"${a.verdict}"`,
      `"${a.policy_applied}"`,
      `"${a.primary_model ?? ""}"`,
      `"${a.auditor_model ?? ""}"`,
      a.latency_ms ?? 0,
      Number(a.estimated_cost_usd ?? 0).toFixed(4),
      a.claim_audits?.length ?? 0,
      `"${a.prev_hash ?? ""}"`,
      `"${a.record_hash ?? ""}"`,
      `"${a.created_at}"`,
      `"${(a.query_text || "").replace(/"/g, '""')}"`,
      `"${(a.answer || "").replace(/"/g, '""')}"`,
    ]);
    const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mnb_veritas_audit_trail_${filter.toLowerCase()}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const getVerdictBadge = (verdict: string) => {
    switch (verdict) {
      case "APPROVE":
        return "bg-[#ECFDF5] text-[#065F46]";
      case "QUALIFY":
        return "bg-[#FFFBEB] text-[#92400E]";
      case "ABSTAIN":
        return "bg-[#FEF2F2] text-[#991B1B]";
      case "ESCALATE":
        return "bg-[#F0F9FF] text-[#075985]";
      default:
        return "bg-[#F1F5F9] text-[#475569]";
    }
  };

  return (
    <div className="flex flex-col gap-6 font-sans text-[#0F172A]">
      {/* SHA-256 AUDIT CHAIN BANNER */}
      {chainStatus && (
        <section
          className={`rounded-md border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
            chainStatus.checked_count === 0
              ? "bg-[#F8FAFC] border-[#E2E8F0] text-[#475569]"
              : chainStatus.valid
              ? "bg-[#ECFDF5] border-[#047857]/20 text-[#065F46]"
              : "bg-[#FEF2F2] border-[#B91C1C]/20 text-[#991B1B]"
          }`}
        >
          <div className="flex items-center gap-3">
            {chainStatus.checked_count === 0 ? (
              <ShieldCheck className="w-5 h-5 text-[#64748B] shrink-0" />
            ) : chainStatus.valid ? (
              <ShieldCheck className="w-5 h-5 text-[#047857] shrink-0" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-[#B91C1C] shrink-0" />
            )}
            <div className="flex flex-col">
              <span className="font-display text-[13px] font-bold uppercase tracking-wider">
                {chainStatus.checked_count === 0
                  ? "SHA-256 AUDIT CHAIN · GENESIS EMPTY (0 SEALED LOGS)"
                  : chainStatus.valid
                  ? "SHA-256 AUDIT CHAIN VERIFIED · MERKLE ROOT SEALED"
                  : "CHAIN TAMPER DETECTED"}
              </span>
              {chainStatus.checked_count > 0 && (
                <span className="font-mono text-xs opacity-90">
                  Head Hash:{" "}
                  {chainStatus.latest_record_hash
                    ? `sha256:${chainStatus.latest_record_hash.slice(0, 14)}...`
                    : "GENESIS"}{" "}
                  &middot; Tamper-Evident Append Ledger
                </span>
              )}
              {ledgerSnapshot && (
                <span className="font-mono text-[11px] opacity-85">
                  RFC 9162 Snapshot {ledgerSnapshot.snapshot_id} &middot; Tree Size {ledgerSnapshot.tree_size} &middot; Key{" "}
                  {ledgerSnapshot.key_id}
                </span>
              )}
              {!chainStatus.valid && chainStatus.first_broken_audit_id && (
                <span className="font-mono text-xs font-semibold">
                  Broken linkage at: {chainStatus.first_broken_audit_id}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="px-2.5 py-1 rounded bg-white border border-current/20 font-mono text-xs tabular-nums">
              {chainStatus.checked_count} Cryptographic Records
            </span>
            {ledgerSnapshot?.immutable_mode && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-[#CBD5E1] font-mono text-xs text-[#334155]"
                title="LEDGER_IMMUTABLE_MODE=true: Ledgered audit records are strictly append-only"
              >
                <Lock className="w-3 h-3 text-[#475569]" />
                <span>Append-Only Locked</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => void verifyChain()}
              disabled={chainLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-[#475569] ${chainLoading ? "animate-spin" : ""}`}
              />
              <span>{chainLoading ? "Re-verifying..." : "Re-verify Linkage"}</span>
            </button>
          </div>
        </section>
      )}

      {/* FILTER & EXPORT TOOLBAR */}
      <section className="bg-white border border-[#E2E8F0] rounded-md p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(["ALL", "APPROVE", "QUALIFY", "ABSTAIN", "ESCALATE"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-sm text-xs font-semibold uppercase tracking-wider transition-colors ${
                filter === tab
                  ? "bg-[#0F172A] text-white"
                  : "bg-[#F1F5F9] text-[#475569] hover:text-[#0F172A]"
              }`}
            >
              {tab}
            </button>
          ))}
          <span className="ml-1.5 px-2.5 py-1 rounded-sm bg-[#F1F5F9] border border-[#E2E8F0] font-mono text-xs tabular-nums text-[#475569]">
            {filteredAudits.length} Records
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 pointer-events-none" />
            <input
              type="search"
              placeholder="Search audit ID, prompt, model..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-60 sm:w-64 rounded bg-white border border-[#CBD5E1] pl-9 pr-3 py-1.5 text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={exportToJson}
            disabled={!filteredAudits.length}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-[#475569]" />
            <span>Export JSON</span>
          </button>

          <button
            type="button"
            onClick={exportToCsv}
            disabled={!filteredAudits.length}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-40"
          >
            <FileText className="w-3.5 h-3.5 text-[#475569]" />
            <span>Export CSV</span>
          </button>

          {audits.length > 0 &&
            !ledgerSnapshot?.immutable_mode &&
            (confirmClearAll ? (
              <div className="inline-flex items-center gap-1.5 rounded border border-[#B91C1C]/30 bg-[#FEF2F2] px-2 py-1">
                <span className="text-[11px] font-semibold text-[#991B1B]">
                  Delete all?
                </span>
                <button
                  type="button"
                  onClick={() => void handleClearAllAudits()}
                  disabled={clearingAll}
                  className="px-2 py-0.5 rounded bg-[#B91C1C] text-white text-[11px] font-semibold hover:bg-[#991B1B] transition-colors disabled:opacity-50"
                >
                  {clearingAll ? "Clearing..." : "Confirm"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  disabled={clearingAll}
                  className="px-1.5 py-0.5 rounded bg-white border border-[#CBD5E1] text-[11px] font-semibold text-[#475569] hover:text-[#0F172A]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] hover:border-[#B91C1C]/30 transition-colors"
                title="Delete all audit records and reset SHA-256 ledger"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Logs</span>
              </button>
            ))}

          <button
            type="button"
            onClick={() => {
              void fetchAudits();
              void verifyChain();
            }}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0F172A] text-white text-xs font-semibold hover:bg-[#1E293B] transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded border border-[#B91C1C]/30 bg-[#FEF2F2] p-3 font-mono text-xs text-[#991B1B] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#B91C1C] shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* LEDGER TABLE */}
      <section className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
        {loading ? (
          <div className="py-12 text-center font-mono text-xs text-[#64748B] space-y-2">
            <RefreshCw className="w-5 h-5 animate-spin mx-auto text-[#0369A1]" />
            <div>Loading authentic forensic audit trail from database...</div>
          </div>
        ) : filteredAudits.length === 0 ? (
          <div className="py-12 px-6 text-center space-y-2">
            <FileSearch className="w-7 h-7 mx-auto text-[#64748B]" />
            <div className="text-[13px] font-semibold text-[#0F172A]">
              No audit records found matching &ldquo;{filter}&rdquo;
              {searchQuery ? ` with search term "${searchQuery}"` : ""}.
            </div>
            <p className="text-xs text-[#64748B] max-w-md mx-auto">
              All records rendered in this ledger are cryptographically bound to real pipeline executions.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F1F5F9] border-b border-[#E2E8F0]">
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Audit ID
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Timestamp (UTC)
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Claim / Query &amp; Models
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Policy
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Verdict
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] text-right">
                    Latency
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] text-right">
                    Certificates &amp; Trail
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filteredAudits.map((item) => {
                  const isExpanded = expandedId === item.audit_id;
                  return (
                    <React.Fragment key={item.audit_id}>
                      <tr className="hover:bg-[#F8FAFC] transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap align-top">
                          <button
                            type="button"
                            onClick={() => copyToClipboard(item.audit_id, item.audit_id)}
                            title="Copy Audit ID"
                            className="inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums text-[#0F172A] hover:text-[#0369A1]"
                          >
                            <span>{item.audit_id}</span>
                            {copiedId === item.audit_id ? (
                              <Check className="w-3 h-3 text-[#047857]" />
                            ) : (
                              <Copy className="w-3 h-3 text-[#64748B]" />
                            )}
                          </button>
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap font-mono text-xs tabular-nums text-[#475569] align-top">
                          {formatDate(item.created_at)}
                        </td>

                        <td className="px-4 py-3 align-top max-w-md">
                          <div className="text-[13px] font-medium text-[#0F172A] line-clamp-2">
                            {item.query_text ?? "[REDACTED · NO-CONTENT DIGEST PRESERVED]"}
                          </div>
                          <div className="font-mono text-[11px] text-[#64748B] mt-1 flex flex-wrap items-center gap-1.5">
                            <span
                              className={
                                item.primary_model === "provider_exhausted"
                                  ? "text-[#B91C1C] font-semibold"
                                  : ""
                              }
                            >
                              {item.primary_model}
                            </span>
                            <span>&rarr;</span>
                            <span>{item.auditor_model || "None (Skipped)"}</span>
                            {item.failover_triggered && (
                              <span className="px-1.5 py-0.5 rounded-sm bg-[#FFFBEB] text-[#92400E] text-[10px] font-semibold uppercase">
                                FAILOVER
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap font-mono text-xs text-[#475569] uppercase align-top">
                          {item.policy_applied || "STRICT"}
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap align-top">
                          <span
                            className={`px-2 py-0.5 rounded-sm text-[11px] font-semibold uppercase ${getVerdictBadge(
                              item.verdict
                            )}`}
                          >
                            {item.verdict}
                          </span>
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap text-right font-mono text-xs tabular-nums text-[#475569] align-top">
                          <div>{item.latency_ms ?? 0} ms</div>
                          <div className="text-[11px] text-[#64748B]">
                            ${Number(item.estimated_cost_usd ?? 0).toFixed(4)}
                          </div>
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap text-right align-top">
                          <div className="inline-flex items-center gap-1.5">
                            <a
                              href={`/api/audits/${item.audit_id}/certificate?format=pdf`}
                              download={`veritas-certificate-${item.audit_id}.pdf`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-[#CBD5E1] text-[11px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
                            >
                              <Download className="w-3 h-3 text-[#047857]" />
                              <span>PDF</span>
                            </a>
                            <a
                              href={`/api/audits/${item.audit_id}/certificate?format=json`}
                              download={`veritas-seal-${item.audit_id}.json`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-[#CBD5E1] text-[11px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
                            >
                              <Shield className="w-3 h-3 text-[#0369A1]" />
                              <span>JSON</span>
                            </a>
                            <button
                              type="button"
                              onClick={() =>
                                setReceiptAuditTarget({
                                  auditId: item.audit_id,
                                  answer: item.answer ?? "",
                                })
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#F0F9FF] border border-[#BAE6FD] text-[11px] font-semibold text-[#0369A1] hover:bg-[#E0F2FE]"
                              title="Verify Ed25519 Proof Receipt & RFC 9162 Merkle Inclusion Proof in Browser"
                            >
                              <FileKey2 className="w-3 h-3" />
                              <span>Receipt</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedId(isExpanded ? null : item.audit_id)
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#F1F5F9] border border-[#E2E8F0] text-[11px] font-semibold text-[#0F172A] hover:bg-[#E2E8F0]"
                            >
                              <span>{isExpanded ? "Hide" : "Details"}</span>
                              {isExpanded ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>
                            {ledgerSnapshot?.immutable_mode ? (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#F8FAFC] border border-[#E2E8F0] text-[11px] font-mono text-[#64748B]"
                                title="Immutable append-only mode active (LEDGER_IMMUTABLE_MODE=true)"
                              >
                                <Lock className="w-3 h-3" />
                                <span>Sealed</span>
                              </span>
                            ) : confirmDeleteId === item.audit_id ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteAudit(item.audit_id)}
                                  disabled={deletingId === item.audit_id}
                                  className="px-2 py-1 rounded bg-[#B91C1C] text-white text-[11px] font-semibold hover:bg-[#991B1B] transition-colors disabled:opacity-50"
                                >
                                  {deletingId === item.audit_id ? "Deleting..." : "Confirm Delete"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  disabled={deletingId === item.audit_id}
                                  className="px-2 py-1 rounded bg-white border border-[#CBD5E1] text-[11px] font-semibold text-[#475569] hover:text-[#0F172A]"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(item.audit_id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-[#CBD5E1] text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] hover:border-[#B91C1C]/30 transition-colors"
                                title="Delete audit record and re-seal SHA-256 chain"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Delete</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-[#F8FAFC]">
                          <td colSpan={7} className="p-4 border-t border-[#E2E8F0] space-y-3">
                            <div className="space-y-1">
                              <span className="font-mono text-[11px] uppercase tracking-wider text-[#64748B] font-semibold block">
                                VERIFIED SYNTHESIS ANSWER
                              </span>
                              <div className="rounded border border-[#E2E8F0] bg-white p-3 text-[13px] text-[#0F172A] leading-relaxed whitespace-pre-wrap">
                                {item.answer ?? "[REDACTED · VERIFIED ANSWER SHA-256 PRESERVED]"}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-xs">
                              <div className="rounded border border-[#E2E8F0] bg-white p-2.5 space-y-1">
                                <span className="text-[11px] uppercase text-[#64748B] font-semibold block">
                                  PRIOR RECORD HASH (PREV_HASH)
                                </span>
                                <div className="flex items-center justify-between text-[#475569] break-all">
                                  <span className="inline-flex items-center gap-1">
                                    <Link2 className="w-3 h-3 text-[#64748B] shrink-0" />
                                    {item.prev_hash || "GENESIS"}
                                  </span>
                                  {item.prev_hash && item.prev_hash !== "GENESIS" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        copyToClipboard(item.prev_hash!, `prev_${item.audit_id}`)
                                      }
                                      className="ml-2 text-[#64748B] hover:text-[#0F172A] shrink-0"
                                    >
                                      {copiedId === `prev_${item.audit_id}` ? (
                                        <Check className="w-3.5 h-3.5 text-[#047857]" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="rounded border border-[#047857]/25 bg-white p-2.5 space-y-1">
                                <span className="text-[11px] uppercase text-[#047857] font-semibold block">
                                  CURRENT RECORD HASH (SHA-256 SEAL)
                                </span>
                                <div className="flex items-center justify-between text-[#065F46] break-all">
                                  <span>{item.record_hash || "PENDING"}</span>
                                  {item.record_hash && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        copyToClipboard(item.record_hash!, `rec_${item.audit_id}`)
                                      }
                                      className="ml-2 text-[#64748B] hover:text-[#0F172A] shrink-0"
                                    >
                                      {copiedId === `rec_${item.audit_id}` ? (
                                        <Check className="w-3.5 h-3.5 text-[#047857]" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <span className="font-mono text-[11px] uppercase tracking-wider text-[#64748B] font-semibold flex items-center gap-1.5">
                                <FileCheck2 className="w-3.5 h-3.5 text-[#047857]" />
                                CLAIM PROVENANCE &amp; VERBATIM QUOTES ({item.claim_audits?.length ?? 0})
                              </span>

                              {item.claim_audits && item.claim_audits.length > 0 ? (
                                <div className="space-y-2">
                                  {item.claim_audits.map((claim, idx) => (
                                    <div
                                      key={claim.claim_id || idx}
                                      className="rounded border border-[#E2E8F0] bg-white p-3 space-y-1.5 text-xs"
                                    >
                                      <div className="flex items-center justify-between font-mono text-[11px] border-b border-[#E2E8F0] pb-1">
                                        <span className="font-semibold text-[#0F172A]">
                                          {claim.claim_id || `CLAIM-${idx + 1}`}
                                        </span>
                                        <div className="flex items-center gap-2">
                                          {claim.quote_verified ? (
                                            <span className="inline-flex items-center gap-1 text-[#047857] font-semibold">
                                              <CheckCircle2 className="w-3 h-3" />
                                              Quote Verified
                                            </span>
                                          ) : (
                                            <span className="inline-flex items-center gap-1 text-[#B91C1C] font-semibold">
                                              <XCircle className="w-3 h-3" />
                                              Quote Unverified
                                            </span>
                                          )}
                                        </div>
                                      </div>

                                      <div className="text-[13px] text-[#0F172A]">
                                        {claim.claim_text}
                                      </div>

                                      {claim.verbatim_quote && (
                                        <div className="rounded border-l-2 border-[#047857] bg-[#ECFDF5]/60 p-2 font-mono text-xs text-[#065F46]">
                                          &ldquo;{claim.verbatim_quote}&rdquo;
                                          {claim.matched_doc_id && (
                                            <span className="block text-[11px] text-[#475569] mt-1">
                                              Source: {claim.matched_doc_id}
                                              {claim.page_number ? ` · Page ${claim.page_number}` : ""}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <div className="rounded border border-[#E2E8F0] bg-white p-3 text-center font-mono text-xs text-[#64748B]">
                                  Zero atomic claims extracted for this query. Deterministic veto triggered.
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {receiptAuditTarget && (
        <ReceiptVerifier
          auditId={receiptAuditTarget.auditId}
          initialAnswer={receiptAuditTarget.answer}
          onClose={() => setReceiptAuditTarget(null)}
        />
      )}
    </div>
  );
}
