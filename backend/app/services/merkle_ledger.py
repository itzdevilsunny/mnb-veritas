from __future__ import annotations

import hashlib
import logging
from datetime import datetime
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db import VeritasAuditLog, VeritasLedgerEntry, VeritasLedgerSnapshot, utcnow
from app.services.signing import (
    build_receipt_core,
    canonical_json_bytes,
    compute_receipt_sha256,
    get_public_key_info,
    sign_canonical_object,
)

logger = logging.getLogger("veritas.merkle_ledger")


def rfc9162_leaf_hash(leaf_bytes: bytes) -> bytes:
    """RFC 9162 Section 2.1: MTH({d(0)}) = SHA-256(0x00 || d(0))."""
    return hashlib.sha256(b"\x00" + leaf_bytes).digest()


def rfc9162_interior_hash(left: bytes, right: bytes) -> bytes:
    """RFC 9162 Section 2.1: MTH(D[0:n]) = SHA-256(0x01 || left || right)."""
    return hashlib.sha256(b"\x01" + left + right).digest()


def _largest_power_of_two_less_than(n: int) -> int:
    """Returns k = largest power of 2 strictly less than n (n >= 2)."""
    return 1 << ((n - 1).bit_length() - 1)


def compute_merkle_root(leaf_hashes: list[bytes]) -> bytes:
    """Computes RFC 9162 Merkle Tree Hash (MTH) over a list of 32-byte leaf hashes."""
    n = len(leaf_hashes)
    if n == 0:
        return hashlib.sha256(b"").digest()
    if n == 1:
        return leaf_hashes[0]
    k = _largest_power_of_two_less_than(n)
    left = compute_merkle_root(leaf_hashes[:k])
    right = compute_merkle_root(leaf_hashes[k:])
    return rfc9162_interior_hash(left, right)


def compute_inclusion_proof(leaf_hashes: list[bytes], seq_index: int) -> list[bytes]:
    """
    RFC 9162 Section 2.1.3 PATH(m, D[0:n]): returns ordered sibling node hashes
    proving leaf seq_index is committed inside the Merkle tree of size len(leaf_hashes).
    """
    n = len(leaf_hashes)
    if seq_index < 0 or seq_index >= n:
        raise IndexError(f"seq_index {seq_index} out of bounds for tree size {n}")
    if n == 1:
        return []
    k = _largest_power_of_two_less_than(n)
    if seq_index < k:
        return compute_inclusion_proof(leaf_hashes[:k], seq_index) + [compute_merkle_root(leaf_hashes[k:])]
    return compute_inclusion_proof(leaf_hashes[k:], seq_index - k) + [compute_merkle_root(leaf_hashes[:k])]


def reconstruct_root_from_proof(
    leaf_hash: bytes,
    seq_index: int,
    tree_size: int,
    audit_path: list[bytes],
) -> bytes:
    """Reconstructs the expected Merkle root hash from a leaf, seq_index, tree_size, and RFC 9162 audit path."""
    if seq_index < 0 or seq_index >= tree_size:
        raise ValueError("Invalid seq_index for tree_size")

    def _walk(m: int, n: int, path_slice: list[bytes]) -> bytes:
        if n == 1:
            if path_slice:
                raise ValueError("Unexpected extra path nodes")
            return leaf_hash
        if not path_slice:
            raise ValueError("Inclusion proof truncated")
        k = _largest_power_of_two_less_than(n)
        sibling = path_slice[-1]
        if m < k:
            left = _walk(m, k, path_slice[:-1])
            return rfc9162_interior_hash(left, sibling)
        right = _walk(m - k, n - k, path_slice[:-1])
        return rfc9162_interior_hash(sibling, right)

    return _walk(seq_index, tree_size, list(audit_path))


def verify_inclusion_proof(
    leaf_hash_hex: str,
    seq_index: int,
    tree_size: int,
    audit_path_hex: list[str],
    expected_root_hex: str,
) -> bool:
    """Verifies an RFC 9162 inclusion proof in hex format."""
    try:
        root = reconstruct_root_from_proof(
            leaf_hash=bytes.fromhex(leaf_hash_hex),
            seq_index=seq_index,
            tree_size=tree_size,
            audit_path=[bytes.fromhex(h) for h in audit_path_hex],
        )
        return root.hex() == expected_root_hex.removeprefix("vl_")
    except Exception:
        return False


