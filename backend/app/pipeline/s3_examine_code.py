from __future__ import annotations

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.models.schemas import ExtractionBundle, SourceDoc

# Indian and standard scale unit multipliers
UNIT_MULTIPLIERS: dict[str, float] = {
    "lakh": 1e5,
    "lakhs": 1e5,
    "lac": 1e5,
    "lacs": 1e5,
    "crore": 1e7,
    "crores": 1e7,
    "cr": 1e7,
    "k": 1e3,
    "thousand": 1e3,
    "m": 1e6,
    "million": 1e6,
    "b": 1e9,
    "billion": 1e9,
}

NUMBER_UNIT_PATTERN = re.compile(
    r"(?:₹|rs\.?|inr|\$)?\s*(\d+(?:,\d+)*(?:\.\d+)?)\s*(%|per\s*cent|percent|pct\.?|crores?|cr\.?|lakhs?|lacs?|lakh|million|billion|thousand|k|m|b)?",
    re.IGNORECASE,
)

# Pattern matching FY representations:
# 1) FY 2025-26, FY 2025/2026, financial year 2025-26
# 2) FY26, FY 26, FY 2026
# 3) Standalone 2025-26, 2024-25
FY_PATTERN = re.compile(
    r"\b(?:fy|f\.y\.|financial\s*year)\s*[-:]?\s*(20\d{2})[-/](\d{2,4})\b"
    r"|\b(?:fy|f\.y\.|financial\s*year)\s*[-:]?\s*(?:20)?(\d{2})\b"
    r"|\b(20\d{2})[-/](20\d{2}|\d{2})\b",
    re.IGNORECASE,
)


def normalize_text(text: str) -> str:
    """Collapses whitespace, normalizes Unicode quotes and hyphens for exact matching."""
    cleaned = (
        text.replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2013", "-")
        .replace("\u2014", "-")
    )
    return re.sub(r"\s+", " ", cleaned).strip().lower()


def verify_verbatim_quote(quote: str | None, source_text: str) -> bool:
    """
    Invariant 1: No Paraphrase Proof.
    Quote must be an exact substring of the cited source text after normalization.
    Tolerates optional terminal punctuation differences (. , ; :).
    """
    if not quote or not quote.strip():
        return False
    norm_quote = normalize_text(quote)
    norm_source = normalize_text(source_text)
    if norm_quote in norm_source:
        return True
    clean_quote = norm_quote.rstrip(".,;:")
    if clean_quote and clean_quote in norm_source:
        return True
    return False


def extract_fy_tokens(text: str) -> set[str]:
    """
    Normalizes financial years like 'FY 2025-26', 'FY26', or '2025-26' into canonical base start years.
    For example:
      - 'FY 2025-26' -> start year '2025'
      - '2024-25'    -> start year '2024'
      - 'FY26'       -> ending in 2026, start year '2025'
    """
    canonical_start_years: set[str] = set()

    for m in FY_PATTERN.finditer(text):
        g1, g2 = m.group(1), m.group(2)  # (20\d{2})[-/](\d{2,4})
        g3 = m.group(3)                  # single year: (\d{2})
        g4, g5 = m.group(4), m.group(5)  # standalone (20\d{2})[-/](\d{2,4})

        if g1:
            canonical_start_years.add(g1)
        elif g4:
            canonical_start_years.add(g4)
        elif g3:
            # Single FY like FY26: end year is 2026, start year is 2025
            end_yr = int(g3)
            start_yr = 2000 + end_yr - 1
            canonical_start_years.add(str(start_yr))

    return canonical_start_years


CITATION_TAG_PATTERN = re.compile(r"\s*\[\d+\]|\s*\[not verified\]", re.IGNORECASE)


def strip_annotation_tags(text: str) -> str:
    """Removes inline revision markers ([1], [not verified]) before quote or number matching."""
    return CITATION_TAG_PATTERN.sub("", text or "").strip()


def mask_fy_tokens(text: str) -> str:
    """Replaces FY tokens and inline revision citation tags so they don't pollute financial quantities."""
    return FY_PATTERN.sub(" [FY_MASKED] ", strip_annotation_tags(text))


