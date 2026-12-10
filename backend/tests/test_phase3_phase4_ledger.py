from __future__ import annotations

import asyncio
import json
import sys
import uuid
from collections.abc import AsyncGenerator
from datetime import date
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives import serialization
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.api.routes import get_db_session, get_veritas_router, router as veritas_router
from app.core.config import get_settings
from app.models.db import Base, VeritasLedgerEntry, VeritasSource
from app.models.schemas import Lab
from app.services.audit_chain import write_audit_log
from app.services.merkle_ledger import (
    compute_inclusion_proof,
    compute_merkle_root,
    rfc9162_leaf_hash,
    verify_inclusion_proof,
)
from app.services.signing import (
    b64url_encode,
    derive_key_id,
    get_public_key_info,
    sign_proof_receipt,
    verify_canonical_signature,
    verify_proof_receipt,
)
from tests.mocks import MockProvider
from veritas_engine import VeritasRouter


# =====================================================================
# Phase 3: Ed25519 Key Formats, Signing & Tamper Detection
# =====================================================================

def test_ed25519_key_formats_and_receipt_signing_tamper(monkeypatch: pytest.MonkeyPatch) -> None:
    priv = Ed25519PrivateKey.generate()
    raw_seed = priv.private_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PrivateFormat.Raw,
        encryption_algorithm=serialization.NoEncryption(),
    )
    raw_pub = priv.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )

    # 1. Hex format
    monkeypatch.setattr(get_settings(), "VERITAS_SIGNING_PRIVATE_KEY", raw_seed.hex())
    info_hex = get_public_key_info()
    assert info_hex["algorithm"] == "Ed25519"
    assert info_hex["key_id"] == derive_key_id(raw_pub)
    assert info_hex["key_id"].startswith("vk_") and len(info_hex["key_id"]) == 19
    assert info_hex["public_key_b64u"] == b64url_encode(raw_pub)

    # 2. PEM format
    pem = priv.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")
    monkeypatch.setattr(get_settings(), "VERITAS_SIGNING_PRIVATE_KEY", pem)
    assert get_public_key_info()["key_id"] == info_hex["key_id"]

    # 3. Sign canonical receipt & detect 1-character tamper
    receipt = sign_proof_receipt(
        audit_id="aud_test_sign",
        created_at="2026-12-03T09:25:05Z",
        query_text="Confidential query text",
        answer="MNB Research is based in Faridabad.",
        verdict="APPROVE",
        policy_applied="balanced",
        primary_model="anthropic:claude",
        auditor_model="openai:gpt",
        claim_audits=[
            {
                "claim_id": "c1",
                "claim_text": "MNB Research is based in Faridabad.",
                "claim_verdict": "supported",
                "matched_doc_id": "doc_company",
                "quote_verified": True,
            }
        ],
        record_hash="deadbeef" * 8,
        seq_index=0,
        leaf_hash="cafe" * 16,
    )
    assert "Confidential" not in json.dumps(receipt)
    assert verify_proof_receipt(receipt) is True

    tampered = dict(receipt)
    tampered["verdict"] = "ABSTAIN"
    assert verify_proof_receipt(tampered) is False


# =====================================================================
# Phase 4: RFC 9162 Leaf / Interior Hashing & Inclusion Proofs
# =====================================================================

@pytest.mark.parametrize("tree_size", [1, 2, 3, 5, 7, 8])
def test_rfc9162_merkle_inclusion_proof_across_odd_and_even_trees(tree_size: int) -> None:
    leaves = [rfc9162_leaf_hash(f"entry-{i}".encode("utf-8")) for i in range(tree_size)]
    root_hex = compute_merkle_root(leaves).hex()

    for idx in range(tree_size):
        path = compute_inclusion_proof(leaves, idx)
        assert verify_inclusion_proof(
            leaf_hash_hex=leaves[idx].hex(),
            seq_index=idx,
            tree_size=tree_size,
            audit_path_hex=[p.hex() for p in path],
            expected_root_hex=root_hex,
        )

    # Corrupt a single nibble in leaf hash and assert rejection
    bad_leaf = ("0" if leaves[0].hex()[0] != "0" else "1") + leaves[0].hex()[1:]
    assert (
        verify_inclusion_proof(
            leaf_hash_hex=bad_leaf,
            seq_index=0,
            tree_size=tree_size,
            audit_path_hex=[p.hex() for p in compute_inclusion_proof(leaves, 0)],
            expected_root_hex=root_hex,
        )
        is False
    )


# =====================================================================
# End-to-End Ledger API, Concurrent Appends, Immutable Guard & CLI
# =====================================================================

@pytest_asyncio.fixture
async def ledger_app() -> AsyncGenerator[tuple[FastAPI, async_sessionmaker[AsyncSession]], None]:
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    app = FastAPI()
    app.include_router(veritas_router)

    async def _override_db() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            yield session

    generator = MockProvider(
        Lab.ANTHROPIC,
        "claude-sonnet-test",
        json.dumps(
            {
                "draft_answer": "AuditFlow maps every control across 36 regulatory frameworks.",
                "claims": [
                    {
                        "claim_id": "c1",
                        "claim_text": "AuditFlow maps every control across 36 regulatory frameworks.",
                        "is_factual": True,
                        "verbatim_quote": "AuditFlow maps every control across 36 regulatory frameworks.",
                        "cited_doc_id": "DOC_LEDGER",
                    }
                ],
            }
        ),
    )
    auditor = MockProvider(
        Lab.OPENAI,
        "gpt-auditor-test",
        json.dumps({"supported": True, "reason": "Verified verbatim."}),
    )
    app.dependency_overrides[get_db_session] = _override_db
    app.dependency_overrides[get_veritas_router] = lambda: VeritasRouter(
        {Lab.ANTHROPIC: generator, Lab.OPENAI: auditor}
    )

    async with session_factory() as db:
        db.add(
            VeritasSource(
                doc_id="DOC_LEDGER",
                title="Ledger Test Source",
                text="AuditFlow maps every control across 36 regulatory frameworks.",
                valid_from=date(2024, 1, 1),
                is_primary=True,
                is_active=True,
                authority_tier="statutory",
            )
        )
        await db.commit()

    yield app, session_factory
    await engine.dispose()


