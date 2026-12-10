from __future__ import annotations

import base64
import hashlib
import json
import logging
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from app.core.config import get_settings
from app.models.schemas import Verdict

logger = logging.getLogger("veritas.signing")

# Signature fields excluded when computing the canonical JCS byte payload
UNSIGNED_RECEIPT_FIELDS: frozenset[str] = frozenset({"signature_ed25519", "public_key_b64u"})

_ephemeral_fallback_key: Ed25519PrivateKey | None = None
_cached_key_spec: str | None = None
_cached_private_key: Ed25519PrivateKey | None = None


def b64url_encode(raw: bytes) -> str:
    """Encodes raw bytes as unpadded URL-safe Base64 (RFC 4648 Section 5)."""
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def b64url_decode(encoded: str) -> bytes:
    """Decodes padded or unpadded Base64url / Base64 strings."""
    cleaned = encoded.strip()
    padding = (-len(cleaned)) % 4
    return base64.urlsafe_b64decode(cleaned + ("=" * padding))


def canonical_json_bytes(obj: Any) -> bytes:
    """
    Deterministic JCS-compatible UTF-8 JSON encoding:
    recursively sorted keys, zero extraneous whitespace.
    """
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _parse_ed25519_private_key(spec: str) -> Ed25519PrivateKey:
    """Parses Ed25519 private key from PEM, 32/64-byte hex, or Base64url/Base64."""
    normalized = spec.strip().replace("\\n", "\n")

    if "BEGIN PRIVATE KEY" in normalized or "BEGIN EC PRIVATE KEY" in normalized:
        loaded = serialization.load_pem_private_key(normalized.encode("utf-8"), password=None)
        if not isinstance(loaded, Ed25519PrivateKey):
            raise ValueError("PEM key is not an Ed25519 private key")
        return loaded

    # Try hex (64 hex chars = 32-byte seed, 128 hex chars = 64-byte NaCl keypair)
    hex_candidate = normalized.removeprefix("0x")
    if len(hex_candidate) in (64, 128) and all(c in "0123456789abcdefABCDEF" for c in hex_candidate):
        raw = bytes.fromhex(hex_candidate)[:32]
        return Ed25519PrivateKey.from_private_bytes(raw)

    # Try base64url / base64
    raw_b64 = b64url_decode(normalized)
    if len(raw_b64) in (32, 64):
        return Ed25519PrivateKey.from_private_bytes(raw_b64[:32])

    raise ValueError(
        "Unsupported VERITAS_SIGNING_PRIVATE_KEY format; expected PEM, 32/64-byte hex, or base64url seed."
    )


def get_signing_private_key() -> Ed25519PrivateKey:
    """
    Returns the configured Ed25519 private key, or generates and caches an
    ephemeral runtime keypair if VERITAS_SIGNING_PRIVATE_KEY is unset.
    """
    global _ephemeral_fallback_key, _cached_key_spec, _cached_private_key

    configured = get_settings().VERITAS_SIGNING_PRIVATE_KEY
    spec = configured.strip() if configured and configured.strip() else None

    if spec is not None:
        if _cached_private_key is not None and _cached_key_spec == spec:
            return _cached_private_key
        key = _parse_ed25519_private_key(spec)
        _cached_key_spec = spec
        _cached_private_key = key
        return key

    if _ephemeral_fallback_key is None:
        _ephemeral_fallback_key = Ed25519PrivateKey.generate()
        logger.warning(
            "VERITAS_SIGNING_PRIVATE_KEY not configured; using ephemeral runtime Ed25519 keypair."
        )
    return _ephemeral_fallback_key


def get_public_key_bytes() -> bytes:
    """Returns raw 32-byte Ed25519 public key bytes."""
    priv = get_signing_private_key()
    return priv.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )


def derive_key_id(raw_public_key: bytes) -> str:
    """Derives deterministic public key ID formatted as vk_<16-hex-chars>."""
    return f"vk_{hashlib.sha256(raw_public_key).hexdigest()[:16]}"


def get_public_key_info() -> dict[str, str]:
    """Returns public verification metadata suitable for GET /v1/keys/public."""
    raw_pub = get_public_key_bytes()
    return {
        "key_id": derive_key_id(raw_pub),
        "algorithm": "Ed25519",
        "public_key_b64u": b64url_encode(raw_pub),
    }


def sign_canonical_object(payload: dict[str, Any]) -> str:
    """Signs canonical JSON bytes of payload using Ed25519 and returns Base64url signature."""
    priv = get_signing_private_key()
    sig = priv.sign(canonical_json_bytes(payload))
    return b64url_encode(sig)


def verify_canonical_signature(
    payload: dict[str, Any],
    signature_b64u: str,
    public_key_b64u: str | None = None,
) -> bool:
    """Verifies an Ed25519 Base64url signature against canonical JSON payload."""
    try:
        raw_pub = b64url_decode(public_key_b64u) if public_key_b64u else get_public_key_bytes()
        pub_key = Ed25519PublicKey.from_public_bytes(raw_pub)
        sig_bytes = b64url_decode(signature_b64u)
        pub_key.verify(sig_bytes, canonical_json_bytes(payload))
        return True
    except (InvalidSignature, ValueError, Exception):
        return False


def _canonical_receipt_timestamp(dt: Any) -> str:
    """Formats timestamp canonically as UTC YYYY-MM-DDTHH:MM:SSZ across DB dialects."""
    from app.services.audit_chain import canonicalize_timestamp

    ts = canonicalize_timestamp(dt)
    return f"{ts.replace(' ', 'T')}Z" if " " in ts else ts


