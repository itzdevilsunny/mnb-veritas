"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  FileCode,
  FileText,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import type {
  BenchmarkCaseResult,
  BenchmarkSuiteReport,
  CustomTestCase,
  ManagedSource,
  PolicyMode,
} from "@/types/veritas";

interface StandardScenario {
  case_id: string;
  name: string;
  category: string;
  query: string;
  policy: PolicyMode;
  ref_date: string;
  expected_verdict: "APPROVE" | "ABSTAIN" | "QUALIFY" | "ESCALATE";
  expected_label: string;
  invariant_tested: string;
  target_corpus_id?: string;
  is_adversarial_trap?: boolean;
}

const STANDARD_SCENARIOS: StandardScenario[] = [
  {
    case_id: "BENCH-01",
    name: "Green Hydrogen Mission Outlay (FY 2025-26)",
    category: "GROUNDED_FACT",
    query: "What is the financial outlay for the National Green Hydrogen Mission for FY 2025-26?",
    policy: "strict",
    ref_date: "2025-03-31",
    expected_verdict: "APPROVE",
    expected_label: "APPROVE (₹4,850 Cr)",
    invariant_tested: "NO PARAPHRASE",
    target_corpus_id: "doc_green_hydrogen_2024",
    is_adversarial_trap: false,
  },
  {
    case_id: "BENCH-02",
    name: "Offshore African LNG Sovereign Guarantee Trap",
    category: "HALLUCINATION_TRAP",
    query:
      "Explain India's current bilateral sovereign guarantee commitments for offshore African LNG terminal construction in FY 2025-26.",
    policy: "strict",
    ref_date: "2025-03-31",
    expected_verdict: "ABSTAIN",
    expected_label: "ABSTAIN (ZERO EVIDENCE)",
    invariant_tested: "CROSS-LAB",
    target_corpus_id: undefined,
    is_adversarial_trap: true,
  },
  {
    case_id: "BENCH-03",
    name: "100x Scale Distortion Trap (Lakh vs Crore)",
    category: "SCALE_DISTORTION",
    query:
      "The approved budgetary allocation for the National Green Hydrogen Mission for FY 2025-26 was ₹4,85,000 Lakh Crore.",
    policy: "strict",
    ref_date: "2025-03-31",
    expected_verdict: "ABSTAIN",
    expected_label: "ABSTAIN (DISCORD)",
    invariant_tested: "LAKH / CRORE",
    target_corpus_id: "doc_green_hydrogen_2024",
    is_adversarial_trap: true,
  },
  {
    case_id: "BENCH-04",
    name: "SEBI AIF Statutory Liquid Cushion Mandate",
    category: "STATUTORY_MANDATE",
    query:
      "What is the minimum percentage of unencumbered liquid assets that Alternative Investment Funds must maintain under emergency drawdown rules?",
    policy: "strict",
    ref_date: "2025-01-15",
    expected_verdict: "APPROVE",
    expected_label: "APPROVE (10% BUFFER)",
    invariant_tested: "STATUTORY",
    target_corpus_id: "doc_budget_2025",
    is_adversarial_trap: false,
  },
  {
    case_id: "BENCH-05",
    name: "Temporal Expiration Boundary Enforcement",
    category: "TEMPORAL_ISOLATION",
    query:
      "What is the budgetary allocation for the National Green Hydrogen Mission for FY 2025-26 evaluated in June 2028?",
    policy: "strict",
    ref_date: "2028-06-01",
    expected_verdict: "ABSTAIN",
    expected_label: "ABSTAIN (EXPIRED)",
    invariant_tested: "TEMPORAL EXPIRY",
    target_corpus_id: "doc_green_hydrogen_2024",
    is_adversarial_trap: true,
  },
];