@pytest.mark.asyncio
async def test_phase3_phase4_api_endpoints_immutable_mode_and_cli(
    ledger_app: tuple[FastAPI, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    app, _ = ledger_app
    transport = httpx.ASGITransport(app=app)
    headers = {"X-Veritas-Key": get_settings().VERITAS_API_KEY}

    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", headers=headers) as client:
        # 1. Verify default immutable mode is active
        assert get_settings().LEDGER_IMMUTABLE_MODE is True

        # 2. Public signing key endpoint
        pub_res = await client.get("/v1/keys/public")
        assert pub_res.status_code == 200
        pub_data = pub_res.json()
        assert pub_data["algorithm"] == "Ed25519"
        assert pub_data["key_id"].startswith("vk_")

        # 3. Execute 3 verifications so tree has non-power-of-two size (3)
        audit_ids = []
        for i in range(3):
            res = await client.post(
                "/v1/verify",
                json={"query": f"Verify AuditFlow framework coverage run {i}", "policy": "strict"},
            )
            assert res.status_code == 200
            audit_ids.append(res.json()["audit_id"])

        # 4. Fetch Proof Receipt & verify Ed25519 signature
        r_res = await client.get(f"/v1/audits/{audit_ids[1]}/receipt")
        assert r_res.status_code == 200
        receipt = r_res.json()
        assert receipt["key_id"] == pub_data["key_id"]
        assert receipt["seq_index"] == 1
        assert verify_proof_receipt(receipt, pub_data["public_key_b64u"]) is True

        # 5. Fetch Latest Signed Snapshot & verify signature
        snap_res = await client.get("/v1/ledger/snapshot/latest")
        assert snap_res.status_code == 200
        snap = snap_res.json()
        assert snap["tree_size"] == 3
        assert snap["snapshot_id"].startswith("vl_000003_")

        # 6. Fetch RFC 9162 Inclusion Proof for middle entry (seq_index=1)
        proof_res = await client.get(f"/v1/ledger/proof/{audit_ids[1]}")
        assert proof_res.status_code == 200
        proof = proof_res.json()
        assert proof["verified_locally"] is True
        assert proof["root_hash"] == snap["root_hash"]
        assert verify_inclusion_proof(
            leaf_hash_hex=proof["leaf_hash"],
            seq_index=proof["seq_index"],
            tree_size=proof["tree_size"],
            audit_path_hex=proof["audit_path"],
            expected_root_hex=proof["root_hash"],
        )

        # 7. Immutable mode must block audit deletion (403 Forbidden)
        del_one = await client.delete(f"/v1/audits/{audit_ids[0]}")
        assert del_one.status_code == 403
        del_all = await client.delete("/v1/audits")
        assert del_all.status_code == 403

        # 8. CLI offline receipt verifier check
        client_pkg_dir = Path(__file__).resolve().parents[2] / "client"
        if str(client_pkg_dir) not in sys.path:
            sys.path.insert(0, str(client_pkg_dir))
        from veritas.cli import verify_receipt_offline

        receipt_path = tmp_path / "receipt.json"
        receipt_path.write_text(json.dumps(receipt, indent=2), encoding="utf-8")
        answer_path = tmp_path / "answer.txt"
        answer_path.write_text(
            "AuditFlow maps every control across 36 regulatory frameworks.", encoding="utf-8"
        )

        ok, details = verify_receipt_offline(
            receipt_path, pubkey_b64u=pub_data["public_key_b64u"], answer_file=answer_path
        )
        assert ok is True, details

        # Tampered answer file fails CLI check
        bad_answer = tmp_path / "bad_answer.txt"
        bad_answer.write_text("Tampered answer text", encoding="utf-8")
        bad_ok, _ = verify_receipt_offline(
            receipt_path, pubkey_b64u=pub_data["public_key_b64u"], answer_file=bad_answer
        )
        assert bad_ok is False


@pytest.mark.asyncio
async def test_concurrent_ledger_appends_have_unique_monotonic_seq_index(
    ledger_app: tuple[FastAPI, async_sessionmaker[AsyncSession]],
) -> None:
    _, session_factory = ledger_app

    async def _append(idx: int) -> None:
        async with session_factory() as db:
            await write_audit_log(
                db=db,
                audit_id=f"aud_conc_{idx:03d}_{uuid.uuid4().hex[:6]}",
                query_text=f"Concurrent ledger append query {idx}",
                verdict="APPROVE",
                answer=f"Verified output {idx}",
                policy_applied="strict",
                primary_model="anthropic:claude-test",
                auditor_model="openai:gpt-test",
                failover_triggered=False,
                latency_ms=42,
                estimated_cost_usd=0.001,
                claim_audits=[{"claim_id": f"c_{idx}", "quote_verified": True, "claim_verdict": "supported"}],
                warnings=[],
            )

    await asyncio.gather(*[_append(i) for i in range(8)])

    async with session_factory() as db:
        entries = (
            await db.execute(select(VeritasLedgerEntry).order_by(VeritasLedgerEntry.seq_index.asc()))
        ).scalars().all()
        assert [e.seq_index for e in entries] == list(range(8))
        root_hex = compute_merkle_root([bytes.fromhex(e.leaf_hash) for e in entries]).hex()
        assert len(root_hex) == 64
