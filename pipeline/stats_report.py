"""Coverage and quality report over a built distribution.

Reads ``manifest.json`` / ``index.json`` / ``chunks/*.json`` produced by
:mod:`pipeline.build_dist` and prints either JSON or Markdown covering:

* total unique words
* counts by subject, type, tier and ATA chapter
* ATA chapters with no (or very low) coverage
* duplicate merge counts from ``dedup-report.json``
* quality metrics (definition / example lengths, short entries)

Command line::

    python3 pipeline/stats_report.py --dist-dir data/dist --format markdown
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

if __package__ in (None, ""):  # allow "python3 pipeline/stats_report.py"
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.build_dist import (
    CHUNKS_DIR_NAME,
    DEDUP_REPORT_NAME,
    INDEX_NAME,
    MANIFEST_NAME,
    DEFAULT_OUT_DIR,
)
from pipeline.schema import Taxonomy, load_taxonomy

__all__ = ["compute_stats", "render_json", "render_markdown", "main"]


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _average(values: Sequence[float]) -> float:
    return round(sum(values) / len(values), 1) if values else 0.0


def compute_stats(
    dist_dir: Path,
    taxonomy: Optional[Taxonomy] = None,
    *,
    min_per_chapter: int = 1,
) -> Dict[str, Any]:
    """Compute the full report dictionary for a built distribution."""
    dist = Path(dist_dir)
    manifest = _load_json(dist / MANIFEST_NAME)
    index = _load_json(dist / INDEX_NAME)
    taxonomy = taxonomy or load_taxonomy()

    records: List[Dict[str, Any]] = []
    for entry in manifest.get("chunks", []):
        chunk_path = dist / entry["path"]
        if not chunk_path.is_file():
            # Fall back to the conventional chunk file name.
            chunk_path = dist / CHUNKS_DIR_NAME / f"{entry['id']}.json"
        records.extend(_load_json(chunk_path).values())

    by_subject: Dict[str, int] = {}
    by_type: Dict[str, int] = {}
    by_tier: Dict[str, int] = {"core": 0, "standard": 0, "advanced": 0}
    by_ata: Dict[str, int] = {}
    definition_lengths: List[int] = []
    example_en_lengths: List[int] = []
    example_ko_lengths: List[int] = []
    short_definitions: List[str] = []

    for record in records:
        for subject in record.get("subjects") or []:
            by_subject[subject] = by_subject.get(subject, 0) + 1
        record_type = str(record.get("type"))
        by_type[record_type] = by_type.get(record_type, 0) + 1
        tier = str(record.get("tier"))
        by_tier[tier] = by_tier.get(tier, 0) + 1
        ata = str(record.get("ataChapter"))
        by_ata[ata] = by_ata.get(ata, 0) + 1

        definition = str(record.get("enDefinition") or "")
        definition_lengths.append(len(definition))
        if len(definition) < 60:
            short_definitions.append(str(record.get("id")))
        example_en_lengths.append(len(str(record.get("exampleEn") or "")))
        example_ko_lengths.append(len(str(record.get("exampleKo") or "")))

    missing_chapters: List[Dict[str, Any]] = []
    low_chapters: List[Dict[str, Any]] = []
    for chapter in taxonomy.chapters:
        count = by_ata.get(chapter["code"], 0)
        if count < min_per_chapter:
            missing_chapters.append(
                {
                    "code": chapter["code"],
                    "nameEn": chapter["nameEn"],
                    "count": count,
                }
            )
        elif count < max(min_per_chapter, 3):
            low_chapters.append(
                {"code": chapter["code"], "nameEn": chapter["nameEn"], "count": count}
            )

    dedup: Optional[Dict[str, Any]] = None
    report_path = dist / DEDUP_REPORT_NAME
    if report_path.is_file():
        dedup = _load_json(report_path)

    return {
        "distDir": str(dist),
        "version": manifest.get("version"),
        "chunkSize": manifest.get("chunkSize"),
        "chunkCount": len(manifest.get("chunks", [])),
        "totalUniqueWords": manifest.get("totalCount"),
        "indexEntries": len(index),
        "recordsLoaded": len(records),
        "bySubject": dict(sorted(by_subject.items())),
        "byType": dict(sorted(by_type.items())),
        "byTier": {key: by_tier[key] for key in ("core", "standard", "advanced")},
        "byAta": dict(sorted(by_ata.items())),
        "coverage": {
            "chaptersCovered": len(by_ata),
            "chaptersTotal": len(taxonomy.chapters),
            "coveragePercent": round(
                100.0 * len(by_ata) / len(taxonomy.chapters), 1
            )
            if taxonomy.chapters
            else 0.0,
            "minPerChapter": min_per_chapter,
            "missingChapters": missing_chapters,
            "lowCoverageChapters": low_chapters,
        },
        "duplicates": {
            "available": dedup is not None,
            "recordsIn": (dedup or {}).get("recordsIn"),
            "recordsOut": (dedup or {}).get("recordsOut"),
            "duplicatesMerged": (dedup or {}).get("duplicatesMerged"),
            "conflicts": len((dedup or {}).get("conflicts", []) or []),
            "acronymLinks": len((dedup or {}).get("acronymLinks", []) or []),
            "ids": (dedup or {}).get("ids"),
        },
        "quality": {
            "averageDefinitionLength": _average(definition_lengths),
            "minDefinitionLength": min(definition_lengths) if definition_lengths else 0,
            "maxDefinitionLength": max(definition_lengths) if definition_lengths else 0,
            "averageExampleEnLength": _average(example_en_lengths),
            "minExampleEnLength": min(example_en_lengths) if example_en_lengths else 0,
            "maxExampleEnLength": max(example_en_lengths) if example_en_lengths else 0,
            "averageExampleKoLength": _average(example_ko_lengths),
            "shortDefinitions": len(short_definitions),
            "shortDefinitionIds": short_definitions[:20],
            "referentialIntegrityOk": len(index) == len(records) == manifest.get("totalCount"),
        },
    }


def render_json(stats: Dict[str, Any]) -> str:
    return json.dumps(stats, ensure_ascii=False, indent=2)


def _table(rows: Sequence[Tuple[str, Any]]) -> str:
    if not rows:
        return "_(none)_\n"
    width = max(len(str(label)) for label, _ in rows)
    lines = [f"- {str(label).ljust(width)}  {value}" for label, value in rows]
    return "\n".join(lines) + "\n"


def render_markdown(stats: Dict[str, Any]) -> str:
    coverage = stats["coverage"]
    quality = stats["quality"]
    duplicates = stats["duplicates"]

    lines: List[str] = []
    lines.append("# A&P Vocabulary Coverage Report")
    lines.append("")
    lines.append(f"- Version: `{stats['version']}`")
    lines.append(f"- Distribution: `{stats['distDir']}`")
    lines.append(f"- Total unique words: **{stats['totalUniqueWords']}**")
    lines.append(
        f"- Chunks: {stats['chunkCount']} (chunk size {stats['chunkSize']}), "
        f"index entries {stats['indexEntries']}"
    )
    lines.append(
        f"- ATA coverage: {coverage['chaptersCovered']}/{coverage['chaptersTotal']} chapters "
        f"({coverage['coveragePercent']}%)"
    )
    lines.append("")

    lines.append("## By subject")
    lines.append(_table(list(stats["bySubject"].items())))
    lines.append("## By type")
    lines.append(_table(list(stats["byType"].items())))
    lines.append("## By tier")
    lines.append(_table(list(stats["byTier"].items())))

    lines.append("## By ATA chapter")
    lines.append(_table(sorted(stats["byAta"].items())))

    lines.append("## Coverage gaps")
    if coverage["missingChapters"]:
        lines.append(f"Chapters with fewer than {coverage['minPerChapter']} word(s):")
        lines.append(_table([(c["code"] + " " + c["nameEn"], c["count"]) for c in coverage["missingChapters"]]))
    else:
        lines.append("No chapter is empty.")
    if coverage["lowCoverageChapters"]:
        lines.append("Low coverage chapters (< 3 words):")
        lines.append(
            _table(
                [(c["code"] + " " + c["nameEn"], c["count"]) for c in coverage["lowCoverageChapters"]]
            )
        )

    lines.append("## Dedup / merge")
    if duplicates["available"]:
        lines.append(
            _table(
                [
                    ("recordsIn", duplicates["recordsIn"]),
                    ("recordsOut", duplicates["recordsOut"]),
                    ("duplicatesMerged", duplicates["duplicatesMerged"]),
                    ("conflicts", duplicates["conflicts"]),
                    ("acronymLinks", duplicates["acronymLinks"]),
                ]
            )
        )
    else:
        lines.append("_dedup-report.json not found for this build._")

    lines.append("## Quality")
    lines.append(
        _table(
            [
                ("averageDefinitionLength", quality["averageDefinitionLength"]),
                ("min/maxDefinitionLength", f"{quality['minDefinitionLength']}/{quality['maxDefinitionLength']}"),
                ("averageExampleEnLength", quality["averageExampleEnLength"]),
                ("min/maxExampleEnLength", f"{quality['minExampleEnLength']}/{quality['maxExampleEnLength']}"),
                ("averageExampleKoLength", quality["averageExampleKoLength"]),
                ("shortDefinitions(<60)", quality["shortDefinitions"]),
                ("referentialIntegrityOk", quality["referentialIntegrityOk"]),
            ]
        )
    )
    return "\n".join(lines)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Report A&P vocabulary coverage and quality.")
    parser.add_argument("--dist-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--taxonomy", type=Path, default=None)
    parser.add_argument("--format", choices=("json", "markdown"), default="json")
    parser.add_argument(
        "--min-per-chapter",
        type=int,
        default=1,
        help="chapters below this many words are reported as missing",
    )
    args = parser.parse_args(argv)

    try:
        stats = compute_stats(args.dist_dir, load_taxonomy(args.taxonomy), min_per_chapter=args.min_per_chapter)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"stats failed: {exc}", file=sys.stderr)
        return 2

    output = render_json(stats) if args.format == "json" else render_markdown(stats)
    print(output)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())