def build_snapshot_signable_payload(
    *,
    snapshot_id: str,
    tree_size: int,
    root_hash: str,
    key_id: str,
    created_at: datetime | str,
) -> dict[str, Any]:
    from app.services.signing import _canonical_receipt_timestamp

    return {
        "snapshot_id": snapshot_id,
        "tree_size": tree_size,
        "root_hash": root_hash,
        "key_id": key_id,
        "timestamp": _canonical_receipt_timestamp(created_at),
    }


async def append_ledger_entry_for_audit(
    db: AsyncSession,
    audit: VeritasAuditLog,
    *,
    org_id: str | None = None,
    project_id: str | None = None,
) -> tuple[VeritasLedgerEntry, VeritasLedgerSnapshot]:
    """
    Appends an audit record to the immutable RFC 9162 Merkle ledger and issues a new
    Ed25519-signed tree head snapshot. Caller must hold the audit/ledger serialization lock.
    """
    existing_entry = (
        await db.execute(
            select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit.audit_id)
        )
    ).scalar_one_or_none()

    if existing_entry is not None:
        latest_snap = (
            await db.execute(
                select(VeritasLedgerSnapshot).order_by(desc(VeritasLedgerSnapshot.tree_size)).limit(1)
            )
        ).scalar_one_or_none()
        if latest_snap is not None:
            return existing_entry, latest_snap

    bind = db.bind
    dialect_name = bind.dialect.name if bind else ""
    seq_stmt = select(VeritasLedgerEntry).order_by(desc(VeritasLedgerEntry.seq_index)).limit(1)
    if dialect_name == "postgresql":
        seq_stmt = seq_stmt.with_for_update()

    tail_entry = (await db.execute(seq_stmt)).scalar_one_or_none()
    seq_index = (tail_entry.seq_index + 1) if tail_entry is not None else 0

    core = build_receipt_core(
        audit_id=audit.audit_id,
        created_at=audit.created_at,
        query_text=audit.query_text,
        answer=audit.answer,
        verdict=audit.verdict,
        policy_applied=audit.policy_applied,
        primary_model=audit.primary_model,
        auditor_model=audit.auditor_model,
        claim_audits=audit.claim_audits or [],
        record_hash=audit.record_hash,
        seq_index=seq_index,
        query_sha256=getattr(audit, "query_sha256", None),
        answer_sha256=getattr(audit, "answer_sha256", None),
        answer_length=getattr(audit, "answer_length", None),
    )
    leaf_bytes = canonical_json_bytes(core)
    receipt_sha256 = compute_receipt_sha256(core)
    leaf_hash_hex = rfc9162_leaf_hash(leaf_bytes).hex()

    resolved_org = org_id or getattr(audit, "org_id", None) or "default_org"
    resolved_proj = project_id or getattr(audit, "project_id", None) or "default_project"

    if existing_entry is None:
        entry = VeritasLedgerEntry(
            org_id=resolved_org,
            project_id=resolved_proj,
            audit_id=audit.audit_id,
            seq_index=seq_index,
            leaf_hash=leaf_hash_hex,
            receipt_sha256=receipt_sha256,
            created_at=audit.created_at or utcnow(),
        )
        db.add(entry)
        await db.flush()
    else:
        entry = existing_entry

    all_rows = (
        await db.execute(
            select(VeritasLedgerEntry.leaf_hash).order_by(VeritasLedgerEntry.seq_index.asc())
        )
    ).scalars().all()
    leaf_byte_list = [bytes.fromhex(lh) for lh in all_rows]
    root_hex = compute_merkle_root(leaf_byte_list).hex()
    tree_size = len(leaf_byte_list)

    pub_info = get_public_key_info()
    snap_ts = utcnow()
    snapshot_id = f"vl_{tree_size:06d}_{root_hex[:12]}"
    signable = build_snapshot_signable_payload(
        snapshot_id=snapshot_id,
        tree_size=tree_size,
        root_hash=root_hex,
        key_id=pub_info["key_id"],
        created_at=snap_ts,
    )
    snap_sig = sign_canonical_object(signable)
    snapshot = VeritasLedgerSnapshot(
        snapshot_id=snapshot_id,
        tree_size=tree_size,
        root_hash=root_hex,
        key_id=pub_info["key_id"],
        signature_ed25519=snap_sig,
        created_at=snap_ts,
    )
    db.add(snapshot)
    await db.flush()
    return entry, snapshot