def build_receipt_core(
    *,
    audit_id: str,
    created_at: Any,
    query_text: str | None,
    answer: str | None,
    verdict: str,
    policy_applied: str,
    primary_model: str,
    auditor_model: str | None,
    claim_audits: list[dict[str, Any]] | None,
    record_hash: str | None,
    seq_index: int | None,
    query_sha256: str | None = None,
    answer_sha256: str | None = None,
    answer_length: int | None = None,
) -> dict[str, Any]:
    """
    Builds the immutable core of a Zero-PII Proof Receipt before leaf hashing and signing.
    Supports both live plaintext and redacted/no-content rows where SHA-256 digests were precomputed.
    """
    claim_digests: list[dict[str, Any]] = []
    source_id_set: set[str] = set()

    for idx, c in enumerate(claim_audits or [], start=1):
        claim_id = str(c.get("claim_id") or f"c{idx}")
        c_text = str(c.get("claim_text") or "")
        pre_sha = c.get("claim_text_sha256")
        c_sha = str(pre_sha) if pre_sha else hashlib.sha256(c_text.encode("utf-8")).hexdigest()
        raw_verdict = c.get("claim_verdict")
        if hasattr(raw_verdict, "value"):
            c_verdict = str(raw_verdict.value)
        elif raw_verdict is not None:
            c_verdict = str(raw_verdict)
        else:
            c_verdict = "supported" if c.get("quote_verified") else "unverifiable"
        matched_doc = c.get("matched_doc_id")
        if matched_doc:
            source_id_set.add(str(matched_doc))
        claim_digests.append(
            {
                "claim_id": claim_id,
                "claim_text_sha256": c_sha,
                "claim_verdict": c_verdict,
                "matched_doc_id": matched_doc,
                "quote_verified": bool(c.get("quote_verified")),
            }
        )

    claims_digest = hashlib.sha256(canonical_json_bytes(claim_digests)).hexdigest()
    try:
        decision = Verdict(verdict.upper()).decision_label
    except Exception:
        decision = verdict.lower()

    resolved_query_sha = query_sha256 or hashlib.sha256((query_text or "").encode("utf-8")).hexdigest()
    resolved_answer_sha = answer_sha256 or hashlib.sha256((answer or "").encode("utf-8")).hexdigest()
    resolved_answer_len = answer_length if answer_length is not None else len(answer or "")

    pub_info = get_public_key_info()
    return {
        "receipt_version": "1.0",
        "audit_id": audit_id,
        "seq_index": seq_index,
        "policy": policy_applied.lower(),
        "decision": decision,
        "verdict": verdict.upper(),
        "timestamp": _canonical_receipt_timestamp(created_at),
        "query_sha256": resolved_query_sha,
        "answer_sha256": resolved_answer_sha,
        "answer_length": resolved_answer_len,
        "claims_digest": claims_digest,
        "claim_verdicts": claim_digests,
        "source_ids": sorted(source_id_set),
        "primary_model": primary_model,
        "auditor_model": auditor_model,
        "record_hash": record_hash,
        "key_id": pub_info["key_id"],
        "algorithm": "Ed25519",
    }


def compute_receipt_sha256(core_payload: dict[str, Any]) -> str:
    """Computes SHA-256 hex digest over canonical core receipt bytes."""
    return hashlib.sha256(canonical_json_bytes(core_payload)).hexdigest()


def sign_proof_receipt(
    *,
    audit_id: str,
    created_at: Any,
    query_text: str | None,
    answer: str | None,
    verdict: str,
    policy_applied: str,
    primary_model: str,
    auditor_model: str | None,
    claim_audits: list[dict[str, Any]] | None,
    record_hash: str | None,
    seq_index: int | None,
    leaf_hash: str | None,
    query_sha256: str | None = None,
    answer_sha256: str | None = None,
    answer_length: int | None = None,
) -> dict[str, Any]:
    """Builds and Ed25519-signs a full canonical Proof Receipt."""
    core = build_receipt_core(
        audit_id=audit_id,
        created_at=created_at,
        query_text=query_text,
        answer=answer,
        verdict=verdict,
        policy_applied=policy_applied,
        primary_model=primary_model,
        auditor_model=auditor_model,
        claim_audits=claim_audits,
        record_hash=record_hash,
        seq_index=seq_index,
        query_sha256=query_sha256,
        answer_sha256=answer_sha256,
        answer_length=answer_length,
    )
    receipt_sha256 = compute_receipt_sha256(core)
    signable = {
        **core,
        "leaf_hash": leaf_hash,
        "receipt_sha256": receipt_sha256,
    }
    pub_info = get_public_key_info()
    signature = sign_canonical_object(signable)
    return {
        **signable,
        "public_key_b64u": pub_info["public_key_b64u"],
        "signature_ed25519": signature,
    }


def verify_proof_receipt(receipt: dict[str, Any], public_key_b64u: str | None = None) -> bool:
    """Verifies a Proof Receipt dictionary's Ed25519 signature over canonical signed fields."""
    signature = receipt.get("signature_ed25519")
    if not isinstance(signature, str) or not signature:
        return False
    pub = public_key_b64u or receipt.get("public_key_b64u")
    signable = {k: v for k, v in receipt.items() if k not in UNSIGNED_RECEIPT_FIELDS}
    return verify_canonical_signature(signable, signature, pub)