def extract_scaled_quantities(text: str) -> list[tuple[float, str]]:
    """Extracts numeric values normalized to base units (e.g. ₹2.5 crore -> 25,000,000, 6.50 per cent -> 6.5%)."""
    results: list[tuple[float, str]] = []
    for match in NUMBER_UNIT_PATTERN.finditer(text):
        raw_num, raw_unit = match.group(1), (match.group(2) or "").lower().strip()
        try:
            val = float(raw_num.replace(",", ""))
        except ValueError:
            continue

        clean_unit = re.sub(r"\s+", "", raw_unit).rstrip(".")
        if clean_unit in {"%", "percent", "pct"}:
            results.append((val, "percent"))
        elif clean_unit in UNIT_MULTIPLIERS:
            results.append((val * UNIT_MULTIPLIERS[clean_unit], "base_number"))
        else:
            results.append((val, "raw_number"))
    return results


def extract_period_tokens(text: str) -> set[str]:
    """
    Extracts normalized period identifiers from text:
      - Financial years ('fy:2024', 'fy:2025') via extract_fy_tokens
      - Quarter + year ('q1:2025', etc.)
      - Standalone 4-digit years not already captured inside FY tokens ('yr:2025')
    """
    periods: set[str] = {f"fy:{fy}" for fy in extract_fy_tokens(text)}
    for q_match in re.finditer(r"\b(q[1-4])\s*[-/]?\s*(?:fy\s*)?(20\d{2})\b", text, re.IGNORECASE):
        periods.add(f"{q_match.group(1).lower()}:{q_match.group(2)}")
    masked_fy = FY_PATTERN.sub(" ", text)
    for yr_match in re.finditer(r"\b(?:in|for|of|during|year|fy)\s+(20\d{2})\b", masked_fy, re.IGNORECASE):
        periods.add(f"yr:{yr_match.group(1)}")
    return periods


CLAUSE_SPLIT_PATTERN = re.compile(
    r"(?<!\d),(?!\d)|;|\b(?:while|whereas|and|but|up from|down from|compared to|compared with|versus)\b",
    re.IGNORECASE,
)


def split_into_clauses(text: str) -> list[str]:
    """Splits a sentence into comparison/clause spans without splitting formatted numbers (e.g. 4,85,000)."""
    parts = [p.strip() for p in CLAUSE_SPLIT_PATTERN.split(text or "") if p and p.strip()]
    return parts or ([text.strip()] if text and text.strip() else [])


def _quantities_match(v1: float, v2: float) -> bool:
    return abs(v1 - v2) <= 1e-5 * max(1.0, abs(v2))


