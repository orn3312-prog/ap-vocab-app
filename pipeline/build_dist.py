"""Build the static distribution consumed by the PWA.

Reads ``data/batches`` (or any batch directory), merges + validates it with
:mod:`pipeline.dedup_and_merge` and writes a deterministic set of artefacts:

* ``manifest.json``      - version, counts, chunk list with sha256 digests
* ``taxonomy.json``      - byte for byte copy of the ATA taxonomy
* ``index.json``         - compact search index (one record per vocabulary item)
* ``chunks/chunk-NNN.json`` - ``id -> full record`` objects, ``chunkSize`` each
* ``dedup-report.json``  - merge/conflict report (disable with ``--no-report``)

``--sync-app <dir>`` mirrors those artefacts into the app's data folder and
removes stale chunks left over from a previous build.

Command line::

    python3 pipeline/build_dist.py --batches-dir data/batches --out-dir data/dist
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

if __package__ in (None, ""):  # allow "python3 pipeline/build_dist.py"
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.dedup_and_merge import MergeReport, merge_and_validate
from pipeline.schema import (
    DEFAULT_BATCHES_DIR,
    DEFAULT_TAXONOMY_PATH,
    REPO_ROOT,
    SchemaValidationError,
    Taxonomy,
    load_taxonomy,
)

__all__ = [
    "DEFAULT_CHUNK_SIZE",
    "INDEX_FIELDS",
    "MANIFEST_NAME",
    "TAXONOMY_NAME",
    "INDEX_NAME",
    "DEDUP_REPORT_NAME",
    "BuildResult",
    "build_distribution",
    "chunk_id_for",
    "main",
    "sync_app",
]

DEFAULT_CHUNK_SIZE = 500
DEFAULT_OUT_DIR = REPO_ROOT / "data" / "dist"

MANIFEST_NAME = "manifest.json"
TAXONOMY_NAME = "taxonomy.json"
INDEX_NAME = "index.json"
DEDUP_REPORT_NAME = "dedup-report.json"
CHUNKS_DIR_NAME = "chunks"

#: Compact index record: key -> record field.
INDEX_FIELDS: Tuple[Tuple[str, str], ...] = (
    ("i", "id"),
    ("t", "term"),
    ("x", "expansion"),
    ("y", "type"),
    ("s", "subjects"),
    ("a", "ataChapter"),
    ("p", "topic"),
    ("k", "koMeaning"),
    ("r", "tier"),
)


@dataclass
class BuildResult:
    manifest: Dict[str, Any]
    report: MergeReport
    out_dir: Path
    synced: Optional[Dict[str, Any]] = None

    @property
    def total_count(self) -> int:
        return int(self.manifest["totalCount"])


def _dumps(payload: Any, *, indent: Optional[int] = None) -> str:
    return json.dumps(
        payload,
        ensure_ascii=False,
        indent=indent,
        separators=None if indent else (",", ":"),
        sort_keys=False,
    )


def _write(path: Path, text: str) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = (text + "\n").encode("utf-8")
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def chunk_id_for(index: int) -> str:
    return f"chunk-{index:03d}"


#: Artefacts owned by a build; anything else in the output dir is left alone.
_OWNED_ARTIFACTS = (MANIFEST_NAME, INDEX_NAME, TAXONOMY_NAME, DEDUP_REPORT_NAME)


def _prune_stale(out_dir: Path) -> None:
    """Remove artefacts (and chunk files) from a previous build."""
    out = Path(out_dir)
    for name in _OWNED_ARTIFACTS:
        path = out / name
        if path.is_file():
            path.unlink()
    chunks = out / CHUNKS_DIR_NAME
    if chunks.is_dir():
        for path in sorted(chunks.glob("*.json")):
            path.unlink()


def _content_version(records: Sequence[Dict[str, Any]]) -> str:
    """Deterministic version derived from the record set (no timestamps)."""
    payload = json.dumps(
        [
            {
                "id": r.get("id"),
                "t": r.get("term"),
                "y": r.get("type"),
                "r": r.get("tier"),
                "a": r.get("ataChapter"),
                "s": r.get("subjects"),
            }
            for r in records
        ],
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return "p1-" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]


def _stats(records: Sequence[Dict[str, Any]], taxonomy: Taxonomy) -> Dict[str, Any]:
    by_subject: Dict[str, int] = {subject: 0 for subject in taxonomy.subject_ids}
    by_type: Dict[str, int] = {}
    by_tier: Dict[str, int] = {"core": 0, "standard": 0, "advanced": 0}
    by_ata: Dict[str, int] = {}

    for record in records:
        for subject in record.get("subjects") or []:
            by_subject[subject] = by_subject.get(subject, 0) + 1
        record_type = str(record.get("type"))
        by_type[record_type] = by_type.get(record_type, 0) + 1
        tier = str(record.get("tier"))
        by_tier[tier] = by_tier.get(tier, 0) + 1
        ata = str(record.get("ataChapter"))
        by_ata[ata] = by_ata.get(ata, 0) + 1

    return {
        "bySubject": dict(sorted(by_subject.items())),
        "byType": dict(sorted(by_type.items())),
        "byTier": {key: by_tier[key] for key in ("core", "standard", "advanced")},
        "byAta": dict(sorted(by_ata.items())),
    }


def build_distribution(
    batches_dir: Path = DEFAULT_BATCHES_DIR,
    out_dir: Path = DEFAULT_OUT_DIR,
    *,
    taxonomy_path: Optional[Path] = None,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    version: Optional[str] = None,
    sync_app_dir: Optional[Path] = None,
    write_report: bool = True,
    quiet: bool = False,
) -> BuildResult:
    """Merge, validate and write the distribution into ``out_dir``."""
    if chunk_size < 1:
        raise ValueError("--chunk-size must be >= 1")

    taxonomy: Taxonomy = load_taxonomy(taxonomy_path)
    merged, report = merge_and_validate(Path(batches_dir), taxonomy)
    records = [item.as_dict() for item in merged]
    records.sort(key=lambda r: str(r.get("id")))

    resolved_version = version or _content_version(records)

    out = Path(out_dir)
    chunks_dir = out / CHUNKS_DIR_NAME
    _prune_stale(out)
    chunks_dir.mkdir(parents=True, exist_ok=True)

    chunk_files: List[Dict[str, Any]] = []
    index_entries: List[Dict[str, Any]] = []

    for start in range(0, len(records), chunk_size):
        batch = records[start : start + chunk_size]
        cid = chunk_id_for(start // chunk_size)
        payload: Dict[str, Any] = {}
        for record in batch:
            payload[str(record["id"])] = record
            entry: Dict[str, Any] = {}
            for short_key, field_name in INDEX_FIELDS:
                value = record.get(field_name)
                entry[short_key] = value
            entry["c"] = cid
            index_entries.append(entry)
        relative = f"{CHUNKS_DIR_NAME}/{cid}.json"
        digest = _write(chunks_dir / f"{cid}.json", _dumps(payload))
        chunk_files.append(
            {"id": cid, "path": relative, "count": len(batch), "sha256": digest}
        )

    manifest: Dict[str, Any] = {
        "version": resolved_version,
        "totalCount": len(records),
        "chunkSize": chunk_size,
        "chunks": chunk_files,
        "indexPath": INDEX_NAME,
        "taxonomyPath": TAXONOMY_NAME,
        "stats": _stats(records, taxonomy),
    }

    _write(out / MANIFEST_NAME, _dumps(manifest, indent=2))
    _write(out / INDEX_NAME, _dumps(index_entries))
    shutil.copyfile(taxonomy.source or DEFAULT_TAXONOMY_PATH, out / TAXONOMY_NAME)

    if write_report:
        _write(out / DEDUP_REPORT_NAME, report.to_json())

    synced = sync_app(out, Path(sync_app_dir)) if sync_app_dir else None

    if not quiet:
        print(
            f"built {manifest['totalCount']} records -> {out} "
            f"({len(chunk_files)} chunk(s) of <= {chunk_size}, version {resolved_version})"
        )
        if synced:
            print(
                f"synced app data -> {synced['dir']} "
                f"({len(synced['written'])} file(s) written, {len(synced['removed'])} stale removed)"
            )

    return BuildResult(manifest=manifest, report=report, out_dir=out, synced=synced)


def sync_app(out_dir: Path, app_dir: Path) -> Dict[str, Any]:
    """Mirror the built artefacts into ``app_dir`` and prune stale chunks."""
    source = Path(out_dir)
    target = Path(app_dir)
    (target / CHUNKS_DIR_NAME).mkdir(parents=True, exist_ok=True)

    written: List[str] = []
    for name in (MANIFEST_NAME, INDEX_NAME, TAXONOMY_NAME, DEDUP_REPORT_NAME):
        src = source / name
        if not src.is_file():
            continue
        shutil.copyfile(src, target / name)
        written.append(name)

    built_chunks = sorted((source / CHUNKS_DIR_NAME).glob("*.json")) if (source / CHUNKS_DIR_NAME).is_dir() else []
    built_names = {path.name for path in built_chunks}
    for path in built_chunks:
        shutil.copyfile(path, target / CHUNKS_DIR_NAME / path.name)
        written.append(f"{CHUNKS_DIR_NAME}/{path.name}")

    removed: List[str] = []
    target_chunks = target / CHUNKS_DIR_NAME
    if target_chunks.is_dir():
        for path in sorted(target_chunks.glob("*.json")):
            if path.name not in built_names:
                path.unlink()
                removed.append(f"{CHUNKS_DIR_NAME}/{path.name}")
        if not built_names and not any(target_chunks.iterdir()):
            target_chunks.rmdir()

    return {"dir": str(target), "written": written, "removed": removed}


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Build the A&P vocabulary distribution.")
    parser.add_argument("--batches-dir", type=Path, default=DEFAULT_BATCHES_DIR)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--taxonomy", type=Path, default=None)
    parser.add_argument("--chunk-size", type=int, default=DEFAULT_CHUNK_SIZE)
    parser.add_argument("--version", default=None, help="override the deterministic version string")
    parser.add_argument("--sync-app", type=Path, default=None, help="mirror the build into this directory")
    parser.add_argument("--no-report", action="store_true", help="skip dedup-report.json")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args(argv)

    try:
        result = build_distribution(
            batches_dir=args.batches_dir,
            out_dir=args.out_dir,
            taxonomy_path=args.taxonomy,
            chunk_size=args.chunk_size,
            version=args.version,
            sync_app_dir=args.sync_app,
            write_report=not args.no_report,
            quiet=args.quiet,
        )
    except SchemaValidationError as exc:
        print(exc.render(), file=sys.stderr)
        return 1
    except (ValueError, OSError) as exc:
        print(f"build failed: {exc}", file=sys.stderr)
        return 2

    if not args.quiet:
        stats = result.manifest["stats"]
        print(
            "bySubject: "
            + ", ".join(f"{k}={v}" for k, v in stats["bySubject"].items())
        )
        print("byType: " + ", ".join(f"{k}={v}" for k, v in stats["byType"].items()))
        print("byTier: " + ", ".join(f"{k}={v}" for k, v in stats["byTier"].items()))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())