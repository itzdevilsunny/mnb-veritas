"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Key, Lock, ShieldCheck, Trash2, X, XCircle } from "lucide-react";
import type { ProjectPolicy, RetentionSweepResult } from "@/types/veritas";

interface AppKey {
  id?: string;
  key_prefix: string;
  app_name: string;
  org_id?: string;
  project_id?: string;
  rate_limit_per_minute: number;
  created_at: string;
  is_active: boolean;
}

interface CreatedKeyResponse {
  id?: string;
  key_prefix: string;
  raw_key?: string;
  api_key?: string;
  app_name: string;
  rate_limit_per_minute: number;
  created_at: string;
}

interface ApiKeyManagerProps {
  onClose?: () => void;
}

export default function ApiKeyManager({ onClose }: ApiKeyManagerProps) {
  const [keys, setKeys] = useState<AppKey[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [creating, setCreating] = useState<boolean>(false);
  const [appName, setAppName] = useState<string>("");
  const [orgId, setOrgId] = useState<string>("default_org");
  const [projectId, setProjectId] = useState<string>("default_project");
  const [rateLimit, setRateLimit] = useState<number>(60);
  const [createdKey, setCreatedKey] = useState<CreatedKeyResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<boolean>(false);
  const [copiedCurl, setCopiedCurl] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [webhookUrl, setWebhookUrl] = useState<string>("");
  const [testingWebhook, setTestingWebhook] = useState<boolean>(false);
  const [webhookResult, setWebhookResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  // Phase 5: Project Privacy & Retention Governance
  const [projectPolicy, setProjectPolicy] = useState<ProjectPolicy | null>(null);
  const [noContentMode, setNoContentMode] = useState<boolean>(false);
  const [retentionDays, setRetentionDays] = useState<string>("");
  const [savingPolicy, setSavingPolicy] = useState<boolean>(false);
  const [sweeping, setSweeping] = useState<boolean>(false);
  const [policyFeedback, setPolicyFeedback] = useState<string | null>(null);

  const fetchKeys = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, polRes] = await Promise.all([
        fetch("/api/auth/keys", { cache: "no-store" }),
        fetch("/api/veritas/v1/projects/policy", { cache: "no-store" }),
      ]);
      if (res.ok) {
        const data = await res.json();
        setKeys(Array.isArray(data) ? data : []);
      } else {
        const err = await res.json();
        setError(err.detail || "Failed to load API keys");
      }
      if (polRes.ok) {
        const pData: ProjectPolicy = await polRes.json();
        setProjectPolicy(pData);
        setNoContentMode(Boolean(pData.no_content_mode));
        setRetentionDays(pData.retention_days != null ? String(pData.retention_days) : "");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchKeys();
  }, [fetchKeys]);

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_name: appName.trim(),
          org_id: orgId.trim() || "default_org",
          project_id: projectId.trim() || "default_project",
          rate_limit_per_minute: Number(rateLimit),
        }),
      });
      if (res.ok) {
        const data: CreatedKeyResponse = await res.json();
        setCreatedKey(data);
        setAppName("");
        await fetchKeys();
      } else {
        const err = await res.json();
        setError(err.detail || "Failed to create API key");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create API key");
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeKey = async (prefix: string) => {
    if (
      !window.confirm(
        `Revoke API key prefix ${prefix}? External apps using this key will immediately receive 401 Unauthorized.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(`/api/auth/keys/${encodeURIComponent(prefix)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchKeys();
      } else {
        const err = await res.json();
        setError(err.detail || "Failed to revoke key");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to revoke key");
    }
  };

  const copyToClipboard = (text: string, isCurl = false) => {
    void navigator.clipboard.writeText(text);
    if (isCurl) {
      setCopiedCurl(true);
      setTimeout(() => setCopiedCurl(false), 2000);
    } else {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    }
  };

  const handleTestWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webhookUrl.trim()) return;
    setTestingWebhook(true);
    setWebhookResult(null);
    try {
      const res = await fetch("/api/compliance/webhook-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webhook_url: webhookUrl.trim() }),
      });
      const data = await res.json();
      setWebhookResult(data);
    } catch (err) {
      setWebhookResult({
        success: false,
        message: err instanceof Error ? err.message : "Failed to connect to backend",
      });
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleSaveProjectPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setPolicyFeedback(null);
    try {
      const parsedDays = retentionDays.trim() === "" ? null : Number(retentionDays.trim());
      const res = await fetch("/api/veritas/v1/projects/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          no_content_mode: noContentMode,
          retention_days: Number.isFinite(parsedDays) ? parsedDays : null,
        }),
      });
      if (res.ok) {
        const updated: ProjectPolicy = await res.json();
        setProjectPolicy(updated);
        setPolicyFeedback("Project privacy & retention policy saved.");
      } else {
        const err = await res.json().catch(() => ({}));
        setPolicyFeedback(err.detail || "Failed to update project policy.");
      }
    } catch {
      setPolicyFeedback("Network error saving project policy.");
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleRetentionSweep = async () => {
    setSweeping(true);
    setPolicyFeedback(null);
    try {
      const res = await fetch("/api/veritas/v1/admin/retention-sweep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data: RetentionSweepResult = await res.json();
        setPolicyFeedback(data.details);
      } else {
        const err = await res.json().catch(() => ({}));
        setPolicyFeedback(err.detail || "Retention sweep failed.");
      }
    } catch {
      setPolicyFeedback("Network error executing retention sweep.");
    } finally {
      setSweeping(false);
    }
  };

  const rawSecret = createdKey?.raw_key || createdKey?.api_key || "";
  const sampleApiKey = rawSecret || "vrt_live_YOUR_KEY_HERE";
  const apiOrigin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:8000";
  const sampleCurl = `curl -X POST ${apiOrigin}/v1/verify \\
  -H "Content-Type: application/json" \\
  -H "X-Veritas-Key: ${sampleApiKey}" \\
  -d '{
    "query": "What is the capital reserve allocation for FY 2026-27?",
    "policy": "strict"
  }'`;

  return (
    <div className="space-y-5 font-sans text-[#0F172A]">
      {/* Header */}
      <div className="rounded-md border border-[#E2E8F0] bg-white p-5 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded bg-[#E0F2FE] text-[#0369A1]">
              <Key className="h-4 w-4" />
            </span>
            <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
              Developer &amp; Application API Keys
            </span>
            <span className="rounded-sm bg-[#F1F5F9] border border-[#E2E8F0] px-2 py-0.5 font-mono text-[11px] text-[#475569]">
              SHA-256 Hashed
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchKeys()}
              className="rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
            >
              Refresh
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-[#CBD5E1] bg-white p-1 text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                title="Close API Keys & Governance modal"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        <p className="text-[13px] text-[#475569] leading-relaxed">
          Provision scoped application keys for downstream microservices, compliance automations, or internal agent workflows. Each key enforces token-bucket rate limits and multi-model verification governance.
        </p>
      </div>

      {/* Created Key Alert */}
      {createdKey && (
        <div className="rounded-md border border-[#047857]/30 bg-[#ECFDF5] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-bold text-[#065F46]">
              API Key Generated Successfully
            </span>
            <span className="font-mono text-[11px] uppercase text-[#047857] font-semibold">
              Copy Now (Hidden Forever After)
            </span>
          </div>

          <p className="text-xs text-[#065F46]">
            For security, this raw secret key is displayed only once and stored strictly as a SHA-256 hash.
          </p>

          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={rawSecret}
              className="flex-1 rounded border border-[#047857]/40 bg-white px-3 py-2 font-mono text-xs text-[#0F172A] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => copyToClipboard(rawSecret)}
              className="rounded bg-[#0F172A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E293B] transition-colors"
            >
              {copiedKey ? "Copied" : "Copy Key"}
            </button>
          </div>
        </div>
      )}

      {/* Generate Key Form */}
      <div className="rounded-md border border-[#E2E8F0] bg-white p-5 space-y-4">
        <h3 className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
          Generate New Application Key
        </h3>

        <form onSubmit={handleCreateKey} className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Application Name
            </label>
            <input
              type="text"
              required
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              placeholder="e.g. RiskEngine-Prod"
              className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-2 text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Organization ID
            </label>
            <input
              type="text"
              value={orgId}
              onChange={(e) => setOrgId(e.target.value)}
              placeholder="default_org"
              className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-xs text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Project ID
            </label>
            <input
              type="text"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              placeholder="default_project"
              className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-xs text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Rate Limit Tier
            </label>
            <select
              value={rateLimit}
              onChange={(e) => setRateLimit(Number(e.target.value))}
              className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-2 text-[13px] text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
            >
              <option value={30}>30 req / min (Standard)</option>
              <option value={60}>60 req / min (Production)</option>
              <option value={120}>120 req / min (Enterprise)</option>
              <option value={300}>300 req / min (Batch)</option>
            </select>
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={creating || !appName.trim()}
              className="w-full rounded bg-[#0F172A] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#1E293B] transition-colors disabled:opacity-50"
            >
              {creating ? "Generating..." : "Generate Key"}
            </button>
          </div>
        </form>

        {error && (
          <div className="rounded border border-[#B91C1C]/30 bg-[#FEF2F2] p-3 font-mono text-xs text-[#991B1B]">
            {error}
          </div>
        )}
      </div>

      {/* Active Keys Table */}
      <div className="rounded-md border border-[#E2E8F0] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
          <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A] tabular-nums">
            Active Registered Keys ({keys.length})
          </span>
          <span className="font-mono text-xs text-[#64748B]">Enforced at Gateway Layer</span>
        </div>

        {loading ? (
          <div className="py-8 text-center font-mono text-xs text-[#64748B]">
            Loading active keys...
          </div>
        ) : keys.length === 0 ? (
          <div className="py-8 text-center font-mono text-xs text-[#64748B]">
            No application keys registered yet. Generate one above to integrate external apps.
          </div>
        ) : (
          <div className="divide-y divide-[#E2E8F0]">
            {keys.map((k) => (
              <div
                key={k.key_prefix}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-xs text-[#0F172A]">
                      {k.app_name}
                    </span>
                    <span className="rounded-sm bg-[#F1F5F9] px-2 py-0.5 font-mono text-[11px] text-[#475569] border border-[#E2E8F0] tabular-nums">
                      {k.key_prefix}...
                    </span>
                    <span className="rounded-sm bg-[#F0F9FF] px-2 py-0.5 font-mono text-[10px] text-[#0369A1] border border-[#BAE6FD]">
                      {k.org_id || "default_org"} / {k.project_id || "default_project"}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-sm px-2 py-0.5 font-mono text-[10px] font-semibold ${
                        k.is_active
                          ? "bg-[#ECFDF5] text-[#065F46]"
                          : "bg-[#FEF2F2] text-[#991B1B]"
                      }`}
                    >
                      {k.is_active ? "ACTIVE" : "REVOKED"}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 font-mono text-[11px] text-[#64748B] tabular-nums">
                    <span>Limit: {k.rate_limit_per_minute} req/min</span>
                    <span>Created: {new Date(k.created_at).toISOString().slice(0, 10)}</span>
                  </div>
                </div>

                {k.is_active && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeKey(k.key_prefix)}
                    className="rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] transition-colors"
                  >
                    Revoke Key
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Integration Code Snippet */}
      <div className="rounded-md border border-[#E2E8F0] bg-white p-5 space-y-3">
        <div className="flex items-center justify-between">
          <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
            Integration Quickstart (cURL)
          </span>
          <button
            type="button"
            onClick={() => copyToClipboard(sampleCurl, true)}
            className="rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
          >
            {copiedCurl ? "Copied" : "Copy Command"}
          </button>
        </div>

        <pre className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 font-mono text-xs text-[#0F172A] leading-relaxed whitespace-pre-wrap break-all">
          <code>{sampleCurl}</code>
        </pre>
      </div>

      {/* Project Privacy & Retention Governance (Phase 5) */}
      <div className="rounded-md border border-[#E2E8F0] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#0369A1]" />
            <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
              Project Privacy &amp; Retention Governance
            </span>
          </div>
          {projectPolicy && (
            <span className="font-mono text-[11px] text-[#475569] bg-[#F1F5F9] border border-[#E2E8F0] px-2 py-0.5 rounded-sm">
              {projectPolicy.org_id} / {projectPolicy.project_id}
            </span>
          )}
        </div>

        <form onSubmit={handleSaveProjectPolicy} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
          <label className="flex items-center gap-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 cursor-pointer sm:col-span-1">
            <input
              type="checkbox"
              checked={noContentMode}
              onChange={(e) => setNoContentMode(e.target.checked)}
              className="h-4 w-4 rounded border-[#CBD5E1]"
            />
            <span className="text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-[#475569]" />
              No-Content Mode
            </span>
          </label>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Retention Days (Blank = Perpetual)
            </label>
            <input
              type="number"
              min={0}
              max={3650}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              placeholder="e.g. 30"
              className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-xs text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={savingPolicy}
              className="flex-1 rounded bg-[#0F172A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1E293B] disabled:opacity-50"
            >
              {savingPolicy ? "Saving..." : "Save Policy"}
            </button>
            <button
              type="button"
              onClick={() => void handleRetentionSweep()}
              disabled={sweeping}
              className="inline-flex items-center gap-1 rounded border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-50"
              title="Scrub plaintext from expired audit logs while keeping SHA-256 digests and ledger"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#475569]" />
              <span>{sweeping ? "Sweeping..." : "Sweep"}</span>
            </button>
          </div>
        </form>

        {policyFeedback && (
          <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 font-mono text-xs text-[#334155]">
            {policyFeedback}
          </div>
        )}
      </div>

      {/* Compliance Webhook Test */}
      <div className="rounded-md border border-[#E2E8F0] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
          <div className="flex items-center gap-2">
            <span className="font-display text-[13px] font-bold uppercase tracking-wider text-[#0F172A]">
              Outbound Compliance Webhook Alerting
            </span>
            <span className="rounded-sm bg-[#FFFBEB] border border-[#B45309]/20 px-2 py-0.5 font-mono text-[11px] text-[#92400E]">
              Real-time Invariant Dispatch
            </span>
          </div>
          <span className="font-mono text-xs text-[#64748B]">Slack / Teams / SIEM</span>
        </div>

        <p className="text-[13px] text-[#475569] leading-relaxed">
          When an audit results in <span className="text-[#B91C1C] font-mono font-bold">ABSTAIN</span>, MNB Veritas dispatches an asynchronous compliance incident payload.
        </p>

        <form onSubmit={handleTestWebhook} className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            type="url"
            required
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://hooks.slack.com/services/... or https://your-domain.com/webhook"
            className="flex-1 rounded border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-xs text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0369A1] focus:outline-none"
          />
          <button
            type="submit"
            disabled={testingWebhook || !webhookUrl.trim()}
            className="rounded border border-[#CBD5E1] bg-white px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-50"
          >
            {testingWebhook ? "Sending..." : "Test Ping"}
          </button>
        </form>

        {webhookResult && (
          <div
            className={`rounded p-3 font-mono text-xs border flex items-center gap-2 ${
              webhookResult.success
                ? "bg-[#ECFDF5] border-[#047857]/30 text-[#065F46]"
                : "bg-[#FEF2F2] border-[#B91C1C]/30 text-[#991B1B]"
            }`}
          >
            {webhookResult.success ? (
              <CheckCircle2 className="h-4 w-4 text-[#047857] shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 text-[#B91C1C] shrink-0" />
            )}
            <span>{webhookResult.message}</span>
          </div>
        )}
      </div>
    </div>
  );
}
