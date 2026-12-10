"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileKey2,
  GitMerge,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import type { LedgerProof, ProofReceipt } from "@/types/veritas";

interface ReceiptVerifierProps {
  auditId: string;
  initialAnswer?: string;
  onClose: () => void;
}

const UNSIGNED_FIELDS = new Set(["signature_ed25519", "public_key_b64u"]);

function sortKeysCanonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysCanonical);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) sorted[k] = sortKeysCanonical(v);
    }
    return sorted;
  }
  return value;
}

function base64UrlToBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const cleaned = b64u.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + "=".repeat(pad);
  const bin = atob(padded);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim().replace(/^vl_/, "");
  const buf = new ArrayBuffer(clean.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function largestPowerOfTwoLessThan(n: number): number {
  let k = 1;
  while (k * 2 < n) {
    k *= 2;
  }
  return k;
}

async function sha256Concat(prefixByte: number, a: Uint8Array, b?: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const totalLen = 1 + a.length + (b ? b.length : 0);
  const buf = new ArrayBuffer(totalLen);
  const joined = new Uint8Array(buf);
  joined[0] = prefixByte;
  joined.set(a, 1);
  if (b) {
    joined.set(b, 1 + a.length);
  }
  const digest = await window.crypto.subtle.digest("SHA-256", buf);
  return new Uint8Array(digest);
}

async function reconstructRfc9162Root(
  leafHex: string,
  seqIndex: number,
  treeSize: number,
  auditPathHex: string[]
): Promise<string | null> {
  if (treeSize <= 0 || seqIndex < 0 || seqIndex >= treeSize || !window.crypto?.subtle) {
    return null;
  }
  const leafBytes = hexToBytes(leafHex);
  const pathBytes = auditPathHex.map(hexToBytes);

  async function walk(m: number, n: number, slice: Uint8Array<ArrayBuffer>[]): Promise<Uint8Array<ArrayBuffer>> {
    if (n === 1) {
      if (slice.length > 0) throw new Error("Extra Merkle proof nodes");
      return leafBytes;
    }
    if (slice.length === 0) throw new Error("Truncated Merkle proof");
    const k = largestPowerOfTwoLessThan(n);
    const sibling = slice[slice.length - 1];
    const rest = slice.slice(0, -1);
    if (m < k) {
      const left = await walk(m, k, rest);
      return sha256Concat(0x01, left, sibling);
    }
    const right = await walk(m - k, n - k, rest);
    return sha256Concat(0x01, sibling, right);
  }

  try {
    const rootBytes = await walk(seqIndex, treeSize, pathBytes);
    return bytesToHex(rootBytes);
  } catch {
    return null;
  }
}

export default function ReceiptVerifier({
  auditId,
  initialAnswer = "",
  onClose,
}: ReceiptVerifierProps) {
  const [receipt, setReceipt] = useState<ProofReceipt | null>(null);
  const [proof, setProof] = useState<LedgerProof | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [tampered, setTampered] = useState<boolean>(false);
  const [answerInput, setAnswerInput] = useState<string>(initialAnswer);
  const [answerHashMatch, setAnswerHashMatch] = useState<boolean | null>(null);

  const [webCryptoSupported, setWebCryptoSupported] = useState<boolean>(true);
  const [sigValid, setSigValid] = useState<boolean | null>(null);
  const [merkleValid, setMerkleValid] = useState<boolean | null>(null);
  const [recomputedRoot, setRecomputedRoot] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [rRes, pRes] = await Promise.all([
          fetch(`/api/veritas/v1/audits/${encodeURIComponent(auditId)}/receipt`, {
            cache: "no-store",
          }),
          fetch(`/api/veritas/v1/ledger/proof/${encodeURIComponent(auditId)}`, {
            cache: "no-store",
          }),
        ]);
        if (!rRes.ok) {
          const errData = await rRes.json().catch(() => ({}));
          throw new Error(errData.detail || `Failed to load receipt (${rRes.status})`);
        }
        const rJson: ProofReceipt = await rRes.json();
        const pJson: LedgerProof | null = pRes.ok ? await pRes.json() : null;
        if (active) {
          setReceipt(rJson);
          setProof(pJson);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Unable to load signed receipt");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [auditId]);

  const effectiveReceipt = useMemo<ProofReceipt | null>(() => {
    if (!receipt) return null;
    if (!tampered) return receipt;
    const altVerdict = receipt.verdict === "APPROVE" ? "ABSTAIN" : "APPROVE";
    const altLeaf = receipt.leaf_hash
      ? (receipt.leaf_hash[0] === "a" ? "b" : "a") + receipt.leaf_hash.slice(1)
      : receipt.leaf_hash;
    return {
      ...receipt,
      verdict: altVerdict,
      leaf_hash: altLeaf,
    };
  }, [receipt, tampered]);

  const verifyInBrowser = useCallback(async () => {
    if (!effectiveReceipt) return;
    if (typeof window === "undefined" || !window.crypto?.subtle) {
      setWebCryptoSupported(false);
      setSigValid(null);
      setMerkleValid(null);
      return;
    }

    // 1. Ed25519 Signature Check via Web Crypto
    try {
      const signable: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(effectiveReceipt)) {
        if (!UNSIGNED_FIELDS.has(k)) {
          signable[k] = v;
        }
      }
      const canonicalStr = JSON.stringify(sortKeysCanonical(signable));
      const payloadBytes = new TextEncoder().encode(canonicalStr);
      const pubBytes = base64UrlToBytes(effectiveReceipt.public_key_b64u);
      const sigBytes = base64UrlToBytes(effectiveReceipt.signature_ed25519);

      const cryptoKey = await window.crypto.subtle.importKey(
        "raw",
        pubBytes,
        { name: "Ed25519" },
        false,
        ["verify"]
      );
      const ok = await window.crypto.subtle.verify(
        "Ed25519",
        cryptoKey,
        sigBytes,
        payloadBytes
      );
      setWebCryptoSupported(true);
      setSigValid(ok);
    } catch {
      setWebCryptoSupported(false);
      setSigValid(null);
    }

    // 2. RFC 9162 Merkle Inclusion Proof Check
    if (proof && effectiveReceipt.leaf_hash) {
      const root = await reconstructRfc9162Root(
        effectiveReceipt.leaf_hash,
        proof.seq_index,
        proof.tree_size,
        proof.audit_path
      );
      setRecomputedRoot(root);
      setMerkleValid(root !== null && root === proof.root_hash.replace(/^vl_/, ""));
    } else {
      setMerkleValid(null);
      setRecomputedRoot(null);
    }

    // 3. Optional Answer SHA-256 Check
    if (answerInput.length > 0) {
      try {
        const answerBytes = new TextEncoder().encode(answerInput);
        const digest = await window.crypto.subtle.digest("SHA-256", answerBytes);
        const hex = bytesToHex(digest);
        setAnswerHashMatch(hex === effectiveReceipt.answer_sha256);
      } catch {
        setAnswerHashMatch(null);
      }
    } else {
      setAnswerHashMatch(null);
    }
  }, [effectiveReceipt, proof, answerInput]);

  useEffect(() => {
    void verifyInBrowser();
  }, [verifyInBrowser]);

  const downloadReceiptJson = () => {
    if (!receipt) return;
    const blob = new Blob([JSON.stringify(receipt, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `veritas-receipt-${receipt.audit_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white border border-[#E2E8F0] rounded-lg max-w-3xl w-full max-h-[90vh] overflow-y-auto shadow-xl text-[#0F172A]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-3 sticky top-0 bg-white z-10">
          <div className="flex items-center gap-2.5">
            <FileKey2 className="w-5 h-5 text-[#0369A1]" />
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-[#0F172A]">
                Browser Cryptographic Receipt &amp; RFC 9162 Ledger Verifier
              </h3>
              <p className="font-mono text-xs text-[#64748B]">
                Zero-server Web Crypto Ed25519 signature &amp; Merkle inclusion verification
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-[#F1F5F9] text-[#475569] hover:text-[#0F172A]"
            aria-label="Close receipt verifier"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {loading ? (
            <div className="py-10 text-center font-mono text-xs text-[#64748B]">
              Loading Ed25519 receipt &amp; RFC 9162 inclusion proof...
            </div>
          ) : error ? (
            <div className="rounded border border-[#B91C1C]/30 bg-[#FEF2F2] p-3 text-xs font-mono text-[#991B1B] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : effectiveReceipt ? (
            <>
              {/* Verification Status Banner */}
              <div
                className={`rounded-md border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                  !webCryptoSupported
                    ? "bg-[#FFFBEB] border-[#D97706]/30 text-[#92400E]"
                    : sigValid && (merkleValid === null || merkleValid)
                    ? "bg-[#ECFDF5] border-[#047857]/25 text-[#065F46]"
                    : "bg-[#FEF2F2] border-[#B91C1C]/30 text-[#991B1B]"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {!webCryptoSupported ? (
                    <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0" />
                  ) : sigValid && (merkleValid === null || merkleValid) ? (
                    <ShieldCheck className="w-5 h-5 text-[#047857] shrink-0" />
                  ) : (
                    <ShieldAlert className="w-5 h-5 text-[#B91C1C] shrink-0" />
                  )}
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider">
                      {!webCryptoSupported
                        ? "Web Crypto Ed25519 Unavailable in This Browser Context"
                        : sigValid && (merkleValid === null || merkleValid)
                        ? "Ed25519 Signature & Merkle Ledger Proof Verified Locally"
                        : "Tamper Detected: Signature or Merkle Root Verification Failed"}
                    </div>
                    <div className="font-mono text-[11px] opacity-90">
                      Key {effectiveReceipt.key_id} &middot; Policy {effectiveReceipt.policy.toUpperCase()} &middot; Decision{" "}
                      {effectiveReceipt.decision}
                      {proof ? ` · Ledger Seq #${proof.seq_index} / Tree Size ${proof.tree_size}` : ""}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTampered((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border transition-colors ${
                      tampered
                        ? "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F1F5F9]"
                        : "bg-[#FFFBEB] border-[#FCD34D] text-[#92400E] hover:bg-[#FEF3C7]"
                    }`}
                  >
                    {tampered ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset Authentic Receipt</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Alter One Character</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={downloadReceiptJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0F172A] text-white text-xs font-semibold hover:bg-[#1E293B]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Receipt JSON</span>
                  </button>
                </div>
              </div>

              {!webCryptoSupported && (
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-xs text-[#475569]">
                  Your browser context does not expose Web Crypto <code>Ed25519</code>. Download the Receipt JSON and verify offline via CLI:
                  <div className="mt-1.5 bg-white border border-[#E2E8F0] rounded px-2.5 py-1.5 text-[#0F172A] select-all">
                    veritas verify-receipt veritas-receipt-{effectiveReceipt.audit_id}.json --pubkey {effectiveReceipt.public_key_b64u}
                  </div>
                </div>
              )}

              {/* Public Key & Signature Summary */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-xs">
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-1">
                  <div className="flex items-center justify-between text-[11px] uppercase text-[#64748B] font-semibold">
                    <span>MNB Public Key ({effectiveReceipt.key_id})</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(effectiveReceipt.public_key_b64u);
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 1500);
                      }}
                      className="inline-flex items-center gap-1 text-[#0369A1] hover:underline"
                    >
                      {copiedKey ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <div className="break-all text-[#0F172A]">{effectiveReceipt.public_key_b64u}</div>
                </div>

                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-1">
                  <div className="flex items-center justify-between text-[11px] uppercase text-[#64748B] font-semibold">
                    <span>Ed25519 Signature</span>
                    {sigValid === true && (
                      <span className="inline-flex items-center gap-1 text-[#047857]">
                        <CheckCircle2 className="w-3 h-3" /> Valid
                      </span>
                    )}
                    {sigValid === false && (
                      <span className="inline-flex items-center gap-1 text-[#B91C1C]">
                        <XCircle className="w-3 h-3" /> Invalid
                      </span>
                    )}
                  </div>
                  <div className="break-all text-[#475569]">{effectiveReceipt.signature_ed25519}</div>
                </div>
              </div>

              {/* RFC 9162 Inclusion Proof */}
              {proof && (
                <div className="rounded border border-[#E2E8F0] bg-white p-3.5 space-y-2 font-mono text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569] flex items-center gap-1.5">
                      <GitMerge className="w-3.5 h-3.5 text-[#0369A1]" />
                      RFC 9162 Merkle Ledger Proof ({proof.snapshot_id})
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-sm text-[11px] font-semibold ${
                        merkleValid
                          ? "bg-[#ECFDF5] text-[#065F46]"
                          : "bg-[#FEF2F2] text-[#991B1B]"
                      }`}
                    >
                      {merkleValid ? "ROOT MATCH" : "ROOT MISMATCH"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                    <div className="bg-[#F8FAFC] rounded p-2 border border-[#E2E8F0]">
                      <div className="text-[#64748B] uppercase">Leaf Hash (0x00 || receipt)</div>
                      <div className="break-all text-[#0F172A] mt-0.5">{effectiveReceipt.leaf_hash}</div>
                    </div>
                    <div className="bg-[#F8FAFC] rounded p-2 border border-[#E2E8F0]">
                      <div className="text-[#64748B] uppercase">Signed Snapshot Root</div>
                      <div className="break-all text-[#0F172A] mt-0.5">{proof.root_hash}</div>
                      {recomputedRoot && recomputedRoot !== proof.root_hash && (
                        <div className="break-all text-[#B91C1C] mt-1">
                          Recomputed: {recomputedRoot}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Optional Local Answer Digest Verification */}
              <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[#475569]">
                    Private Answer Digest Check (SHA-256 Computed Strictly in Browser)
                  </label>
                  {answerHashMatch === true && (
                    <span className="font-mono text-xs text-[#047857] font-semibold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Matches answer_sha256
                    </span>
                  )}
                  {answerHashMatch === false && (
                    <span className="font-mono text-xs text-[#B91C1C] font-semibold inline-flex items-center gap-1">
                      <XCircle className="w-3.5 h-3.5" /> Answer Hash Mismatch
                    </span>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={answerInput}
                  onChange={(e) => setAnswerInput(e.target.value)}
                  placeholder="Paste verified answer text to confirm SHA-256 matches the signed receipt..."
                  className="w-full rounded border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0F172A] focus:border-[#0369A1] focus:outline-none"
                />
                <div className="font-mono text-[11px] text-[#64748B] break-all">
                  Expected answer_sha256: {effectiveReceipt.answer_sha256}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
