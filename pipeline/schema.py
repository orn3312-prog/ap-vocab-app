"""Batch record schema validation for the A&P vocabulary pipeline.

Every record read from ``data/batches/**/*.jsonl`` or ``**/*.json`` must
satisfy the rules implemented here.  The module only uses the Python 3.9
standard library so it runs on a stock macOS ``/usr/bin/python3``.

Usage
-----
>>> from pipeline.schema import load_taxonomy, validate_record
>>> taxonomy = load_taxonomy()
>>> errors = validate_record({"term": "AD", "type": "acronym", ...}, taxonomy)

Command line::

    python3 pipeline/schema.py --batches-dir data/batches
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

__all__ = [
    "BATCH_SUFFIXES",
    "FieldError",
    "MAX_TERM_LENGTH",
    "MIN_DEFINITION_LENGTH",
    "MIN_EXAMPLE_EN_LENGTH",
    "MIN_TERM_LENGTH",
    "OPTIONAL_FIELDS",
    "REQUIRED_FIELDS",
    "REPO_ROOT",
    "RecordError",
    "SchemaValidationError",
    "SUBJECTS",
    "TIERS",
    "TYPES",
    "Taxonomy",
    "TaxonomyError",
    "collect_batch_records",
    "iter_batch_files",
    "load_taxonomy",
    "read_batch_file",
    "validate_record",
    "validate_records",
]

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_TAXONOMY_PATH = REPO_ROOT / "data" / "taxonomy" / "ata-chapters.json"
DEFAULT_BATCHES_DIR = REPO_ROOT / "data" / "batches"

#: File extensions recognised inside ``data/batches``.
BATCH_SUFFIXES = (".jsonl", ".json")

#: A Korean Hangul syllable (or Hangul jamo block) must appear in Korean text.
HANGUL_RE = re.compile(r"[\uAC00-\uD7A3]")

#: Canonical record id shape: lowercase alphanumerics and hyphens only.
ID_RE = re.compile(r"[a-z0-9-]+")

#: A one character term is only accepted when it is a symbol or unit code.
SINGLE_CHAR_CODE_RE = re.compile(r"[^\w\s]")

SUBJECTS: Tuple[str, ...] = ("General", "Airframe", "Powerplant")
TYPES: Tuple[str, ...] = ("term", "acronym", "tool", "regulation", "phrase")
TIERS: Tuple[str, ...] = ("core", "standard", "advanced")

MIN_TERM_LENGTH = 2
MAX_TERM_LENGTH = 120
MIN_DEFINITION_LENGTH = 10
MIN_EXAMPLE_EN_LENGTH = 15

REQUIRED_FIELDS: Tuple[str, ...] = (
    "term",
    "type",
    "subjects",
    "ataChapter",
    "topic",
    "koMeaning",
    "enDefinition",
    "exampleEn",
    "exampleKo",
    "tier",
    "source",
)
OPTIONAL_FIELDS: Tuple[str, ...] = ("id", "expansion")
KNOWN_FIELDS = frozenset(REQUIRED_FIELDS + OPTIONAL_FIELDS)


# --------------------------------------------------------------------------- #
# Errors
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class FieldError:
    """A single field level problem inside one record."""

    field: str
    message: str

    def __str__(self) -> str:  # pragma: no cover - formatting helper
        return f"{self.field}: {self.message}"


@dataclass(frozen=True)
class RecordError:
    """A field error tied to a concrete ``file:line`` location."""

    location: str
    field: str
    message: str

    def __str__(self) -> str:  # pragma: no cover - formatting helper
        return f"{self.location} {self.field}: {self.message}"


class SchemaValidationError(Exception):
    """Raised when one or more records fail validation."""

    def __init__(self, errors: Sequence[RecordError]):
        self.errors: List[RecordError] = list(errors)
        super().__init__(self.render())

    def render(self) -> str:
        lines = [f"schema validation failed with {len(self.errors)} error(s):"]
        lines.extend(f"  - {error}" for error in self.errors)
        return "\n".join(lines)


class TaxonomyError(Exception):
    """Raised when ``ata-chapters.json`` is missing or malformed."""


class BatchFileError(Exception):
    """Raised when a batch file cannot be parsed as JSON."""

    def __init__(self, path: Path, line: Optional[int], message: str):
        self.path = path
        self.line = line
        self.message = message
        location = f"{path}:{line}" if line else str(path)
        super().__init__(f"{location}: {message}")


# --------------------------------------------------------------------------- #
# Taxonomy
# --------------------------------------------------------------------------- #


class Taxonomy:
    """Immutable view of ``data/taxonomy/ata-chapters.json``."""

    def __init__(self, data: Dict[str, Any], source: Optional[Path] = None):
        self.source = source
        raw_subjects = data.get("subjects")
        raw_chapters = data.get("chapters")
        if not isinstance(raw_subjects, list) or not raw_subjects:
            raise TaxonomyError("taxonomy 'subjects' must be a non-empty list")
        if not isinstance(raw_chapters, list) or not raw_chapters:
            raise TaxonomyError("taxonomy 'chapters' must be a non-empty list")

        self.subjects: List[Dict[str, Any]] = []
        seen_subjects: List[str] = []
        for index, subject in enumerate(raw_subjects):
            if not isinstance(subject, dict):
                raise TaxonomyError(f"subjects[{index}] must be an object")
            for key in ("id", "koName", "handbook"):
                if not isinstance(subject.get(key), str) or not subject[key].strip():
                    raise TaxonomyError(f"subjects[{index}].{key} must be a non-empty string")
            self.subjects.append(dict(subject))
            seen_subjects.append(subject["id"])
        self.subject_ids: Tuple[str, ...] = tuple(seen_subjects)

        self.chapters: List[Dict[str, Any]] = []
        codes: List[str] = []
        for index, chapter in enumerate(raw_chapters):
            if not isinstance(chapter, dict):
                raise TaxonomyError(f"chapters[{index}] must be an object")
            for key in ("code", "nameEn", "nameKo", "primarySubject"):
                if not isinstance(chapter.get(key), str) or not chapter[key].strip():
                    raise TaxonomyError(f"chapters[{index}].{key} must be a non-empty string")
            if chapter["primarySubject"] not in self.subject_ids:
                raise TaxonomyError(
                    f"chapters[{index}].primarySubject '{chapter['primarySubject']}' "
                    f"is not a declared subject"
                )
            self.chapters.append(dict(chapter))
            codes.append(chapter["code"])
        duplicates = sorted({code for code in codes if codes.count(code) > 1})
        if duplicates:
            raise TaxonomyError(f"taxonomy contains duplicate chapter codes: {duplicates}")

        self.chapter_codes: Tuple[str, ...] = tuple(codes)
        self.chapter_code_set = frozenset(codes)
        self.chapter_by_code: Dict[str, Dict[str, Any]] = {
            chapter["code"]: chapter for chapter in self.chapters
        }
        self.primary_subject: Dict[str, str] = {
            chapter["code"]: chapter["primarySubject"] for chapter in self.chapters
        }
        self.handbook_by_subject: Dict[str, str] = {
            subject["id"]: subject["handbook"] for subject in self.subjects
        }

    # -- convenience helpers ------------------------------------------------ #

    def has_chapter(self, code: str) -> bool:
        return code in self.chapter_code_set

    def subject_ids_set(self) -> frozenset:
        return frozenset(self.subject_ids)

    def to_dict(self) -> Dict[str, Any]:
        return {"subjects": [dict(s) for s in self.subjects], "chapters": [dict(c) for c in self.chapters]}


def load_taxonomy(path: Optional[Path] = None) -> Taxonomy:
    """Load and validate the ATA chapter taxonomy."""
    taxonomy_path = Path(path) if path else DEFAULT_TAXONOMY_PATH
    if not taxonomy_path.is_file():
        raise TaxonomyError(f"taxonomy file not found: {taxonomy_path}")
    try:
        data = json.loads(taxonomy_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise TaxonomyError(f"taxonomy file is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise TaxonomyError("taxonomy file must contain a JSON object")
    return Taxonomy(data, source=taxonomy_path)


# --------------------------------------------------------------------------- #
# Record validation
# --------------------------------------------------------------------------- #


def _is_str(value: Any) -> bool:
    return isinstance(value, str)


def _check_required_string(
    raw: Dict[str, Any],
    field: str,
    errors: List[FieldError],
    *,
    min_length: int = 1,
    max_length: Optional[int] = None,
) -> str:
    """Validate a required non-empty string field; returns the trimmed value."""
    if field not in raw:
        errors.append(FieldError(field, "missing required field"))
        return ""
    value = raw[field]
    if not _is_str(value):
        errors.append(FieldError(field, f"must be a string, got {type(value).__name__}"))
        return ""
    text = value.strip()
    if not text:
        errors.append(FieldError(field, "must be a non-empty string"))
        return ""
    if len(text) < min_length:
        errors.append(
            FieldError(field, f"must be at least {min_length} characters (got {len(text)})")
        )
    if max_length is not None and len(text) > max_length:
        errors.append(
            FieldError(field, f"must be at most {max_length} characters (got {len(text)})")
        )
    return text


def _check_optional_string(
    raw: Dict[str, Any], field: str, errors: List[FieldError]
) -> Optional[str]:
    """Validate an optional string field that may be ``null`` or absent."""
    if field not in raw or raw[field] is None:
        return None
    value = raw[field]
    if not _is_str(value):
        errors.append(FieldError(field, f"must be a string or null, got {type(value).__name__}"))
        return None
    text = value.strip()
    if not text:
        errors.append(FieldError(field, "must be null or a non-empty string"))
        return None
    return text


def validate_record(
    raw: Any, taxonomy: Optional[Taxonomy] = None
) -> List[FieldError]:
    """Validate a single batch record and return every problem found."""
    taxonomy = taxonomy or load_taxonomy()
    errors: List[FieldError] = []

    if not isinstance(raw, dict):
        return [FieldError("<record>", f"must be a JSON object, got {type(raw).__name__}")]

    # -- id ---------------------------------------------------------------- #
    if "id" in raw and raw["id"] is not None:
        if not _is_str(raw["id"]):
            errors.append(FieldError("id", f"must be a string or null, got {type(raw['id']).__name__}"))
        elif not ID_RE.fullmatch(raw["id"]):
            errors.append(FieldError("id", f"'{raw['id']}' is not a lowercase slug [a-z0-9-]+"))

    # -- term -------------------------------------------------------------- #
    term = ""
    term_raw = raw.get("term")
    if not _is_str(term_raw):
        errors.append(
            FieldError(
                "term",
                "missing required field"
                if term_raw is None
                else f"must be a string, got {type(term_raw).__name__}",
            )
        )
    else:
        term = term_raw.strip()
        if not term:
            errors.append(FieldError("term", "must be a non-empty string"))
        elif len(term) < MIN_TERM_LENGTH:
            # A single character is only tolerated for genuine symbol/code terms.
            if not (raw.get("type") == "term" and SINGLE_CHAR_CODE_RE.fullmatch(term)):
                errors.append(
                    FieldError(
                        "term",
                        f"'{term}' is too short: terms must be {MIN_TERM_LENGTH}-"
                        f"{MAX_TERM_LENGTH} characters (one character is only allowed "
                        "for a symbol/code term)",
                    )
                )
        elif len(term) > MAX_TERM_LENGTH:
            errors.append(
                FieldError(
                    "term",
                    f"'{term}' is too long: at most {MAX_TERM_LENGTH} characters "
                    f"(got {len(term)})",
                )
            )

    # -- type -------------------------------------------------------------- #
    record_type = raw.get("type")
    if not _is_str(record_type):
        errors.append(FieldError("type", f"must be one of {list(TYPES)}"))
    elif record_type not in TYPES:
        errors.append(FieldError("type", f"'{record_type}' is not one of {list(TYPES)}"))

    # -- expansion --------------------------------------------------------- #
    expansion_present = "expansion" in raw and raw["expansion"] is not None
    expansion = _check_optional_string(raw, "expansion", errors)
    if record_type == "acronym":
        if not expansion_present:
            errors.append(
                FieldError(
                    "expansion",
                    "required and must be a non-empty string when type is 'acronym'",
                )
            )

    # -- subjects ---------------------------------------------------------- #
    subjects = raw.get("subjects")
    if not isinstance(subjects, list) or not subjects:
        errors.append(FieldError("subjects", "must be a non-empty list of subject ids"))
    else:
        allowed = taxonomy.subject_ids_set()
        for index, subject in enumerate(subjects):
            if not _is_str(subject):
                errors.append(
                    FieldError(f"subjects[{index}]", f"must be a string, got {type(subject).__name__}")
                )
            elif subject not in allowed:
                errors.append(
                    FieldError(
                        f"subjects[{index}]",
                        f"'{subject}' is not one of {sorted(allowed)}",
                    )
                )

    # -- ataChapter -------------------------------------------------------- #
    ata_chapter = _check_required_string(raw, "ataChapter", errors)
    if ata_chapter and ata_chapter not in taxonomy.chapter_code_set:
        errors.append(
            FieldError(
                "ataChapter",
                f"'{ata_chapter}' is not a chapter code in the taxonomy "
                f"(known: {len(taxonomy.chapter_codes)} codes)",
            )
        )

    # -- topic ------------------------------------------------------------- #
    _check_required_string(raw, "topic", errors)

    # -- koMeaning --------------------------------------------------------- #
    ko_meaning = _check_required_string(raw, "koMeaning", errors)
    if ko_meaning and not HANGUL_RE.search(ko_meaning):
        errors.append(FieldError("koMeaning", "must contain at least one Korean Hangul character"))

    # -- enDefinition ------------------------------------------------------ #
    en_definition = _check_required_string(
        raw, "enDefinition", errors, min_length=MIN_DEFINITION_LENGTH
    )
    if en_definition and not _is_ascii_dominant(en_definition):
        errors.append(
            FieldError("enDefinition", "must be written in English (aviation context)")
        )

    # -- examples ---------------------------------------------------------- #
    example_en = _check_required_string(
        raw, "exampleEn", errors, min_length=MIN_EXAMPLE_EN_LENGTH
    )
    if example_en and not _is_ascii_dominant(example_en):
        errors.append(FieldError("exampleEn", "must be written in English"))
    example_ko = _check_required_string(raw, "exampleKo", errors)
    if example_ko and not HANGUL_RE.search(example_ko):
        errors.append(FieldError("exampleKo", "must contain at least one Korean Hangul character"))

    # -- tier -------------------------------------------------------------- #
    tier = raw.get("tier")
    if not _is_str(tier):
        errors.append(FieldError("tier", f"must be one of {list(TIERS)}"))
    elif tier not in TIERS:
        errors.append(FieldError("tier", f"'{tier}' is not one of {list(TIERS)}"))

    # -- source ------------------------------------------------------------ #
    _check_required_string(raw, "source", errors)

    # -- unknown fields ---------------------------------------------------- #
    for key in sorted(set(raw) - KNOWN_FIELDS):
        # Extra metadata is tolerated but reported so authors notice it.
        errors.append(FieldError(key, "unknown field (not part of the batch record contract)"))

    return errors


def _is_ascii_dominant(text: str, threshold: float = 0.9) -> bool:
    """True when at least ``threshold`` of the cased characters are ASCII."""
    cased = [ch for ch in text if ch.isalpha()]
    if not cased:
        return True
    ascii_count = sum(1 for ch in cased if ord(ch) < 128)
    return ascii_count / len(cased) >= threshold


def validate_records(
    records: Iterable[Any], taxonomy: Optional[Taxonomy] = None
) -> List[RecordError]:
    """Validate many records, tagging each error with ``file:line``."""
    taxonomy = taxonomy or load_taxonomy()
    errors: List[RecordError] = []
    for index, (location, record) in enumerate(records):
        for field_error in validate_record(record, taxonomy):
            errors.append(
                RecordError(
                    location=f"{location}" if location else f"record#{index}",
                    field=field_error.field,
                    message=field_error.message,
                )
            )
    return errors


def raise_for_errors(errors: Sequence[RecordError]) -> None:
    """Raise :class:`SchemaValidationError` when ``errors`` is non-empty."""
    if errors:
        raise SchemaValidationError(errors)


# --------------------------------------------------------------------------- #
# Batch file reading
# --------------------------------------------------------------------------- #


def iter_batch_files(batches_dir: Path) -> Iterator[Path]:
    """Yield batch files under ``batches_dir`` in deterministic order."""
    root = Path(batches_dir)
    if not root.is_dir():
        return
    for path in sorted(root.rglob("*"), key=lambda p: p.as_posix()):
        if path.is_file() and path.suffix.lower() in BATCH_SUFFIXES:
            yield path


def read_batch_file(path: Path, errors: Optional[List[BatchFileError]] = None) -> List[Tuple[str, Any]]:
    """Read one batch file into ``[(location, record), ...]``.

    ``.jsonl`` files hold one JSON object per line; ``.json`` files hold either
    a JSON array or an object with a ``records``/``entries`` list.

    Pass an ``errors`` list to collect parse problems and keep going; otherwise
    the first problem raises :class:`BatchFileError`.
    """
    text = Path(path).read_text(encoding="utf-8")
    suffix = Path(path).suffix.lower()
    results: List[Tuple[str, Any]] = []

    def fail(line: Optional[int], message: str) -> None:
        if errors is None:
            raise BatchFileError(path, line, message)
        errors.append(BatchFileError(path, line, message))

    if suffix == ".jsonl":
        for line_number, line in enumerate(text.splitlines(), start=1):
            stripped = line.strip()
            if not stripped or stripped.startswith("//"):
                continue
            try:
                results.append((f"{path}:{line_number}", json.loads(stripped)))
            except json.JSONDecodeError as exc:
                fail(line_number, f"invalid JSON: {exc.msg}")
        return results

    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        fail(exc.lineno, f"invalid JSON: {exc.msg}")
        return results

    if isinstance(data, list):
        items = list(enumerate(data, start=1))
    elif isinstance(data, dict):
        payload = None
        for key in ("records", "entries", "items"):
            if isinstance(data.get(key), list):
                payload = data[key]
                break
        if payload is None:
            fail(None, "JSON object must contain a 'records', 'entries' or 'items' list")
            return results
        items = list(enumerate(payload, start=1))
    else:
        fail(None, "JSON file must contain an array or an object")
        return results

    for offset, record in items:
        results.append((f"{path}:{offset}", record))
    return results


def collect_batch_records(
    batches_dir: Path,
) -> Tuple[List[Tuple[str, Any]], List[BatchFileError]]:
    """Read every batch file, returning records and per-file parse errors."""
    records: List[Tuple[str, Any]] = []
    errors: List[BatchFileError] = []
    for path in iter_batch_files(batches_dir):
        try:
            records.extend(read_batch_file(path, errors))
        except OSError as exc:
            errors.append(BatchFileError(path, None, f"cannot read file: {exc}"))
    return records, errors


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Validate A&P vocabulary batch records.")
    parser.add_argument(
        "--batches-dir",
        type=Path,
        default=DEFAULT_BATCHES_DIR,
        help="directory containing batch files (default: %(default)s)",
    )
    parser.add_argument("--taxonomy", type=Path, default=None, help="path to ata-chapters.json")
    args = parser.parse_args(argv)

    try:
        taxonomy = load_taxonomy(args.taxonomy)
    except TaxonomyError as exc:
        print(f"taxonomy error: {exc}", file=sys.stderr)
        return 2

    records, file_errors = collect_batch_records(args.batches_dir)
    errors: List[RecordError] = [
        RecordError(str(exc.path), "<file>", exc.message) for exc in file_errors
    ]
    for location, record in records:
        for field_error in validate_record(record, taxonomy):
            errors.append(RecordError(location, field_error.field, field_error.message))

    if errors:
        print(f"schema validation failed with {len(errors)} error(s):", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1

    print(f"OK: {len(records)} record(s) from {args.batches_dir} are valid.")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())