async def sync_missing_ledger_entries(db: AsyncSession) -> int:
    """Backfills any historical VeritasAuditLog rows missing from the RFC 9162 ledger."""
    existing_audit_ids = set(
        (await db.execute(select(VeritasLedgerEntry.audit_id))).scalars().all()
    )
    audits = (
        await db.execute(
            select(VeritasAuditLog).order_by(
                VeritasAuditLog.created_at.asc(), VeritasAuditLog.audit_id.asc()
            )
        )
    ).scalars().all()

    synced = 0
    for audit in audits:
        if audit.audit_id not in existing_audit_ids:
            await append_ledger_entry_for_audit(db, audit)
            synced += 1

    if synced > 0:
        await db.commit()
        logger.info("Synchronized %d historical audit records into RFC 9162 Merkle ledger.", synced)
    return synced


async def get_latest_snapshot_with_genesis(db: AsyncSession) -> VeritasLedgerSnapshot | None:
    """Returns latest persisted signed ledger snapshot, syncing missing rows if empty."""
    snap = (
        await db.execute(
            select(VeritasLedgerSnapshot).order_by(
                desc(VeritasLedgerSnapshot.tree_size), desc(VeritasLedgerSnapshot.created_at)
            ).limit(1)
        )
    ).scalar_one_or_none()
    if snap is not None:
        return snap

    synced = await sync_missing_ledger_entries(db)
    if synced > 0:
        return (
            await db.execute(
                select(VeritasLedgerSnapshot).order_by(
                    desc(VeritasLedgerSnapshot.tree_size), desc(VeritasLedgerSnapshot.created_at)
                ).limit(1)
            )
        ).scalar_one_or_none()
    return None


async def build_ledger_inclusion_proof(db: AsyncSession, audit_id: str) -> dict[str, Any] | None:
    """Computes an RFC 9162 inclusion proof for audit_id against the latest signed snapshot."""
    entry = (
        await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit_id))
    ).scalar_one_or_none()

    if entry is None:
        await sync_missing_ledger_entries(db)
        entry = (
            await db.execute(select(VeritasLedgerEntry).where(VeritasLedgerEntry.audit_id == audit_id))
        ).scalar_one_or_none()
        if entry is None:
            return None

    snap = await get_latest_snapshot_with_genesis(db)
    if snap is None:
        return None

    leaf_rows = (
        await db.execute(
            select(VeritasLedgerEntry.leaf_hash)
            .where(VeritasLedgerEntry.seq_index < snap.tree_size)
            .order_by(VeritasLedgerEntry.seq_index.asc())
        )
    ).scalars().all()
    if not leaf_rows or entry.seq_index >= len(leaf_rows):
        return None

    leaf_byte_list = [bytes.fromhex(h) for h in leaf_rows]
    proof_bytes = compute_inclusion_proof(leaf_byte_list, entry.seq_index)
    proof_hex = [p.hex() for p in proof_bytes]
    verified = verify_inclusion_proof(
        leaf_hash_hex=entry.leaf_hash,
        seq_index=entry.seq_index,
        tree_size=snap.tree_size,
        audit_path_hex=proof_hex,
        expected_root_hex=snap.root_hash,
    )

    return {
        "audit_id": audit_id,
        "seq_index": entry.seq_index,
        "tree_size": snap.tree_size,
        "leaf_hash": entry.leaf_hash,
        "receipt_sha256": entry.receipt_sha256,
        "root_hash": snap.root_hash,
        "snapshot_id": snap.snapshot_id,
        "snapshot_key_id": snap.key_id,
        "snapshot_signature_ed25519": snap.signature_ed25519,
        "audit_path": proof_hex,
        "verified_locally": verified,
    }