def check_numeric_and_fy_consistency(
    claim_text: str, quote_text: str
) -> tuple[bool, bool, list[str]]:
    """
    Invariant 2: Code Outvotes Models on Numbers & Dates.
    Deterministic Python validation for quantities, percentages, financial years,
    and clause-level (figure, period) tuple bindings.
    Returns: (numeric_mismatch, fy_mismatch, reasons)
    """
    reasons: list[str] = []
    numeric_mismatch = False
    fy_mismatch = False

    # Financial Year consistency (claim FYs must be present in quote FYs)
    claim_fy = extract_fy_tokens(claim_text)
    quote_fy = extract_fy_tokens(quote_text)
    if claim_fy and quote_fy and not (claim_fy <= quote_fy):
        fy_mismatch = True
        reasons.append(
            f"FY mismatch: claim references {sorted(claim_fy)}, source quote has {sorted(quote_fy)}"
        )
    elif claim_fy and not quote_fy:
        fy_mismatch = True
        reasons.append(
            f"FY mismatch: claim asserts financial year {sorted(claim_fy)} but source quote contains no financial year reference"
        )

    # Mask FY before extracting financial numbers so year digits don't create false numeric mismatches
    claim_clean = mask_fy_tokens(claim_text)
    quote_clean = mask_fy_tokens(quote_text)

    claim_quants = extract_scaled_quantities(claim_clean)
    quote_quants = extract_scaled_quantities(quote_clean)

    # Compare percentages
    claim_pcts = [v for v, u in claim_quants if u == "percent"]
    quote_pcts = {v for v, u in quote_quants if u == "percent"}
    if claim_pcts and not quote_pcts:
        numeric_mismatch = True
        reasons.append(
            f"Percentage mismatch: claim asserts percentage(s) {claim_pcts} but source quote contains no percentages"
        )
    else:
        for pct in claim_pcts:
            if pct not in quote_pcts:
                numeric_mismatch = True
                reasons.append(f"Percentage mismatch: {pct}% not found in source quote")

    # Compare scaled financial numbers (e.g. ₹2.5 crore vs 250 lakh)
    claim_vals = [v for v, u in claim_quants if u in {"base_number", "raw_number"}]
    quote_vals = [v for v, u in quote_quants if u in {"base_number", "raw_number"}]

    if claim_vals and not quote_vals:
        numeric_mismatch = True
        reasons.append(
            f"Numeric mismatch: claim asserts quantitative figure(s) {[round(x, 2) for x in claim_vals]} but source quote contains no quantities"
        )
    elif quote_vals:
        for c_val in claim_vals:
            matched = any(_quantities_match(c_val, q_val) for q_val in quote_vals)
            if not matched:
                numeric_mismatch = True
                # Detect scale error ratio (e.g., 100x mismatch: ₹3 lakh vs ₹3 crore)
                scale_notes = []
                for q_val in quote_vals:
                    if q_val > 0 and c_val > 0:
                        ratio = max(q_val / c_val, c_val / q_val)
                        if abs(ratio - 100) < 1.0:
                            scale_notes.append("100x scale error (lakh vs crore mismatch)")
                        elif abs(ratio - 10) < 0.1:
                            scale_notes.append("10x scale error")
                        elif abs(ratio - 1000) < 5.0:
                            scale_notes.append("1000x scale error")
                scale_str = f" ({'; '.join(scale_notes)})" if scale_notes else ""
                reasons.append(
                    f"Numeric value mismatch: {c_val:g} does not match source quantities {[round(x, 2) for x in quote_vals]}{scale_str}"
                )

    # Phase 1B: Clause-level (figure, period) tuple binding
    # Prevents a figure bound to one period in the source (e.g., 450B in FY2024)
    # from validating the same figure attributed to a different period (FY2025) in the claim.
    claim_clauses = split_into_clauses(claim_text)
    quote_clauses = split_into_clauses(quote_text)
    quote_bindings: list[tuple[list[tuple[float, str]], set[str]]] = []
    for qc in quote_clauses:
        qc_quants = extract_scaled_quantities(mask_fy_tokens(qc))
        qc_periods = extract_period_tokens(qc)
        if qc_quants:
            quote_bindings.append((qc_quants, qc_periods))

    if quote_bindings:
        for cc in claim_clauses:
            cc_periods = extract_period_tokens(cc) or extract_period_tokens(claim_text)
            if not cc_periods:
                continue
            cc_quants = extract_scaled_quantities(mask_fy_tokens(cc))
            for c_val, c_kind in cc_quants:
                # Find every quote clause containing this exact quantity (matching kind or compatible numeric)
                matching_q_clauses = [
                    q_periods
                    for q_quants, q_periods in quote_bindings
                    if any(
                        _quantities_match(c_val, qv)
                        and (c_kind == qk or {c_kind, qk} <= {"base_number", "raw_number"})
                        for qv, qk in q_quants
                    )
                ]
                if not matching_q_clauses:
                    continue
                # Valid if any matching quote clause has compatible period or carries no conflicting period
                has_compatible = any(
                    (not qp) or bool(cc_periods & qp)
                    for qp in matching_q_clauses
                )
                if not has_compatible:
                    other_periods = sorted({p for qp in matching_q_clauses for p in qp})
                    fy_mismatch = True
                    # Also flag numeric_mismatch when the source DOES state a different value for cc_periods
                    same_period_different_val = any(
                        bool(cc_periods & q_periods)
                        and any(
                            not _quantities_match(c_val, qv)
                            and (c_kind == qk or {c_kind, qk} <= {"base_number", "raw_number"})
                            for qv, qk in q_quants
                        )
                        for q_quants, q_periods in quote_bindings
                    )
                    if same_period_different_val:
                        numeric_mismatch = True
                    reasons.append(
                        f"Clause period-figure binding mismatch: figure {c_val:g} is bound to {sorted(cc_periods)} in claim, "
                        f"but source binds {c_val:g} to {other_periods}"
                    )

    return numeric_mismatch, fy_mismatch, reasons


_QUESTION_PREFIXES = (
    "what ", "which ", "when ", "where ", "who ", "whom ", "whose ", "why ", "how ",
    "explain ", "list ", "describe ", "summarize ", "compare ", "tell me ",
)
_OPINION_MARKERS = (
    "in my opinion", "in our opinion", "we believe", "i believe", "i think",
    "we recommend", "should consider", "probably", "might be better", "looks promising",
)
_CRITICAL_MARKERS = (
    "statutory", "compliance", "regulation", "sebi", "rbi", "tax", "penalty",
    "capital adequacy", "liquid cushion", "mandatory", "law", "legal", "safety",
)


