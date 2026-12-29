"""Deduplication and deterministic merge for A&P vocabulary batches.

The module reads every ``.jsonl`` / ``.json`` file under ``data/batches`` in a
stable order, normalises terms so that trivial spelling differences collapse,
merges duplicates (union of subjects, richest text kept), assigns stable ids
and validates the result against :mod:`pipeline.schema`.

Command line::

    python3 pipeline/dedup_and_merge.py --batches-dir data/batches --report /tmp/dedup.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

if __package__ in (None, ""):  # allow "python3 pipeline/dedup_and_merge.py"
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.schema import (
    ID_RE,
    SUBJECTS,
    BatchFileError,
    RecordError,
    SchemaValidationError,
    Taxonomy,
    collect_batch_records,
    load_taxonomy,
    raise_for_errors,
    validate_record,
)

__all__ = [
    "SUBJECT_PREFIX",
    "TIER_RANK",
    "IdAssignment",
    "MergeReport",
    "MergedRecord",
    "base_id",
    "build_id",
    "dedup_key",
    "load_batches",
    "merge_and_validate",
    "merge_records",
    "normalize_term",
    "slugify",
]

#: Prefix used for the first id segment, keyed by subject id.
SUBJECT_PREFIX: Dict[str, str] = {
    "General": "gen",
    "Airframe": "airframe",
    "Powerplant": "powerplant",
}
DEFAULT_SUBJECT_PREFIX = "vocab"

#: Lower rank == more fundamental; the best tier wins when duplicates conflict.
TIER_RANK: Dict[str, int] = {"core": 0, "standard": 1, "advanced": 2}

#: Fields merged by "keep the richest text" (longest stripped value wins).
_RICHNESS_FIELDS: Tuple[str, ...] = (
    "koMeaning",
    "enDefinition",
    "exampleEn",
    "exampleKo",
    "expansion",
    "topic",
)

_NON_ALNUM_RE = re.compile(r"[^0-9a-z\uac00-\ud7a3]+")
_SLUG_RE = re.compile(r"[^a-z0-9]+")
_WHITESPACE_RE = re.compile(r"\s+")

#: Punctuation that is noise for a vocabulary lookup key.
_PUNCTUATION_MAP = str.maketrans(
    {
        "&": " and ",
        "+": " plus ",
        "/": " ",
        "-": " ",
        "_": " ",
        ".": " ",
        ",": " ",
        "(": " ",
        ")": " ",
        "[": " ",
        "]": " ",
        "'": "",
        "\u2019": "",
        "\u00a0": " ",
    }
)


# --------------------------------------------------------------------------- #
# Normalisation helpers
# --------------------------------------------------------------------------- #


def normalize_term(term: str) -> str:
    """Return the canonical comparison key for a term.

    Case folding, NFKC normalisation, punctuation/hyphen flattening and
    whitespace collapsing.  ``"Airworthiness  Directive"`` and
    ``"airworthiness-directive"`` therefore produce the same key, while
    ``"AD"`` stays distinct from ``"airworthiness directive"``.
    """
    if not isinstance(term, str):
        return ""
    text = unicodedata.normalize("NFKC", term).casefold()
    text = text.translate(_PUNCTUATION_MAP)
    text = _NON_ALNUM_RE.sub(" ", text)
    return _WHITESPACE_RE.sub(" ", text).strip()


def slugify(text: str, *, max_length: int = 60) -> str:
    """Return an ASCII slug suitable for an id segment."""
    normalized = unicodedata.normalize("NFKD", str(text)).casefold()
    normalized = _SLUG_RE.sub("-", normalized)
    normalized = re.sub(r"-{2,}", "-", normalized).strip("-")
    if not normalized:
        return "x"
    if len(normalized) > max_length:
        normalized = normalized[:max_length].rstrip("-")
    return normalized or "x"


def _ata_slug(code: str) -> str:
    return slugify(str(code).replace(" ", "-"), max_length=24) or "ata"


def _short_hash(value: str, length: int = 6) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:length]


def dedup_key(record: Dict[str, Any]) -> Tuple[str, str]:
    """Deduplication key: ``(normalised term, type)``.

    Keeping ``type`` in the key is what makes the engine acronym aware: an
    ``acronym`` entry ``"AD"`` and a ``term`` entry ``"AD"`` are two different
    learning items and must never silently swallow each other.
    """
    return (normalize_term(str(record.get("term", ""))), str(record.get("type", "")))


# --------------------------------------------------------------------------- #
# Id assignment
# --------------------------------------------------------------------------- #


@dataclass
class IdAssignment:
    """Bookkeeping for deterministic id generation."""

    explicit: int = 0
    generated: int = 0
    slug_collisions: int = 0

    def as_dict(self) -> Dict[str, int]:
        return {
            "explicit": self.explicit,
            "generated": self.generated,
            "slugCollisions": self.slug_collisions,
        }


def base_id(record: Dict[str, Any]) -> str:
    """The unsuffixed ``<subjectPrefix>-<ataSlug>-<termSlug>`` candidate."""
    subjects = record.get("subjects") or []
    ordered = [s for s in SUBJECTS if s in subjects] + [s for s in subjects if s not in SUBJECTS]
    subject = ordered[0] if ordered else "General"
    prefix = SUBJECT_PREFIX.get(subject, DEFAULT_SUBJECT_PREFIX)
    ata = _ata_slug(str(record.get("ataChapter", "ATA 00")))
    return f"{prefix}-{ata}-{slugify(str(record.get('term', '')))}"


def build_id(
    record: Dict[str, Any],
    taxonomy: Taxonomy,
    used: Set[str],
    *,
    key: Optional[Tuple[str, str]] = None,
) -> str:
    """Build a deterministic, unique id for ``record``.

    Shape: ``<subjectPrefix>-<ataSlug>-<termSlug>``, with a short hash suffix
    appended only when the slug collides with an id that is already taken.
    """
    base = base_id(record)
    key_tuple = key if key is not None else dedup_key(record)

    candidate = base
    if candidate in used:
        candidate = f"{base}-{_short_hash(json.dumps(list(key_tuple), ensure_ascii=False))}"
    suffix_index = 2
    while candidate in used:
        candidate = f"{base}-{suffix_index}"
        suffix_index += 1
    used.add(candidate)
    return candidate


# --------------------------------------------------------------------------- #
# Merge
# --------------------------------------------------------------------------- #


@dataclass
class MergedRecord:
    """A validated, id-assigned vocabulary record."""

    record: Dict[str, Any]
    location: str
    sources: List[str] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return dict(self.record)


@dataclass
class MergeReport:
    """Deterministic summary of a merge run."""

    records_in: int = 0
    records_out: int = 0
    duplicates_merged: int = 0
    conflicts: List[Dict[str, Any]] = field(default_factory=list)
    acronym_links: List[Dict[str, str]] = field(default_factory=list)
    input_files: List[str] = field(default_factory=list)
    ids: IdAssignment = field(default_factory=IdAssignment)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "recordsIn": self.records_in,
            "recordsOut": self.records_out,
            "duplicatesMerged": self.duplicates_merged,
            "conflicts": self.conflicts,
            "acronymLinks": self.acronym_links,
            "inputFiles": self.input_files,
            "ids": self.ids.as_dict(),
        }

    def to_json(self, indent: int = 2) -> str:
        return json.dumps(self.as_dict(), ensure_ascii=False, indent=indent, sort_keys=False)


def _canonical_subjects(values: Iterable[Any]) -> List[str]:
    ordered: List[str] = []
    for value in values:
        if isinstance(value, str) and value not in ordered:
            ordered.append(value)
    return [s for s in SUBJECTS if s in ordered] + [s for s in ordered if s not in SUBJECTS]


def _pick_rich(values: Sequence[Tuple[Any, str]]) -> Any:
    """Keep the longest stripped string; ties fall back to first seen."""
    best_value: Any = None
    best_length = -1
    for value, location in values:
        if value is None:
            continue
        text = value.strip() if isinstance(value, str) else str(value)
        if len(text) > best_length:
            best_value, best_length = value, len(text)
    return best_value


def merge_records(
    records: Sequence[Tuple[str, Dict[str, Any]]],
    taxonomy: Optional[Taxonomy] = None,
) -> Tuple[List[MergedRecord], MergeReport]:
    """Merge ``(location, raw record)`` pairs into validated records.

    ``records`` must already be in deterministic order.  Duplicate explicit
    ids are reported as schema errors so a batch author cannot ship a dataset
    with two entries claiming the same id.
    """
    taxonomy = taxonomy or load_taxonomy()
    report = MergeReport(records_in=len(records))
    report.input_files = sorted({location.rsplit(":", 1)[0] for location, _ in records})

    # ---- group by dedup key, preserving first-seen order ---------------- #
    groups: Dict[Tuple[str, str], List[Tuple[str, Dict[str, Any]]]] = {}
    order: List[Tuple[str, str]] = []
    id_errors: List[RecordError] = []
    seen_ids: Dict[str, str] = {}

    for location, raw in records:
        if not isinstance(raw, dict):
            id_errors.append(RecordError(location, "<record>", "must be a JSON object"))
            continue
        explicit_id = raw.get("id")
        if isinstance(explicit_id, str) and explicit_id:
            if explicit_id in seen_ids:
                id_errors.append(
                    RecordError(
                        location,
                        "id",
                        f"duplicate id '{explicit_id}' (already used at {seen_ids[explicit_id]})",
                    )
                )
            else:
                seen_ids[explicit_id] = location
        key = dedup_key(raw)
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append((location, raw))

    raise_for_errors(id_errors)

    # ---- merge ---------------------------------------------------------- #
    used_ids: Set[str] = set(seen_ids)
    merged: List[MergedRecord] = []

    for key in order:
        variants = groups[key]
        report.duplicates_merged += len(variants) - 1
        first = variants[0][1]

        merged_record: Dict[str, Any] = {
            "term": first.get("term"),
            "type": first.get("type"),
            "expansion": first.get("expansion"),
            "subjects": [],
            "ataChapter": first.get("ataChapter"),
            "topic": first.get("topic"),
            "koMeaning": first.get("koMeaning"),
            "enDefinition": first.get("enDefinition"),
            "exampleEn": first.get("exampleEn"),
            "exampleKo": first.get("exampleKo"),
            "tier": first.get("tier"),
            "source": first.get("source"),
        }

        subject_pool: List[Any] = []
        sources: List[str] = []
        for _location, variant in variants:
            subjects = variant.get("subjects")
            if isinstance(subjects, list):
                subject_pool.extend(subjects)
            source = variant.get("source")
            if isinstance(source, str) and source.strip() and source.strip() not in sources:
                sources.append(source.strip())

        merged_record["subjects"] = _canonical_subjects(subject_pool)

        # richest text wins for the free-form fields
        for field_name in _RICHNESS_FIELDS:
            values = [(variant.get(field_name), location) for location, variant in variants]
            merged_record[field_name] = _pick_rich(values)

        # best tier wins (core > standard > advanced)
        tiers = [v.get("tier") for _l, v in variants if isinstance(v.get("tier"), str)]
        if tiers:
            merged_record["tier"] = min(tiers, key=lambda t: (TIER_RANK.get(t, 99), t))

        # ---- conflict detection ---------------------------------------- #
        conflict_fields: Dict[str, List[Any]] = {}
        for field_name in ("ataChapter", "topic", "koMeaning", "enDefinition", "exampleEn", "exampleKo", "expansion", "tier", "source"):
            distinct: List[Any] = []
            for _location, variant in variants:
                value = variant.get(field_name)
                if value is None:
                    continue
                normalised = value.strip() if isinstance(value, str) else value
                if normalised not in distinct:
                    distinct.append(normalised)
            if len(distinct) > 1:
                conflict_fields[field_name] = distinct
        if conflict_fields:
            report.conflicts.append(
                {
                    "key": {"term": key[0], "type": key[1]},
                    "fields": conflict_fields,
                    "variants": [location for location, _v in variants],
                }
            )

        location = variants[0][0]
        explicit_id = first.get("id")
        if isinstance(explicit_id, str) and explicit_id and ID_RE.fullmatch(explicit_id):
            record_id = explicit_id
            used_ids.add(record_id)
            report.ids.explicit += 1
        else:
            record_id = build_id(merged_record, taxonomy, used_ids, key=key)
            report.ids.generated += 1
            if record_id != base_id(merged_record):
                report.ids.slug_collisions += 1
        merged_record["id"] = record_id

        merged.append(
            MergedRecord(
                record=_strip_nulls(merged_record),
                location=location,
                sources=sources or ([first.get("source")] if first.get("source") else []),
            )
        )

    # ---- acronym cross links (informational, never merged) -------------- #
    term_index: Dict[str, List[Dict[str, Any]]] = {}
    for item in merged:
        term_index.setdefault(normalize_term(str(item.record.get("term", ""))), []).append(item.record)
    for item in merged:
        if item.record.get("type") != "acronym":
            continue
        expansion_key = normalize_term(str(item.record.get("expansion") or ""))
        if not expansion_key or expansion_key == normalize_term(str(item.record.get("term"))):
            continue
        matches = term_index.get(expansion_key)
        if matches:
            for match in matches:
                if match.get("id") == item.record.get("id"):
                    continue
                report.acronym_links.append(
                    {
                        "acronym": str(item.record.get("term")),
                        "expansion": str(item.record.get("expansion")),
                        "matchedTerm": str(match.get("term")),
                        "acronymId": str(item.record.get("id")),
                        "matchedId": str(match.get("id")),
                    }
                )

    report.records_out = len(merged)
    return merged, report


def _strip_nulls(record: Dict[str, Any]) -> Dict[str, Any]:
    """Drop ``None`` values so the JSON stays compact and predictable."""
    return {key: value for key, value in record.items() if value is not None}


# --------------------------------------------------------------------------- #
# Loading
# --------------------------------------------------------------------------- #


def load_batches(
    batches_dir: Path, taxonomy: Optional[Taxonomy] = None
) -> Tuple[List[Tuple[str, Dict[str, Any]]], Taxonomy, List[BatchFileError]]:
    """Read every batch file under ``batches_dir`` in deterministic order."""
    taxonomy = taxonomy or load_taxonomy()
    records, errors = collect_batch_records(Path(batches_dir))
    return records, taxonomy, errors


def merge_and_validate(
    batches_dir: Path,
    taxonomy: Optional[Taxonomy] = None,
    *,
    strict: bool = True,
) -> Tuple[List[MergedRecord], MergeReport]:
    """Load, merge and validate batches.

    Raises :class:`~pipeline.schema.SchemaValidationError` when any record (or
    batch file) violates the schema.
    """
    records, taxonomy, file_errors = load_batches(batches_dir, taxonomy)
    if file_errors:
        raise SchemaValidationError(
            [RecordError(str(exc.path), "<file>", exc.message) for exc in file_errors]
        )

    merged, report = merge_records(records, taxonomy)

    errors: List[RecordError] = []
    for item in merged:
        for field_error in validate_record(item.record, taxonomy):
            errors.append(RecordError(item.location, field_error.field, field_error.message))
    if strict:
        raise_for_errors(errors)
    return merged, report


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Merge and validate A&P vocabulary batches.")
    parser.add_argument("--batches-dir", type=Path, default=Path("data/batches"))
    parser.add_argument("--taxonomy", type=Path, default=None)
    parser.add_argument("--report", type=Path, default=None, help="write the dedup report as JSON")
    parser.add_argument("--ids", action="store_true", help="print the generated ids")
    args = parser.parse_args(argv)

    try:
        merged, report = merge_and_validate(args.batches_dir)
    except SchemaValidationError as exc:
        print(exc.render(), file=sys.stderr)
        return 1

    if args.ids:
        for item in merged:
            print(item.record["id"])
    print(
        f"merged {report.records_out} unique records from {report.records_in} "
        f"({report.duplicates_merged} duplicates merged, {len(report.conflicts)} conflicts)"
    )
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(report.to_json() + "\n", encoding="utf-8")
        print(f"wrote {args.report}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())