"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Database,
  FileText,
  RefreshCw,
  UploadCloud,
} from "lucide-react";
import type { AuthorityTier, ManagedSource } from "@/types/veritas";

interface SourceManagerProps {
  onSourcesChanged?: (sources: ManagedSource[]) => void;
  refreshKey?: number;
}

export default function SourceManager({
  onSourcesChanged,
  refreshKey = 0,
}: SourceManagerProps) {
  const [sources, setSources] = useState<ManagedSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [seedingBaseline, setSeedingBaseline] = useState(false);

  const getTodayDate = () => new Date().toISOString().slice(0, 10);

  // PDF Ingestion Form State — strictly empty initial inputs
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [baseDocId, setBaseDocId] = useState("");
  const [docTitle, setDocTitle] = useState("");
  const [validFrom, setValidFrom] = useState(getTodayDate);
  const [validUntil, setValidUntil] = useState("");
  const [isPrimary, setIsPrimary] = useState(true);
  const [authorityTier, setAuthorityTier] = useState<AuthorityTier>("regulatory");
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  // Direct Text Corpus Upsert Form State — complete parity with PDF form, strictly empty text inputs
  const [textDocId, setTextDocId] = useState("");
  const [textDocTitle, setTextDocTitle] = useState("");
  const [textSnippet, setTextSnippet] = useState("");
  const [textAuthorityTier, setTextAuthorityTier] = useState<AuthorityTier>("regulatory");
  const [textValidFrom, setTextValidFrom] = useState(getTodayDate);
  const [textValidUntil, setTextValidUntil] = useState("");
  const [textIsPrimary, setTextIsPrimary] = useState(false);
  const [savingText, setSavingText] = useState(false);
  const [textSuccess, setTextSuccess] = useState<string | null>(null);

  // Action feedback & row state
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedDocId, setExpandedDocId] = useState<string | null>(null);
  const [extendingDocId, setExtendingDocId] = useState<string | null>(null);
  const [archivingDocId, setArchivingDocId] = useState<string | null>(null);

  const fetchSources = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sources", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : [];
        setSources(list);
        onSourcesChanged?.(list);
      }
    } catch {
      // Non-fatal network warning
    } finally {
      setLoading(false);
    }
  }, [onSourcesChanged]);

  useEffect(() => {
    void fetchSources();
  }, [fetchSources, refreshKey]);

  const handleSeedBenchmarkBaseline = async () => {
    setErrorMsg(null);
    try {
      setSeedingBaseline(true);
      const res = await fetch("/api/benchmark/seed-corpus", { method: "POST" });
      if (res.ok) {
        await fetchSources();
      } else {
        const err = await res.json().catch(() => ({}));
        setErrorMsg(err.detail ?? "Failed to seed benchmark baseline corpus");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to seed baseline");
    } finally {
      setSeedingBaseline(false);
    }
  };

  const handleFileSelect = (file: File | undefined | null) => {
    if (!file) return;
    setErrorMsg(null);
    setUploadSuccess(null);
    if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
      setErrorMsg("Please choose a valid .pdf file.");
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setUploadSuccess(null);

    if (!selectedFile) {
      setErrorMsg("Please select or drop a PDF file first.");
      return;
    }

    const effectiveDocId =
      baseDocId.trim() ||
      selectedFile.name
        .replace(/\.pdf$/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .slice(0, 32) ||
      "pdf_doc";
    const effectiveTitle = docTitle.trim() || selectedFile.name.replace(/\.pdf$/i, "");

    setUploadingPdf(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("base_doc_id", effectiveDocId);
      formData.append("title", effectiveTitle);
      formData.append("valid_from", validFrom);
      if (validUntil.trim()) formData.append("valid_until", validUntil.trim());
      formData.append("is_primary", String(isPrimary));
      formData.append("authority_tier", authorityTier);

      const res = await fetch("/api/sources/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail ?? "PDF parsing failed");
      } else {
        setUploadSuccess(
          `Ingested ${data.filename} (${data.total_pages} pages, ${data.chunks_created} indexed chunks)`
        );
        setSelectedFile(null);
        setBaseDocId("");
        setDocTitle("");
        setValidUntil("");
        if (fileInputRef.current) fileInputRef.current.value = "";
        await fetchSources();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error uploading PDF");
    } finally {
      setUploadingPdf(false);
    }
  };

  const handleSaveTextSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!textDocId.trim() || !textSnippet.trim() || !textValidFrom) return;

    setSavingText(true);
    setErrorMsg(null);
    setTextSuccess(null);
    try {
      const res = await fetch("/api/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          doc_id: textDocId.trim(),
          title: textDocTitle.trim() || textDocId.trim(),
          text: textSnippet.trim(),
          valid_from: textValidFrom,
          valid_until: textValidUntil.trim() ? textValidUntil.trim() : null,
          is_primary: textIsPrimary,
          authority_tier: textAuthorityTier,
        }),
      });
      if (res.ok) {
        const saved = await res.json().catch(() => null);
        setTextSuccess(
          `Upserted ${saved?.doc_id || textDocId.trim()} (${textSnippet.trim().length} chars)`
        );
        setTextDocId("");
        setTextDocTitle("");
        setTextSnippet("");
        setTextValidUntil("");
        setTextIsPrimary(false);
        await fetchSources();
      } else {
        const d = await res.json().catch(() => ({}));
        setErrorMsg(d.detail ?? "Failed to save direct text corpus");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error saving text source");
    } finally {
      setSavingText(false);
    }
  };

  const handleExtendValidity = async (docId: string, currentUntil: string | null) => {
    setExtendingDocId(docId);
    setErrorMsg(null);
    try {
      const baseDate = currentUntil ? new Date(`${currentUntil}T00:00:00Z`) : new Date();
      baseDate.setUTCFullYear(baseDate.getUTCFullYear() + 1);
      const newUntilStr = baseDate.toISOString().slice(0, 10);

      const res = await fetch(`/api/sources/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ valid_until: newUntilStr }),
      });
      if (res.ok) {
        await fetchSources();
      } else {
        const err = await res.json().catch(() => ({}));
        setErrorMsg(err.detail ?? "Failed to extend source expiry");
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Error extending expiry");
    } finally {
      setExtendingDocId(null);
    }
  };

  const handleArchive = async (docId: string) => {
    setArchivingDocId(docId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/sources/${encodeURIComponent(docId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        if (expandedDocId === docId) setExpandedDocId(null);
        await fetchSources();
      } else {
        const err = await res.json().catch(() => ({}));
        setErrorMsg(err.detail ?? "Failed to archive source");
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Error archiving source");
    } finally {
      setArchivingDocId(null);
    }
  };

  const getAuthorityBadge = (tier: string | undefined) => {
    const t = (tier || "regulatory").toLowerCase();
    switch (t) {
      case "statutory":
        return {
          label: "STATUTORY",
          cls: "bg-[#F1F5F9] text-[#0F172A] border border-[#E2E8F0]",
        };
      case "regulatory":
        return {
          label: "REGULATORY",
          cls: "bg-[#E0F2FE] text-[#075985] border border-[#0369A1]/20",
        };
      case "advisory":
        return {
          label: "ADVISORY",
          cls: "bg-[#FFFBEB] text-[#92400E] border border-[#B45309]/20",
        };
      case "draft":
      default:
        return {
          label: "DRAFT",
          cls: "bg-[#F8FAFC] text-[#475569] border border-[#CBD5E1]",
        };
    }
  };

  const getTemporalStatus = (validUntil: string | null) => {
    if (!validUntil) {
      return {
        label: "PERPETUAL",
        cls: "bg-[#F0F9FF] text-[#075985] border border-[#0369A1]/20",
        dotCls: "bg-[#0369A1]",
      };
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const until = new Date(`${validUntil}T00:00:00`);
    until.setHours(0, 0, 0, 0);
    const diffDays = Math.ceil((until.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      return {
        label: `EXPIRED (${Math.abs(diffDays)}d ago)`,
        cls: "bg-[#FEF2F2] text-[#991B1B] border border-[#B91C1C]/20",
        dotCls: "bg-[#B91C1C]",
      };
    }
    if (diffDays <= 30) {
      return {
        label: `EXPIRING (${diffDays}d left)`,
        cls: "bg-[#FFFBEB] text-[#92400E] border border-[#B45309]/20",
        dotCls: "bg-[#B45309]",
      };
    }
    return {
      label: "ACTIVE",
      cls: "bg-[#ECFDF5] text-[#065F46] border border-[#047857]/20",
      dotCls: "bg-[#047857]",
    };
  };

  return (
    <div className="flex flex-col gap-6 font-sans text-[#0F172A]">
      {/* CARD 1: CORPUS INGESTION // PDF PARSER */}
      <form
        onSubmit={handleUploadPdf}
        className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden"
      >
        <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
          <div className="flex items-center gap-3">
            <h1 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
              CORPUS INGESTION // PDF PARSER
            </h1>
            <span className="px-2 py-0.5 rounded bg-[#E0F2FE] text-[#075985] font-mono text-xs font-medium">
              /v1/sources/upload
            </span>
          </div>
          <span className="font-mono text-xs text-[#475569]">
            Tabular Markdown + Prose Parser
          </span>
        </header>

        <div className="p-6 flex flex-col gap-4">
          {/* Dashed PDF Dropzone */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              handleFileSelect(e.dataTransfer.files?.[0]);
            }}
            className={`border-2 border-dashed rounded-md p-6 text-center flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors ${
              isDragging
                ? "border-[#0369A1] bg-[#E0F2FE]/40"
                : selectedFile
                ? "border-[#047857]/50 bg-[#ECFDF5]/40"
                : "border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#0369A1]"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => handleFileSelect(e.target.files?.[0])}
              className="hidden"
            />
            <UploadCloud
              className={`w-7 h-7 ${
                selectedFile ? "text-[#047857]" : "text-[#0369A1]"
              }`}
            />
            {selectedFile ? (
              <div className="flex flex-col items-center gap-0.5">
                <span className="font-mono text-xs font-semibold text-[#065F46] tabular-nums">
                  {selectedFile.name} ({(selectedFile.size / 1024 / 1024).toFixed(2)} MB)
                </span>
                <span className="font-mono text-[11px] text-[#475569]">
                  Click to change selected PDF document
                </span>
              </div>
            ) : (
              <>
                <span className="text-[13px] font-semibold text-[#0F172A]">
                  Tap or drop official .PDF
                </span>
                <span className="font-mono text-xs text-[#475569]">
                  PDF documents undergo strict extraction &amp; sentence indexing
                </span>
              </>
            )}
          </div>

          {/* Row 1: Base Doc ID & Title */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                BASE DOC ID
              </span>
              <input
                type="text"
                required
                value={baseDocId}
                onChange={(e) => setBaseDocId(e.target.value)}
                placeholder="e.g. budget_annexure_2025"
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs tabular-nums text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                DOC TITLE
              </span>
              <input
                type="text"
                required
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                placeholder="e.g. FY 2025-26 Expenditure Profile Part II"
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>
          </div>

          {/* Row 2: Temporal Bounds & Authority Tier */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                VALID FROM
              </span>
              <input
                type="date"
                required
                value={validFrom}
                onChange={(e) => setValidFrom(e.target.value)}
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs tabular-nums text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                VALID UNTIL (OPTIONAL)
              </span>
              <input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs tabular-nums text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                AUTHORITY TIER
              </span>
              <select
                value={authorityTier}
                onChange={(e) => setAuthorityTier(e.target.value as AuthorityTier)}
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              >
                <option value="statutory">Statutory (Gazette / Act / Cabinet)</option>
                <option value="regulatory">Regulatory (RBI / SEBI Direction)</option>
                <option value="advisory">Advisory (Guidance Note)</option>
                <option value="draft">Draft (Discussion Paper)</option>
              </select>
            </label>
          </div>

          {/* Primary Checkbox + Primary Action */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={isPrimary}
                onChange={(e) => setIsPrimary(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] accent-[#0F172A] focus:ring-[#0369A1]"
              />
              <span className="text-[13px] text-[#0F172A]">
                Set as Primary Source (Precedence)
              </span>
            </label>

            <button
              type="submit"
              disabled={uploadingPdf || !selectedFile}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-[#0F172A] text-white text-[13px] font-semibold hover:bg-[#1E293B] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {uploadingPdf ? "Parsing & Chunking..." : "Upload & Chunk PDF"}
            </button>
          </div>

          {uploadSuccess && (
            <div className="rounded border border-[#047857]/30 bg-[#ECFDF5] px-3 py-2 font-mono text-xs text-[#065F46] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#047857]" />
              <span>{uploadSuccess}</span>
            </div>
          )}
        </div>
      </form>

      {/* CARD 2: DIRECT TEXT CORPUS UPSERT */}
      <form
        onSubmit={handleSaveTextSource}
        className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden"
      >
        <header className="flex items-center justify-between px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
          <h2 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
            DIRECT TEXT CORPUS UPSERT
          </h2>
          <span className="font-mono text-xs text-[#475569]">POST /v1/sources</span>
        </header>

        <div className="p-6 flex flex-col gap-4">
          {/* Row 1: Doc ID, Title, Authority Tier */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                DOC ID
              </span>
              <input
                type="text"
                required
                value={textDocId}
                onChange={(e) => setTextDocId(e.target.value)}
                placeholder="e.g. gazette_notif_49"
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs tabular-nums text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                DOCUMENT TITLE
              </span>
              <input
                type="text"
                required
                value={textDocTitle}
                onChange={(e) => setTextDocTitle(e.target.value)}
                placeholder="e.g. RBI Master Direction Notification"
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                AUTHORITY TIER
              </span>
              <select
                value={textAuthorityTier}
                onChange={(e) => setTextAuthorityTier(e.target.value as AuthorityTier)}
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              >
                <option value="statutory">Statutory Tier (Act / Gazette)</option>
                <option value="regulatory">Regulatory Tier (Circular)</option>
                <option value="advisory">Advisory Tier (Guidance)</option>
                <option value="draft">Draft Tier (Discussion)</option>
              </select>
            </label>
          </div>

          {/* Row 2: Parity with PDF Ingestion (Valid From, Valid Until, Primary Precedence) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                VALID FROM
              </span>
              <input
                type="date"
                required
                value={textValidFrom}
                onChange={(e) => setTextValidFrom(e.target.value)}
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs tabular-nums text-[#0F172A] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                VALID UNTIL (OPTIONAL)
              </span>
              <input
                type="date"
                value={textValidUntil}
                onChange={(e) => setTextValidUntil(e.target.value)}
                className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs tabular-nums text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none"
              />
            </label>

            <div className="flex items-center h-[38px]">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={textIsPrimary}
                  onChange={(e) => setTextIsPrimary(e.target.checked)}
                  className="h-4 w-4 rounded border-[#CBD5E1] accent-[#0F172A] focus:ring-[#0369A1]"
                />
                <span className="text-[13px] text-[#0F172A]">
                  Set as Primary Source (Precedence)
                </span>
              </label>
            </div>
          </div>

          {/* Row 3: Verbatim Statutory Text */}
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              VERBATIM STATUTORY TEXT
            </span>
            <textarea
              rows={3}
              required
              value={textSnippet}
              onChange={(e) => setTextSnippet(e.target.value)}
              placeholder="Paste exact statutory clause or gazette extract for sentence-level indexing..."
              className="w-full rounded bg-white border border-[#CBD5E1] px-3 py-2 font-mono text-xs text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:ring-1 focus:ring-[#0369A1] focus:outline-none resize-y"
            />
          </label>

          <div className="flex items-center justify-between gap-3 pt-1">
            <div className="flex-1">
              {textSuccess && (
                <div className="inline-flex items-center gap-2 rounded border border-[#047857]/30 bg-[#ECFDF5] px-3 py-1.5 font-mono text-xs text-[#065F46]">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#047857]" />
                  <span>{textSuccess}</span>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={savingText || !textDocId.trim() || !textSnippet.trim() || !textValidFrom}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-white border border-[#CBD5E1] text-[#0F172A] text-[13px] font-semibold hover:bg-[#F1F5F9] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {savingText ? "Upserting..." : "Upsert Direct Snippet"}
            </button>
          </div>
        </div>
      </form>

      {errorMsg && (
        <div className="rounded-md border border-[#B91C1C]/30 bg-[#FEF2F2] px-4 py-3 font-mono text-xs text-[#991B1B] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-[#B91C1C]" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-[11px] font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* CARD 3: REGISTERED TRUTH CORPUSES */}
      <section className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
          <div className="flex items-center gap-3">
            <h2 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A] tabular-nums">
              REGISTERED TRUTH CORPUSES ({sources.length})
            </h2>
            <span className="font-mono text-xs text-[#475569]">GET /v1/sources</span>
          </div>

          <div className="flex items-center gap-3">
            <span className="font-mono text-xs text-[#475569] hidden sm:inline">
              Temporal Partitioning Active
            </span>
            <button
              type="button"
              onClick={() => void fetchSources()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC] transition-colors disabled:opacity-50"
              title="Refresh truth sources from backend database"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-[#475569] ${loading ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        {loading && sources.length === 0 ? (
          <div className="py-12 text-center font-mono text-xs text-[#64748B]">
            Loading truth corpuses from database...
          </div>
        ) : sources.length === 0 ? (
          <div className="py-12 px-6 text-center flex flex-col items-center gap-3">
            <Database className="w-7 h-7 text-[#64748B]" />
            <div className="space-y-1">
              <p className="text-[13px] font-semibold text-[#0F172A]">
                No active truth sources indexed in the database
              </p>
              <p className="font-mono text-xs text-[#64748B]">
                Upload an official gazette PDF or upsert a verbatim statutory snippet above to begin.
              </p>
            </div>
            <button
              type="button"
              onClick={handleSeedBenchmarkBaseline}
              disabled={seedingBaseline}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-50"
            >
              <Database
                className={`w-3.5 h-3.5 text-[#0369A1] ${
                  seedingBaseline ? "animate-spin" : ""
                }`}
              />
              <span>
                {seedingBaseline ? "Seeding Baseline..." : "Seed Benchmark Baseline"}
              </span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0]">
                  <th
                    scope="col"
                    className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]"
                  >
                    Doc ID &amp; Title
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]"
                  >
                    Tier
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]"
                  >
                    Validity Window &amp; Status
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] text-right"
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {sources.map((src) => {
                  const authBadge = getAuthorityBadge(src.authority_tier);
                  const tempStatus = getTemporalStatus(src.valid_until);
                  const isExpanded = expandedDocId === src.doc_id;
                  const isExtending = extendingDocId === src.doc_id;
                  const isArchiving = archivingDocId === src.doc_id;

                  return (
                    <React.Fragment key={src.id}>
                      <tr className="hover:bg-[#F8FAFC] transition-colors">
                        {/* Doc ID, Primary Badge, Title & Chunk/Char Counts */}
                        <td className="px-4 py-3.5 align-top">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold tabular-nums text-[#0F172A]">
                              {src.doc_id}
                            </span>
                            {src.is_primary && (
                              <span className="px-1.5 py-0.5 rounded-sm bg-[#ECFDF5] text-[#065F46] border border-[#047857]/20 text-[10px] font-semibold uppercase tracking-wider">
                                PRIMARY
                              </span>
                            )}
                          </div>
                          <div className="text-[13px] font-medium text-[#475569] mt-0.5">
                            {src.title}
                          </div>
                          <div className="font-mono text-[11px] tabular-nums text-[#64748B] mt-1 flex items-center gap-1.5">
                            <FileText className="w-3 h-3 shrink-0 text-[#64748B]" />
                            <span>
                              {src.page_count
                                ? `${src.page_count} pgs · ${src.chunk_count ?? 1} chunks · ${src.text.length.toLocaleString()} chars`
                                : `${src.chunk_count ?? 1} chunk · ${src.text.length.toLocaleString()} chars`}
                            </span>
                          </div>
                        </td>

                        {/* Authority Tier */}
                        <td className="px-4 py-3.5 whitespace-nowrap align-top">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-sm text-[11px] font-semibold uppercase tracking-wider ${authBadge.cls}`}
                          >
                            {authBadge.label}
                          </span>
                        </td>

                        {/* Validity Window & Live Status */}
                        <td className="px-4 py-3.5 whitespace-nowrap align-top">
                          <div className="font-mono text-xs tabular-nums text-[#475569]">
                            {src.valid_from} &rarr; {src.valid_until ?? "Perpetual"}
                          </div>
                          <div className="mt-1">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm font-mono text-[10px] font-semibold uppercase tabular-nums ${tempStatus.cls}`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${tempStatus.dotCls}`} />
                              {tempStatus.label}
                            </span>
                          </div>
                        </td>

                        {/* Actions */}
                        <td className="px-4 py-3.5 whitespace-nowrap text-right align-top">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedDocId(isExpanded ? null : src.doc_id)
                              }
                              className={`px-2.5 py-1 rounded border text-[11px] font-semibold transition-colors ${
                                isExpanded
                                  ? "bg-[#0F172A] border-[#0F172A] text-white"
                                  : "bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]"
                              }`}
                            >
                              {isExpanded ? "Hide Text" : "Inspect Text"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleExtendValidity(src.doc_id, src.valid_until)
                              }
                              disabled={isExtending || isArchiving}
                              className="px-2.5 py-1 rounded bg-white border border-[#E2E8F0] text-[11px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-50"
                              title="Extend validity window by 1 year"
                            >
                              {isExtending ? "Extending..." : "+1 Year Expiry"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleArchive(src.doc_id)}
                              disabled={isArchiving || isExtending}
                              className="px-2.5 py-1 rounded bg-white border border-[#E2E8F0] text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] hover:border-[#B91C1C]/30 transition-colors disabled:opacity-50"
                            >
                              {isArchiving ? "Archiving..." : "Archive"}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Expanded Verbatim Text Inspection Row */}
                      {isExpanded && (
                        <tr className="bg-[#F8FAFC]">
                          <td colSpan={4} className="px-4 py-3 border-t border-[#E2E8F0]">
                            <div className="rounded border border-[#E2E8F0] bg-white p-3 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#64748B] border-b border-[#E2E8F0] pb-1.5 tabular-nums">
                                <span>
                                  SOURCE CORPUS TEXT // {src.text.length.toLocaleString()} CHARACTERS
                                </span>
                                <span>
                                  STATUS: {src.is_active ? "ACTIVE IN INDEX" : "ARCHIVED"}
                                </span>
                              </div>
                              <p className="text-[13px] text-[#0F172A] leading-relaxed max-h-56 overflow-y-auto whitespace-pre-wrap font-sans">
                                {src.text}
                              </p>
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
    </div>
  );
}