def deterministic_rule_based_extract(
    query: str, candidate_docs: list["SourceDoc"]
) -> "ExtractionBundle":
    """
    Phase 1C: Deterministic rule-based statement extractor & matcher when no LLM is available.
    Segments declarative factual statements from the input text, isolates opinion/non-factual
    statements, and binds each factual statement to the strongest verbatim sentence/span in
    candidate_docs without invoking any language model.
    """
    from app.models.schemas import ExtractedClaim, ExtractionBundle

    cleaned_query = (query or "").strip()
    if not cleaned_query:
        return ExtractionBundle(draft_answer="No answer possible", claims=[])

    raw_sentences = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9₹$(\"'])", cleaned_query)
    sentences = [s.strip() for s in raw_sentences if s and s.strip()]

    # Pre-split candidate document sentences for verbatim span extraction
    doc_sentences: list[tuple["SourceDoc", str, set[str], list[float], set[str]]] = []
    for doc in candidate_docs:
        parts = re.split(r"(?<=[.!?])\s+|\n+", doc.text or "")
        for part in parts:
            span = part.strip()
            if len(span) < 12:
                continue
            tokens = {t for t in re.findall(r"[a-z0-9]{3,}", span.lower())}
            vals = [v for v, _ in extract_scaled_quantities(mask_fy_tokens(span))]
            periods = extract_period_tokens(span)
            doc_sentences.append((doc, span, tokens, vals, periods))

    claims: list[ExtractedClaim] = []
    kept_sentences: list[str] = []

    for idx, sent in enumerate(sentences, start=1):
        lower = sent.lower().strip()
        # Pure interrogative queries without declarative claims cannot invent facts offline
        if sent.endswith("?") or lower.startswith(_QUESTION_PREFIXES):
            continue

        is_opinion = any(marker in lower for marker in _OPINION_MARKERS)
        is_critical = any(marker in lower for marker in _CRITICAL_MARKERS)
        if is_opinion:
            claims.append(
                ExtractedClaim(
                    claim_id=f"c{idx}",
                    claim_text=sent,
                    is_factual=False,
                    is_critical=False,
                    cited_doc_id=None,
                    verbatim_quote=None,
                )
            )
            kept_sentences.append(sent)
            continue

        claim_tokens = {t for t in re.findall(r"[a-z0-9]{3,}", strip_annotation_tags(lower))}
        claim_vals = [v for v, _ in extract_scaled_quantities(mask_fy_tokens(sent))]
        claim_periods = extract_period_tokens(sent)
        norm_sent = normalize_text(strip_annotation_tags(sent)).rstrip(".,;:")

        best_doc_id: str | None = None
        best_quote: str | None = None
        best_score = 0.0

        # Check exact substring hit across full doc text first
        for doc in candidate_docs:
            if norm_sent and norm_sent in normalize_text(doc.text):
                best_doc_id = doc.doc_id
                # Recover original casing slice from doc.text where possible
                best_quote = sent.rstrip(".")
                for doc_obj, span, _, _, _ in doc_sentences:
                    if doc_obj.doc_id == doc.doc_id and norm_sent in normalize_text(span):
                        best_quote = span
                        break
                best_score = 1.0
                break

        if best_score < 1.0 and claim_tokens:
            for doc_obj, span, s_tokens, s_vals, s_periods in doc_sentences:
                if not s_tokens:
                    continue
                overlap = len(claim_tokens & s_tokens) / max(1, len(claim_tokens))
                num_bonus = 0.0
                if claim_vals and s_vals:
                    num_hits = sum(
                        1 for cv in claim_vals if any(_quantities_match(cv, sv) for sv in s_vals)
                    )
                    num_bonus = 0.25 if num_hits > 0 else 0.1  # topic-same conflicting numbers still tie to same source sentence
                period_bonus = 0.15 if (claim_periods and (claim_periods & s_periods)) else 0.0
                score = overlap + num_bonus + period_bonus
                if score > best_score:
                    best_score = score
                    best_doc_id = doc_obj.doc_id
                    best_quote = span

        if best_score < 0.28:
            best_doc_id = None
            best_quote = None

        claims.append(
            ExtractedClaim(
                claim_id=f"c{idx}",
                claim_text=sent,
                is_factual=True,
                is_critical=is_critical,
                cited_doc_id=best_doc_id,
                verbatim_quote=best_quote,
            )
        )
        kept_sentences.append(sent)

    if not claims:
        return ExtractionBundle(draft_answer="No answer possible", claims=[])

    draft_answer = " ".join(kept_sentences) if kept_sentences else "No answer possible"
    return ExtractionBundle(draft_answer=draft_answer, claims=claims)