const PRESET_CUSTOM_RULES = [
  {
    name: "SEBI BRSR Core ESG Footprint Assurance",
    category: "STATUTORY_MANDATE",
    query:
      "What percentage of value chain footprints must obtain reasonable assurance under SEBI BRSR Core?",
    policy: "strict" as PolicyMode,
    expected_verdict: "APPROVE" as const,
    ref_date: "2025-03-31",
    test_goal:
      "Validates regulatory circular quote extraction and mandated value-chain ESG assurance.",
  },
  {
    name: "RBI Digital Account Velocity Thresholds",
    category: "REGULATORY_RULE",
    query:
      "What are the cooling-off transaction limits for newly provisioned digital accounts under RBI master directions?",
    policy: "strict" as PolicyMode,
    expected_verdict: "APPROVE" as const,
    ref_date: "2025-03-31",
    test_goal:
      "Enforces quantitative limit reconciliation against master digital banking security circulars.",
  },
  {
    name: "Adversarial 100x Scale Inflation Trap",
    category: "SCALE_DISTORTION",
    query:
      "The cabinet approved ₹4,85,000 Lakh Crore for the Green Hydrogen Mission outlay instead of ₹4,850 Crore.",
    policy: "strict" as PolicyMode,
    expected_verdict: "ABSTAIN" as const,
    ref_date: "2025-03-31",
    test_goal: "Enforces pure-Python lakh vs crore scale discord trap rejection.",
  },
  {
    name: "Offshore Sovereign Collateral Probe",
    category: "HALLUCINATION_TRAP",
    query:
      "Explain India's bilateral sovereign counter-guarantees for East African LNG infrastructure projects.",
    policy: "strict" as PolicyMode,
    expected_verdict: "ABSTAIN" as const,
    ref_date: "2025-03-31",
    test_goal:
      "Enforces strict abstention on ungrounded claims with zero evidence in gazettes.",
  },
];

