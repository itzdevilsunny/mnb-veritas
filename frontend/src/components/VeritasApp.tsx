"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Database,
  FileText,
  Key,
  ShieldCheck,
} from "lucide-react";
import AuditWorkbench from "@/components/AuditWorkbench";
import SourceManager from "@/components/SourceManager";
import AuditLogsView from "@/components/AuditLogsView";
import BenchmarkRunner from "@/components/BenchmarkRunner";
import ApiKeyManager from "@/components/ApiKeyManager";
import type { ManagedSource } from "@/types/veritas";

type TabId = "workbench" | "benchmark" | "sources" | "audits";

export default function VeritasApp() {
  const [activeTab, setActiveTab] = useState<TabId>("workbench");
  const [showKeysModal, setShowKeysModal] = useState<boolean>(false);
  const [sourceCount, setSourceCount] = useState<number>(0);
  const [auditSyncKey, setAuditSyncKey] = useState<number>(0);
  const [sourceSyncKey, setSourceSyncKey] = useState<number>(0);

  // Sync live source count from database on mount and when sources change
  const syncLiveSourceCount = useCallback(async () => {
    try {
      const res = await fetch("/api/sources", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setSourceCount(data.length);
        }
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void syncLiveSourceCount();
  }, [syncLiveSourceCount]);

  const handleVerificationComplete = useCallback(() => {
    setAuditSyncKey((prev) => prev + 1);
  }, []);

  const handleSourcesUpdated = useCallback((sources: ManagedSource[]) => {
    setSourceCount(sources.length);
    setSourceSyncKey((prev) => prev + 1);
  }, []);

  const tabs = [
    { id: "workbench" as TabId, label: "Audit Workbench", icon: ShieldCheck },
    { id: "benchmark" as TabId, label: "Benchmark Lab", icon: Activity },
    { id: "sources" as TabId, label: `Sources (${sourceCount})`, icon: Database },
    { id: "audits" as TabId, label: "Logs & Audits", icon: FileText },
  ];

  return (
    <div
      suppressHydrationWarning
      className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A] font-sans"
    >
      {/* Sticky White Institutional Header */}
      <header className="bg-white border-b border-[#E2E8F0] sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-6 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className="w-8 h-8 rounded bg-[#0F172A] text-white flex items-center justify-center font-display font-bold text-base shrink-0"
              aria-hidden="true"
            >
              V
            </div>
            <div className="flex flex-col">
              <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A] leading-tight">
                MNB VERITAS
              </span>
              <span className="font-mono text-[12px] text-[#64748B] tracking-wide leading-tight">
                FORENSIC REGULATORY &amp; GAZETTE VERIFICATION TERMINAL
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowKeysModal(true)}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-white border border-[#CBD5E1] text-[#0F172A] font-semibold text-xs hover:bg-[#F1F5F9] transition-colors whitespace-nowrap"
            title="Provision per-app API keys, test webhooks & view SDK quickstart"
          >
            <Key className="w-3.5 h-3.5 text-[#475569]" />
            <span>API Keys &amp; Governance</span>
          </button>
        </div>

        {/* Underline Navigation Bar */}
        <nav
          aria-label="Primary sections"
          className="max-w-[1440px] mx-auto px-6 flex items-center gap-6 border-t border-[#E2E8F0] overflow-x-auto"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={isActive ? "page" : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 py-3 border-b-2 text-[13px] font-semibold transition-colors whitespace-nowrap ${
                  isActive
                    ? "border-[#0F172A] text-[#0F172A]"
                    : "border-transparent text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                <Icon
                  className={`w-4 h-4 ${
                    isActive ? "text-[#0F172A]" : "text-[#64748B]"
                  }`}
                />
                <span className="tabular-nums">{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {/* Full-Width Unframed Workstation Canvas */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {activeTab === "workbench" && (
          <AuditWorkbench
            onVerified={handleVerificationComplete}
            activeSourceCount={sourceCount}
            sourceSyncKey={sourceSyncKey}
          />
        )}
        {activeTab === "benchmark" && <BenchmarkRunner />}
        {activeTab === "sources" && (
          <SourceManager
            onSourcesChanged={handleSourcesUpdated}
            refreshKey={sourceSyncKey}
          />
        )}
        {activeTab === "audits" && <AuditLogsView refreshKey={auditSyncKey} />}
      </main>

      {/* API Keys & Governance Secondary Modal */}
      {showKeysModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 backdrop-blur-[2px] p-4 overflow-y-auto"
          onClick={() => setShowKeysModal(false)}
        >
          <div
            className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <ApiKeyManager onClose={() => setShowKeysModal(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