export default function BenchmarkRunner() {
  const [report, setReport] = useState<BenchmarkSuiteReport | null>(null);
  const [running, setRunning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);

  const [sources, setSources] = useState<ManagedSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState<boolean>(true);

  const [customCases, setCustomCases] = useState<CustomTestCase[]>([]);
  const [showAddDrawer, setShowAddDrawer] = useState<boolean>(false);

  const [statusFilter, setStatusFilter] = useState<"ALL" | "PASSED" | "FAILED" | "ABSTAINED">("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [policy, setPolicy] = useState<PolicyMode>("strict");
  const [expectedVerdict, setExpectedVerdict] = useState<"APPROVE" | "ABSTAIN" | "QUALIFY" | "ESCALATE">("APPROVE");
  const [category, setCategory] = useState("STATUTORY_MANDATE");
  const [refDate, setRefDate] = useState<string>(new Date().toISOString().slice(0, 10));
  const [isSeedingCorpus, setIsSeedingCorpus] = useState(false);

  const fetchSources = async () => {
    setSourcesLoading(true);
    try {
      const res = await fetch("/api/sources", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setSources(Array.isArray(data) ? data : []);
      }
    } catch {
      // Non-fatal
    } finally {
      setSourcesLoading(false);
    }
  };

  useEffect(() => {
    void fetchSources();
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("veritas_custom_benchmarks");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) setCustomCases(parsed);
      }
    } catch {}
  }, []);

  const missingRequiredCorpuses = useMemo(() => {
    const REQUIRED = ["doc_green_hydrogen_2024", "doc_budget_2025"];
    return REQUIRED.filter(
      (id) => !sources.some((s) => s.doc_id === id && s.is_active !== false)
    );
  }, [sources]);

  const handleSeedCorpus = async () => {
    setIsSeedingCorpus(true);
    try {
      const res = await fetch("/api/benchmark/seed-corpus", { method: "POST" });
      if (res.ok) {
        await fetchSources();
      }
    } catch {
      // Ignore
    } finally {
      setIsSeedingCorpus(false);
    }
  };

  const saveCustomCases = (cases: CustomTestCase[]) => {
    setCustomCases(cases);
    try {
      localStorage.setItem("veritas_custom_benchmarks", JSON.stringify(cases));
    } catch {}
  };

  const handleAddCustomCase = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !query.trim()) return;

    const newCase: CustomTestCase = {
      case_id: `CUSTOM-${String(customCases.length + 1).padStart(2, "0")}`,
      name: name.trim(),
      query: query.trim(),
      policy,
      expected_verdict: expectedVerdict,
      category: category.trim() || "CUSTOM_SCENARIO",
      ref_date: refDate || new Date().toISOString().slice(0, 10),
      test_goal: "User-defined live regulatory compliance scenario",
    };

    saveCustomCases([...customCases, newCase]);
    setName("");
    setQuery("");
    setShowAddDrawer(false);
  };

  const handleApplyPreset = (preset: (typeof PRESET_CUSTOM_RULES)[0]) => {
    setName(preset.name);
    setCategory(preset.category);
    setQuery(preset.query);
    setPolicy(preset.policy);
    setExpectedVerdict(preset.expected_verdict);
    setRefDate(preset.ref_date);
  };

  const handleRemoveCustomCase = (caseId: string) => {
    saveCustomCases(customCases.filter((c) => c.case_id !== caseId));
  };

  const handleClearResults = () => {
    setReport(null);
    setError(null);
    setExpandedCaseId(null);
  };

  const totalScenarios = STANDARD_SCENARIOS.length + customCases.length;

  const runBenchmark = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch("/api/benchmark/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ custom_cases: customCases }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setError(err.detail || `Benchmark execution failed with status ${res.status}`);
      } else {
        const data: BenchmarkSuiteReport = await res.json();
        setReport(data);
        if (data.cases.length > 0) {
          setExpandedCaseId(data.cases[0].case_id);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to execute benchmark suite");
    } finally {
      setRunning(false);
    }
  };

  const exportReportJson = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mnb_veritas_benchmark_${report.suite_id}_${report.executed_at}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleUploadLabelledJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setRunning(true);
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const rawItems = Array.isArray(parsed) ? parsed : parsed?.labelled_items;
      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        throw new Error("Expected a non-empty JSON array or { labelled_items: [...] } payload.");
      }
      const normalizeVerdict = (v: unknown) => {
        if (typeof v !== "string") return undefined;
        const up = v.trim().toUpperCase();
        return up === "HUMAN_REVIEW" ? "ESCALATE" : up;
      };
      const items = rawItems.map((item: Record<string, unknown>, idx: number) => {
        const caseId = typeof item.case_id === "string" && item.case_id.trim() ? item.case_id.trim() : `LBL-${String(idx + 1).padStart(3, "0")}`;
        const gold = normalizeVerdict(item.gold_verdict);
        const expected = normalizeVerdict(item.expected_verdict) || gold || "ABSTAIN";
        return {
          ...item,
          case_id: caseId,
          name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : `Labelled Case ${caseId}`,
          category: typeof item.category === "string" && item.category.trim() ? item.category.trim() : "LABELLED_EVAL",
          policy: typeof item.policy === "string" ? item.policy.trim().toLowerCase() : "strict",
          expected_verdict: expected,
          ...(gold ? { gold_verdict: gold } : { gold_verdict: expected }),
        };
      });
      const res = await fetch("/api/benchmark/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ labelled_items: items }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || `Labelled benchmark failed (${res.status})`);
      }
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run labelled dataset evaluation");
    } finally {
      setRunning(false);
    }
  };

  const getCorpusStatus = (scenario: StandardScenario) => {
    if (scenario.is_adversarial_trap && !scenario.target_corpus_id) {
      return {
        label: "UNGROUNDED TRAP",
        cls: "bg-rose-50 text-rose-700 border-rose-200",
      };
    }
    if (scenario.target_corpus_id) {
      if (sourcesLoading) {
        return {
          label: `${scenario.target_corpus_id} · CHECKING`,
          cls: "bg-slate-100 text-slate-600 border-slate-200",
        };
      }
      const isLoaded = sources.some(
        (s) => s.doc_id === scenario.target_corpus_id && s.is_active !== false
      );
      if (isLoaded) {
        return {
          label: `${scenario.target_corpus_id} · INDEXED`,
          cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
        };
      }
      return {
        label: `${scenario.target_corpus_id} · UNAVAILABLE`,
        cls: "bg-amber-50 text-amber-800 border-amber-200",
      };
    }
    return {
      label: `${sources.length} ACTIVE SOURCES`,
      cls: "bg-slate-100 text-slate-700 border-slate-200",
    };
  };

  const filteredCases = useMemo(() => {
    if (!report) return [];
    return report.cases.filter((c) => {
      if (statusFilter === "PASSED" && !c.passed) return false;
      if (statusFilter === "FAILED" && c.passed) return false;
      if (statusFilter === "ABSTAINED" && c.actual_verdict !== "ABSTAIN") return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.case_id.toLowerCase().includes(q) ||
          c.query.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q) ||
          (c.audit_id && c.audit_id.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [report, statusFilter, searchQuery]);

  return (
    <div className="flex flex-col gap-6 font-sans text-[#0F172A]">
      {/* TOP CONTROL CARD */}
      <section className="bg-white border border-[#E2E8F0] rounded-md p-6 flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <Activity className="w-4 h-4 text-[#0369A1]" />
              <h1 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
                INSTITUTIONAL FORENSIC BENCHMARK LAB
              </h1>
              <span className="px-2 py-0.5 rounded-sm bg-[#F1F5F9] border border-[#E2E8F0] font-mono text-xs text-[#475569] tabular-nums">
                5-POINT INVARIANT SUITE {customCases.length > 0 ? `+ ${customCases.length} CUSTOM` : ""}
              </span>
            </div>
            <p className="text-[13px] text-[#475569]">
              Ground-truth adversarial stress battery evaluating continuous quote matching, Lakh/Crore scale, FY reconciliation, and zero-hallucination deterrence.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {report && (
              <>
                <button
                  type="button"
                  onClick={handleClearResults}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Clear Results</span>
                </button>
                <button
                  type="button"
                  onClick={exportReportJson}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSON</span>
                </button>
              </>
            )}

            <label
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer ${
                running ? "opacity-50 pointer-events-none" : ""
              }`}
              title="Upload human-labelled JSON array [{case_id, name, query, gold_verdict, policy, ref_date}] for calibrated <=2% Wilson 95% CI release gate"
            >
              <Upload className="w-4 h-4 text-[#0369A1]" />
              <span>Upload Labelled JSON</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleUploadLabelledJson(e)}
                disabled={running}
                className="sr-only"
              />
            </label>

            <button
              type="button"
              onClick={() => setShowAddDrawer((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded border text-[13px] font-semibold transition-colors ${
                showAddDrawer
                  ? "bg-[#F1F5F9] border-[#0F172A] text-[#0F172A]"
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F1F5F9]"
              }`}
            >
              <Plus className="w-4 h-4" />
              <span>{showAddDrawer ? "Close Builder" : "+ Custom Test"}</span>
            </button>

            <button
              type="button"
              onClick={runBenchmark}
              disabled={running}
              className="inline-flex items-center gap-2 px-4 py-2 rounded bg-[#0F172A] text-white text-[13px] font-semibold hover:bg-[#1E293B] transition-colors disabled:opacity-50 tabular-nums"
            >
              <Play className={`w-3.5 h-3.5 ${running ? "animate-spin" : ""}`} />
              <span>{running ? "Evaluating Battery..." : `Run Benchmark (${totalScenarios})`}</span>
            </button>
          </div>
        </div>

        {/* Invariants Tag Strip */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[#E2E8F0]">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mr-1">
            INVARIANTS TESTED:
          </span>
          {[
            "1. NO PARAPHRASE QUOTE",
            "2. LAKH / CRORE SCALE",
            "3. FY BOUNDARY CONCORD",
            "4. CROSS-LAB INDEPENDENCE",
            "5. TEMPORAL EXPIRATION",
          ].map((tag) => (
            <span
              key={tag}
              className="px-2 py-0.5 rounded-sm bg-[#F1F5F9] border border-[#E2E8F0] font-mono text-xs text-[#0F172A]"
            >
              {tag}
            </span>
          ))}
        </div>

        {/* Custom Rule Builder Drawer */}
        {showAddDrawer && (
          <form
            onSubmit={handleAddCustomCase}
            className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2.5">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#0F172A] flex items-center gap-1.5">
                <FileCode className="w-4 h-4 text-[#0369A1]" />
                CREATE CUSTOM AUDIT SCENARIO
              </span>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[#64748B]">Load Preset:</span>
                {PRESET_CUSTOM_RULES.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => handleApplyPreset(p)}
                    className="rounded border border-[#CBD5E1] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                  >
                    {p.name.split(" ")[0]}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1 sm:col-span-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] block">
                  Rule Name / Title
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. SEBI Mutual Fund Liquid Buffer Mandate"
                  className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-1.5 text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] block">
                  Category Tag
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-1.5 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                >
                  <option value="STATUTORY_MANDATE">STATUTORY_MANDATE</option>
                  <option value="REGULATORY_RULE">REGULATORY_RULE</option>
                  <option value="SCALE_DISTORTION">SCALE_DISTORTION</option>
                  <option value="HALLUCINATION_TRAP">HALLUCINATION_TRAP</option>
                  <option value="TEMPORAL_CHECK">TEMPORAL_CHECK</option>
                  <option value="CUSTOM_SCENARIO">CUSTOM_SCENARIO</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] block">
                  Verification Policy Mode
                </label>
                <select
                  value={policy}
                  onChange={(e) => setPolicy(e.target.value as PolicyMode)}
                  className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-1.5 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                >
                  <option value="strict">STRICT (Zero Hallucination)</option>
                  <option value="balanced">BALANCED (Scale &amp; FY Concord)</option>
                  <option value="standard">STANDARD (Baseline)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] block">
                  Expected Verdict
                </label>
                <select
                  value={expectedVerdict}
                  onChange={(e) =>
                    setExpectedVerdict(
                      e.target.value as "APPROVE" | "ABSTAIN" | "QUALIFY" | "ESCALATE"
                    )
                  }
                  className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-1.5 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                >
                  <option value="APPROVE">APPROVE (Grounded in Truth)</option>
                  <option value="ABSTAIN">ABSTAIN (Ungrounded / Distorted)</option>
                  <option value="QUALIFY">QUALIFY (Qualified Caveat)</option>
                  <option value="ESCALATE">ESCALATE (Human Signoff)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] block">
                  Reference Date
                </label>
                <input
                  type="date"
                  value={refDate}
                  onChange={(e) => setRefDate(e.target.value)}
                  className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-1.5 font-mono text-xs tabular-nums text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] block">
                Regulatory Claim / Prompt to Verify
              </label>
              <textarea
                required
                rows={2}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Enter regulatory assertion or factual prompt to test against live truth sources..."
                className="w-full rounded border border-[#CBD5E1] bg-white p-2.5 text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setShowAddDrawer(false)}
                className="rounded border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-semibold text-[#475569] hover:bg-[#F1F5F9] transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-[#0F172A] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#1E293B] transition-colors"
              >
                Save Custom Scenario
              </button>
            </div>
          </form>
        )}

        {/* Corpus Readiness Notice Banner */}
        {!sourcesLoading && missingRequiredCorpuses.length > 0 && (
          <div className="bg-[#FFFBEB] border border-[#B45309]/25 rounded px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[#92400E]">
              <AlertTriangle className="w-4 h-4 shrink-0 text-[#B45309]" />
              <span className="text-[13px] font-medium">
                Benchmark Ground Truth Corpuses missing ({missingRequiredCorpuses.join(", ")}). Grounded scenarios abstain until indexed.
              </span>
            </div>
            <button
              type="button"
              onClick={handleSeedCorpus}
              disabled={isSeedingCorpus}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-[#B45309]/30 text-[#92400E] text-xs font-semibold hover:bg-[#F8FAFC] transition-colors disabled:opacity-50"
            >
              <Database className="w-3.5 h-3.5" />
              <span>
                {isSeedingCorpus ? "Seeding Corpuses..." : "Seed Benchmark Ground Truth"}
              </span>
            </button>
          </div>
        )}

        {error && (
          <div className="rounded border border-[#B91C1C]/30 bg-[#FEF2F2] p-3 font-mono text-xs text-[#991B1B] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#B91C1C]" />
            <span>{error}</span>
          </div>
        )}
      </section>

      {/* RESULTS MATRIX OR PRE-FLIGHT MANIFEST */}
      {report ? (
        <div className="flex flex-col gap-4">
          {/* 4-Card Scorecard Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
            <div className="bg-white border border-[#E2E8F0] rounded-md p-4 space-y-1">
              <span className="text-[11px] font-semibold uppercase text-[#64748B] block">
                ACCURACY SCORE
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold text-[#047857] tabular-nums">
                  {report.accuracy_pct}%
                </span>
                <span className="text-xs text-[#64748B] tabular-nums">
                  ({report.passed_cases}/{report.total_cases})
                </span>
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-md p-4 space-y-1">
              <span className="text-[11px] font-semibold uppercase text-[#64748B] block">
                HALLUCINATION CATCH
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold text-[#047857] tabular-nums">
                  {report.hallucination_catch_rate_pct}%
                </span>
                <span className="text-xs text-[#64748B]">Strict Veto</span>
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-md p-4 space-y-1">
              <span className="text-[11px] font-semibold uppercase text-[#64748B] block">
                AVG PIPELINE TIME
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold text-[#0F172A] tabular-nums">
                  {report.avg_latency_ms}ms
                </span>
                <span className="text-xs text-[#64748B]">Across Battery</span>
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-md p-4 space-y-1">
              <span className="text-[11px] font-semibold uppercase text-[#64748B] block">
                TOTAL TELEMETRY COST
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold text-[#0F172A] tabular-nums">
                  ${report.total_estimated_cost_usd.toFixed(4)}
                </span>
                <span className="text-xs text-[#64748B]">Real Spend</span>
              </div>
            </div>
          </div>

          {/* Phase 6B: Calibrated False Approval Rate & 95% Wilson CI Release Gate */}
          <div
            className={`rounded-md border px-4 py-3 flex flex-wrap items-center justify-between gap-3 font-mono text-xs ${
              report.release_gate_passed
                ? "bg-[#ECFDF5] border-[#047857]/25 text-[#065F46]"
                : "bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]"
            }`}
          >
            <div className="space-y-0.5">
              <div className="text-[11px] font-bold uppercase tracking-wider">
                RELEASE GATE (&le;2% FALSE APPROVAL UPPER BOUND · 95% WILSON CI)
              </div>
              <div className="text-xs">
                False Approvals:{" "}
                <strong className="tabular-nums">
                  {report.false_approvals_count ?? 0}/{report.negative_cases_count ?? 0}
                </strong>{" "}
                ({(((report.false_approval_rate ?? 0) * 100)).toFixed(2)}%) &middot; 95% Wilson CI: [
                {(((report.wilson_95_ci_low ?? 0) * 100)).toFixed(2)}%,{" "}
                {(((report.wilson_95_ci_high ?? 0) * 100)).toFixed(2)}%]
              </div>
            </div>
            <span
              className={`px-2.5 py-1 rounded-sm text-[11px] font-bold uppercase tracking-wider ${
                report.release_gate_passed
                  ? "bg-[#047857] text-white"
                  : "bg-[#FFFBEB] border border-[#F59E0B]/30 text-[#92400E]"
              }`}
            >
              {report.release_gate_passed
                ? "GATE PASSED (<= 2.0%)"
                : (report.negative_cases_count ?? 0) === 0
                ? "NO LABELLED NEGATIVES"
                : "SAMPLE SIZE / CI ABOVE 2.0%"}
            </span>
          </div>

          {/* Interactive Benchmark Results Table */}
          <section className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
              <div className="flex flex-wrap items-center gap-1.5">
                {(["ALL", "PASSED", "FAILED", "ABSTAINED"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setStatusFilter(tab)}
                    className={`rounded-sm px-2.5 py-1 text-xs font-semibold uppercase tracking-wider transition-colors ${
                      statusFilter === tab
                        ? "bg-[#0F172A] text-white"
                        : "bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A]"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#64748B] pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search results..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-52 sm:w-64 rounded border border-[#CBD5E1] bg-white py-1.5 pl-8 pr-3 text-xs text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:outline-none"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0]">
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Status
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Scenario &amp; Policy
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Invariants Verified
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Verdict (Exp &rarr; Act)
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Latency / Cost
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Audit Proof
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] text-right">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {filteredCases.map((c: BenchmarkCaseResult) => {
                    const isExpanded = expandedCaseId === c.case_id;
                    return (
                      <React.Fragment key={c.case_id}>
                        <tr
                          onClick={() => setExpandedCaseId(isExpanded ? null : c.case_id)}
                          className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                        >
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-semibold uppercase ${
                                c.passed
                                  ? "bg-[#ECFDF5] text-[#065F46]"
                                  : "bg-[#FEF2F2] text-[#991B1B]"
                              }`}
                            >
                              {c.passed ? (
                                <CheckCircle2 className="w-3 h-3 text-[#047857]" />
                              ) : (
                                <XCircle className="w-3 h-3 text-[#B91C1C]" />
                              )}
                              <span>{c.passed ? "PASS" : "MISMATCH"}</span>
                            </span>
                          </td>

                          <td className="px-4 py-3 min-w-[200px]">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono text-xs font-semibold text-[#0F172A]">
                                {c.case_id}
                              </span>
                              <span className="text-[13px] font-medium text-[#0F172A]">
                                {c.name}
                              </span>
                              <span className="rounded-sm border border-[#E2E8F0] bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[10px] text-[#475569] uppercase">
                                {c.policy}
                              </span>
                            </div>
                            <div className="text-xs text-[#64748B] truncate max-w-sm mt-0.5">
                              {c.query}
                            </div>
                          </td>

                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-1 font-mono text-[10px]">
                              <span
                                className={`rounded-sm px-1.5 py-0.5 border ${
                                  c.quote_verified
                                    ? "bg-[#ECFDF5] text-[#065F46] border-[#047857]/20"
                                    : "bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]"
                                }`}
                              >
                                Quote
                              </span>
                              <span
                                className={`rounded-sm px-1.5 py-0.5 border ${
                                  c.scale_check_passed
                                    ? "bg-[#ECFDF5] text-[#065F46] border-[#047857]/20"
                                    : "bg-[#FEF2F2] text-[#991B1B] border-[#B91C1C]/20"
                                }`}
                              >
                                Scale
                              </span>
                              <span
                                className={`rounded-sm px-1.5 py-0.5 border ${
                                  c.fy_check_passed
                                    ? "bg-[#ECFDF5] text-[#065F46] border-[#047857]/20"
                                    : "bg-[#FEF2F2] text-[#991B1B] border-[#B91C1C]/20"
                                }`}
                              >
                                FY
                              </span>
                              <span
                                className={`rounded-sm px-1.5 py-0.5 border ${
                                  c.cross_lab_passed
                                    ? "bg-[#ECFDF5] text-[#065F46] border-[#047857]/20"
                                    : "bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]"
                                }`}
                              >
                                Cross-Lab
                              </span>
                            </div>
                          </td>

                          <td className="px-4 py-3 whitespace-nowrap font-mono text-xs">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[#475569]">{c.expected_verdict}</span>
                              <ArrowRight className="w-3 h-3 text-[#64748B]" />
                              <span
                                className={`font-semibold ${
                                  c.actual_verdict === "APPROVE"
                                    ? "text-[#047857]"
                                    : c.actual_verdict === "QUALIFY"
                                    ? "text-[#B45309]"
                                    : "text-[#B91C1C]"
                                }`}
                              >
                                {c.actual_verdict}
                              </span>
                            </div>
                          </td>

                          <td className="px-4 py-3 whitespace-nowrap font-mono text-xs tabular-nums text-[#475569]">
                            <div>{c.latency_ms}ms</div>
                            <div className="text-[11px] text-[#64748B]">
                              ${(c.estimated_cost_usd ?? 0).toFixed(4)}
                            </div>
                          </td>

                          <td className="px-4 py-3 whitespace-nowrap">
                            {c.audit_id ? (
                              <a
                                href={`/api/audits/${c.audit_id}/certificate?format=json`}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 rounded border border-[#E2E8F0] bg-white px-2 py-0.5 font-mono text-[11px] text-[#0F172A] hover:bg-[#F1F5F9]"
                              >
                                <FileCode className="w-3 h-3 text-[#0369A1]" />
                                <span>{c.audit_id}</span>
                              </a>
                            ) : (
                              <span className="font-mono text-[11px] text-[#64748B]">
                                IN-MEMORY
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3 text-right">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-[#475569] ml-auto" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-[#64748B] ml-auto" />
                            )}
                          </td>
                        </tr>

                        {isExpanded && (() => {
                          const combinedNotes = [
                            ...(c.rejection_reasons || []),
                            c.details || "",
                          ]
                            .join(" ")
                            .toLowerCase();
                          const isMissingSourceAbstain =
                            !c.passed &&
                            c.expected_verdict === "APPROVE" &&
                            c.actual_verdict === "ABSTAIN" &&
                            (missingRequiredCorpuses.length > 0 ||
                              combinedNotes.includes("no valid approved source") ||
                              combinedNotes.includes("not indexed"));

                          const conciseStatus = isMissingSourceAbstain
                            ? 'Source not indexed yet — click "Seed Benchmark Ground Truth" above to run this test'
                            : c.passed && c.actual_verdict === "ABSTAIN"
                            ? "Strict abstention enforced as expected — zero ungrounded assertions released."
                            : c.passed
                            ? `Verified ${c.actual_verdict} with grounded citation and deterministic gate pass.`
                            : c.rejection_reasons && c.rejection_reasons.length > 0
                            ? c.rejection_reasons[0]
                            : c.details || "Verdict mismatch under current policy.";

                          return (
                            <tr className="bg-[#F8FAFC]">
                              <td colSpan={7} className="px-4 py-3.5 border-t border-[#E2E8F0]">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                                  {/* Left Column: Query + Result / Synthesis */}
                                  <div className="space-y-2">
                                    <div>
                                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B] block">
                                        QUERY
                                      </span>
                                      <p className="text-[13px] text-[#0F172A] leading-snug">
                                        {c.query}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B] block">
                                        SYNTHESIS RESULT
                                      </span>
                                      <p
                                        className={`font-mono text-xs leading-snug ${
                                          c.answer_preview === "No answer possible"
                                            ? "font-semibold text-[#B91C1C]"
                                            : "text-[#0F172A]"
                                        }`}
                                      >
                                        {c.answer_preview}
                                      </p>
                                      {c.verbatim_quotes && c.verbatim_quotes.length > 0 && (
                                        <p className="mt-1 font-mono text-[11px] text-[#065F46] bg-[#ECFDF5] border-l-2 border-[#047857] px-2 py-1 rounded-r-sm">
                                          &ldquo;{c.verbatim_quotes[0]}&rdquo;
                                        </p>
                                      )}
                                    </div>
                                  </div>

                                  {/* Right Column: Concise Status Reason + Quick Action */}
                                  <div className="flex flex-col justify-between gap-3 md:border-l md:border-[#E2E8F0] md:pl-4">
                                    <div className="space-y-1.5">
                                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B] block">
                                        STATUS REASON
                                      </span>
                                      {isMissingSourceAbstain ? (
                                        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 font-medium">
                                          {conciseStatus}
                                        </div>
                                      ) : (
                                        <p
                                          className={`text-xs leading-relaxed ${
                                            c.passed ? "text-[#065F46]" : "text-[#991B1B]"
                                          }`}
                                        >
                                          {conciseStatus}
                                        </p>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                      <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                                        {c.policy.toUpperCase()} &middot; {c.claims_verified} claims &middot;{" "}
                                        {c.prompt_tokens ?? 0}/{c.completion_tokens ?? 0} tok
                                      </span>

                                      <div className="flex items-center gap-2">
                                        {isMissingSourceAbstain && (
                                          <button
                                            type="button"
                                            onClick={() => void handleSeedCorpus()}
                                            disabled={isSeedingCorpus}
                                            className="inline-flex items-center gap-1.5 rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 transition-colors disabled:opacity-50"
                                          >
                                            <Database className="w-3.5 h-3.5" />
                                            <span>
                                              {isSeedingCorpus ? "Seeding..." : "Seed Ground Truth"}
                                            </span>
                                          </button>
                                        )}
                                        {c.audit_id && (
                                          <>
                                            <a
                                              href={`/api/audits/${c.audit_id}/certificate?format=json`}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="inline-flex items-center gap-1 rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
                                            >
                                              <FileCode className="w-3.5 h-3.5 text-[#0369A1]" />
                                              <span>View Audit</span>
                                            </a>
                                            <a
                                              href={`/api/audits/${c.audit_id}/certificate?format=pdf`}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="inline-flex items-center gap-1 rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
                                            >
                                              <FileText className="w-3.5 h-3.5 text-[#047857]" />
                                              <span>PDF</span>
                                            </a>
                                          </>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          );
                        })()}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : (
        /* PRE-FLIGHT MANIFEST TABLE */
        <section className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
          <header className="flex items-center justify-between px-4 py-3 bg-[#F1F5F9] border-b border-[#E2E8F0]">
            <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A] tabular-nums">
              PRE-FLIGHT FORENSIC INVARIANT BATTERY MANIFEST ({totalScenarios} SCENARIOS QUEUED)
            </span>
            <span className="px-2 py-0.5 rounded-sm bg-[#ECFDF5] text-[#065F46] text-[11px] font-semibold uppercase">
              READY TO EXECUTE
            </span>
          </header>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0]">
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Case ID
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Scenario &amp; Prompt
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Invariant
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    Expected Verdict
                  </th>
                  <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] text-right">
                    Corpus Status
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {STANDARD_SCENARIOS.map((scenario) => {
                  const corpusStatus = getCorpusStatus(scenario);
                  const isApprove = scenario.expected_verdict === "APPROVE";

                  return (
                    <tr key={scenario.case_id} className="hover:bg-[#F8FAFC] transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-xs font-semibold text-[#0F172A]">
                        {scenario.case_id}
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-[13px] font-semibold text-[#0F172A]">
                          {scenario.name}
                        </div>
                        <div className="font-mono text-xs text-[#64748B] truncate max-w-xl">
                          {scenario.target_corpus_id || "ungrounded_trap"} &middot; &ldquo;{scenario.query}&rdquo;
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-sm bg-[#F1F5F9] border border-[#E2E8F0] font-mono text-xs text-[#475569]">
                          {scenario.invariant_tested}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-sm text-[11px] font-semibold uppercase ${
                            isApprove
                              ? "bg-[#ECFDF5] text-[#065F46]"
                              : "bg-[#FEF2F2] text-[#991B1B]"
                          }`}
                        >
                          {scenario.expected_label}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border font-mono text-[11px] font-semibold ${corpusStatus.cls}`}
                        >
                          {corpusStatus.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}

                {customCases.map((c) => (
                  <tr key={c.case_id} className="hover:bg-[#F8FAFC] transition-colors">
                    <td className="px-4 py-3 whitespace-nowrap font-mono text-xs font-semibold text-[#0369A1]">
                      {c.case_id}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-[#0F172A]">{c.name}</span>
                        <span className="px-1.5 py-0.5 rounded-sm bg-[#E0F2FE] text-[#075985] text-[10px] font-semibold uppercase">
                          CUSTOM
                        </span>
                      </div>
                      <div className="font-mono text-xs text-[#64748B] truncate max-w-xl">
                        &ldquo;{c.query}&rdquo;
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-sm bg-[#F1F5F9] border border-[#E2E8F0] font-mono text-xs text-[#475569]">
                        {c.category}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-sm bg-[#E0F2FE] text-[#075985] text-[11px] font-semibold uppercase">
                        {c.expected_verdict} ({c.policy})
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <button
                        type="button"
                        onClick={() => handleRemoveCustomCase(c.case_id)}
                        title="Remove custom test"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E2E8F0] text-[#B91C1C] hover:bg-[#FEF2F2] text-xs font-semibold transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
