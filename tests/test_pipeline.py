"""Unit tests for the pipeline core (schema, dedup/merge, dist build, stats).

Run from the repository root::

    python3 -m unittest discover -s tests -p "test_pipeline.py" -v
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from pipeline import build_dist, dedup_and_merge, schema, stats_report  # noqa: E402

TAXONOMY = schema.load_taxonomy()
SEED_BATCH = REPO_ROOT / "data" / "batches" / "seed" / "core-sample.jsonl"


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #


def make_record(**overrides) -> dict:
    """A record that satisfies the batch schema, with optional overrides."""
    record = {
        "term": "Aileron",
        "type": "term",
        "subjects": ["Airframe"],
        "ataChapter": "ATA 27",
        "topic": "비행조작계",
        "koMeaning": "에일러론",
        "enDefinition": "A hinged flight control surface on the trailing edge of the wing.",
        "exampleEn": "The left aileron responds when the control wheel is turned to the left.",
        "exampleKo": "조종판을 왼쪽으로 돌리면 좌측 에일러론이 동작한다.",
        "tier": "core",
        "source": "FAA-H-8083-31B",
    }
    record.update(overrides)
    return {key: value for key, value in record.items() if value is not None}


def error_fields(errors) -> set:
    return {error.field for error in errors}


def write_jsonl(directory: Path, name: str, records) -> Path:
    path = directory / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in records) + "\n",
        encoding="utf-8",
    )
    return path


def synthetic_records(count: int, start: int = 0):
    """Generate ``count`` valid, uniquely keyed records."""
    subjects = list(TAXONOMY.subject_ids)
    chapters = list(TAXONOMY.chapter_codes)
    types = list(schema.TYPES)
    tiers = list(schema.TIERS)
    records = []
    for index in range(start, start + count):
        subject = subjects[index % len(subjects)]
        chapter = chapters[index % len(chapters)]
        record_type = types[index % len(types)]
        records.append(
            make_record(
                term=f"Synthetic Term {index:06d}",
                type=record_type,
                expansion=("Synthetic Expansion " * 1).strip() if record_type == "acronym" else None,
                subjects=[subject],
                ataChapter=chapter,
                topic=f"topic {index % 17}",
                koMeaning=f"합성 단어 {index}",
                enDefinition=f"Synthetic english definition number {index} for testing purposes.",
                exampleEn=f"Synthetic example sentence number {index} used in the hangar.",
                exampleKo=f"합성 예문 {index}",
                tier=tiers[index % len(tiers)],
            )
        )
    return records


# --------------------------------------------------------------------------- #
# taxonomy
# --------------------------------------------------------------------------- #


class TaxonomyTests(unittest.TestCase):
    def test_contract_shape(self):
        self.assertEqual(
            TAXONOMY.subject_ids, ("General", "Airframe", "Powerplant")
        )
        for subject in TAXONOMY.subjects:
            for key in ("id", "koName", "handbook"):
                self.assertTrue(subject[key].strip())
        handbooks = {s["id"]: s["handbook"] for s in TAXONOMY.subjects}
        self.assertEqual(handbooks["General"], "FAA-H-8083-30B")
        self.assertEqual(handbooks["Airframe"], "FAA-H-8083-31B")
        self.assertEqual(handbooks["Powerplant"], "FAA-H-8083-32B")

    def test_required_chapters_present(self):
        required = [
            "ATA 00", "ATA 05", "ATA 06", "ATA 07", "ATA 08", "ATA 09", "ATA 10",
            "ATA 11", "ATA 12", "ATA 20", "ATA 21", "ATA 22", "ATA 23", "ATA 24",
            "ATA 25", "ATA 26", "ATA 27", "ATA 28", "ATA 29", "ATA 30", "ATA 31",
            "ATA 32", "ATA 33", "ATA 34", "ATA 35", "ATA 36", "ATA 38", "ATA 49",
            "ATA 51", "ATA 52", "ATA 53", "ATA 54", "ATA 55", "ATA 56", "ATA 57",
            "ATA 61", "ATA 70", "ATA 71", "ATA 72", "ATA 73", "ATA 74", "ATA 75",
            "ATA 76", "ATA 77", "ATA 78", "ATA 79", "ATA 80",
        ]
        missing = [code for code in required if not TAXONOMY.has_chapter(code)]
        self.assertEqual(missing, [], f"taxonomy is missing chapters: {missing}")

    def test_chapter_fields_and_unique_codes(self):
        codes = [chapter["code"] for chapter in TAXONOMY.chapters]
        self.assertEqual(len(codes), len(set(codes)))
        for chapter in TAXONOMY.chapters:
            for key in ("code", "nameEn", "nameKo", "primarySubject"):
                self.assertTrue(chapter[key].strip(), f"{chapter['code']}.{key} empty")
            self.assertIn(chapter["primarySubject"], TAXONOMY.subject_ids)

    def test_malformed_taxonomy_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.json"
            path.write_text(json.dumps({"subjects": [], "chapters": []}), encoding="utf-8")
            with self.assertRaises(schema.TaxonomyError):
                schema.load_taxonomy(path)


# --------------------------------------------------------------------------- #
# schema validation
# --------------------------------------------------------------------------- #


class SchemaTests(unittest.TestCase):
    def test_valid_record_has_no_errors(self):
        self.assertEqual(schema.validate_record(make_record(), TAXONOMY), [])

    def test_valid_record_with_explicit_id_and_expansion(self):
        record = make_record(
            id="airframe-ata-27-aileron",
            type="acronym",
            expansion="Auxiliary Flight Control System",
            term="AFCS",
        )
        self.assertEqual(schema.validate_record(record, TAXONOMY), [])

    def test_missing_hangul_is_rejected(self):
        record = make_record(koMeaning="Aileron roll surface")
        errors = schema.validate_record(record, TAXONOMY)
        self.assertIn("koMeaning", error_fields(errors))
        record = make_record(exampleKo="The aileron moves up")
        errors = schema.validate_record(record, TAXONOMY)
        self.assertIn("exampleKo", error_fields(errors))

    def test_acronym_without_expansion_is_rejected(self):
        errors = schema.validate_record(make_record(type="acronym"), TAXONOMY)
        self.assertIn("expansion", error_fields(errors))
        # an explicit null is the same as missing
        errors = schema.validate_record(
            make_record(type="acronym", expansion=None), TAXONOMY
        )
        self.assertIn("expansion", error_fields(errors))
        # a non acronym may omit the expansion entirely
        self.assertEqual(schema.validate_record(make_record(type="term"), TAXONOMY), [])

    def test_invalid_ata_code_is_rejected(self):
        errors = schema.validate_record(make_record(ataChapter="ATA 99"), TAXONOMY)
        self.assertIn("ataChapter", error_fields(errors))

    def test_invalid_subject_is_rejected(self):
        errors = schema.validate_record(make_record(subjects=["Cabin"]), TAXONOMY)
        self.assertIn("subjects[0]", error_fields(errors))
        errors = schema.validate_record(make_record(subjects=[]), TAXONOMY)
        self.assertIn("subjects", error_fields(errors))
        errors = schema.validate_record(make_record(subjects="Airframe"), TAXONOMY)
        self.assertIn("subjects", error_fields(errors))

    def test_invalid_type_and_tier(self):
        self.assertIn("type", error_fields(schema.validate_record(make_record(type="word"), TAXONOMY)))
        self.assertIn("tier", error_fields(schema.validate_record(make_record(tier="basic"), TAXONOMY)))

    def test_term_bounds(self):
        self.assertIn("term", error_fields(schema.validate_record(make_record(term="  "), TAXONOMY)))
        self.assertIn("term", error_fields(schema.validate_record(make_record(term="A"), TAXONOMY)))
        long_term = "x" * (schema.MAX_TERM_LENGTH + 1)
        self.assertIn("term", error_fields(schema.validate_record(make_record(term=long_term), TAXONOMY)))
        self.assertEqual(
            schema.validate_record(make_record(term="x" * schema.MAX_TERM_LENGTH), TAXONOMY), []
        )
        # a single symbol / unit code is tolerated, a single letter is not
        self.assertEqual(schema.validate_record(make_record(term="°"), TAXONOMY), [])
        self.assertIn("term", error_fields(schema.validate_record(make_record(term="5"), TAXONOMY)))

    def test_definition_and_example_minimums(self):
        errors = schema.validate_record(make_record(enDefinition="Short"), TAXONOMY)
        self.assertIn("enDefinition", error_fields(errors))
        errors = schema.validate_record(make_record(exampleEn="Too short"), TAXONOMY)
        self.assertIn("exampleEn", error_fields(errors))

    def test_id_must_be_lowercase_slug(self):
        self.assertIn("id", error_fields(schema.validate_record(make_record(id="Bad Id"), TAXONOMY)))
        self.assertIn("id", error_fields(schema.validate_record(make_record(id="Upper_Case"), TAXONOMY)))
        self.assertEqual(schema.validate_record(make_record(id="ok-id-1"), TAXONOMY), [])

    def test_empty_required_fields(self):
        for field in ("term", "topic", "koMeaning", "enDefinition", "exampleEn", "exampleKo", "source"):
            errors = schema.validate_record(make_record(**{field: ""}), TAXONOMY)
            self.assertIn(field, error_fields(errors), f"{field} empty string was accepted")

    def test_non_object_record(self):
        errors = schema.validate_record(["not", "a", "record"], TAXONOMY)
        self.assertEqual([e.field for e in errors], ["<record>"])

    def test_validate_records_tags_location(self):
        errors = schema.validate_records(
            [("batch.jsonl:1", make_record(ataChapter="ATA 99"))], TAXONOMY
        )
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0].location, "batch.jsonl:1")
        self.assertIn("ATA 99", errors[0].message)

    def test_seed_batch_is_fully_valid(self):
        records = schema.read_batch_file(SEED_BATCH)
        self.assertEqual(len(records), 120)
        errors = schema.validate_records(records, TAXONOMY)
        self.assertEqual([str(e) for e in errors], [])


# --------------------------------------------------------------------------- #
# seed batch content
# --------------------------------------------------------------------------- #


class SeedBatchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.records = [record for _location, record in schema.read_batch_file(SEED_BATCH)]

    def test_subject_counts(self):
        counts = {"General": 0, "Airframe": 0, "Powerplant": 0}
        for record in self.records:
            for subject in record["subjects"]:
                counts[subject] += 1
        self.assertEqual(counts, {"General": 40, "Airframe": 40, "Powerplant": 40})

    def test_at_least_thirty_acronyms_with_expansions(self):
        acronyms = [r for r in self.records if r["type"] == "acronym"]
        self.assertGreaterEqual(len(acronyms), 30)
        for record in acronyms:
            self.assertTrue(record.get("expansion"), f"{record['term']} has no expansion")
            self.assertNotEqual(record["expansion"].strip().lower(), record["term"].strip().lower())

    def test_required_headline_acronyms_present(self):
        wanted = {"AD", "MEL", "STC", "PMA", "TSO", "NDT", "FOD", "EGT", "CHT", "FADEC", "APU", "RAT", "TCDS", "ICA", "FAR", "A&P", "IA", "CG", "MAC", "OEM"}
        present = {r["term"] for r in self.records}
        self.assertEqual(sorted(wanted - present), [])

    def test_terms_unique_after_normalisation(self):
        keys = [dedup_and_merge.dedup_key(r) for r in self.records]
        self.assertEqual(len(keys), len(set(keys)))

    def test_sources_match_handbook_per_subject(self):
        expected = {
            "General": "FAA-H-8083-30B",
            "Airframe": "FAA-H-8083-31B",
            "Powerplant": "FAA-H-8083-32B",
        }
        for record in self.records:
            subject = record["subjects"][0]
            self.assertEqual(record["source"], expected[subject])

    def test_tiers_are_distributed(self):
        tiers = {r["tier"] for r in self.records}
        self.assertEqual(tiers, {"core", "standard", "advanced"})


# --------------------------------------------------------------------------- #
# normalisation + merge
# --------------------------------------------------------------------------- #


class NormalizationTests(unittest.TestCase):
    def test_case_and_whitespace_collapse(self):
        self.assertEqual(
            dedup_and_merge.normalize_term("  Airworthiness   Directive "),
            dedup_and_merge.normalize_term("airworthiness directive"),
        )

    def test_hyphens_and_punctuation(self):
        self.assertEqual(
            dedup_and_merge.normalize_term("Pitot-Static  System"),
            dedup_and_merge.normalize_term("pitot static system"),
        )
        self.assertEqual(
            dedup_and_merge.normalize_term("Weight & Balance"),
            dedup_and_merge.normalize_term("weight and balance"),
        )

    def test_acronym_stays_distinct_from_expansion(self):
        self.assertNotEqual(
            dedup_and_merge.normalize_term("AD"),
            dedup_and_merge.normalize_term("Airworthiness Directive"),
        )

    def test_dedup_key_includes_type(self):
        self.assertNotEqual(
            dedup_and_merge.dedup_key({"term": "AD", "type": "acronym"}),
            dedup_and_merge.dedup_key({"term": "AD", "type": "term"}),
        )

    def test_slugify(self):
        self.assertEqual(dedup_and_merge.slugify("Pitot-Static System"), "pitot-static-system")
        self.assertEqual(dedup_and_merge.slugify("ATA 05"), "ata-05")
        self.assertEqual(dedup_and_merge.slugify("!!!"), "x")


class MergeTests(unittest.TestCase):
    def merge(self, *records):
        return dedup_and_merge.merge_records(
            [(f"batch.jsonl:{index + 1}", record) for index, record in enumerate(records)],
            TAXONOMY,
        )

    def test_duplicates_are_merged_and_subjects_unioned(self):
        first = make_record(term="Aileron", subjects=["Airframe"], tier="standard",
                            enDefinition="A control surface.")
        second = make_record(term="aileron ", subjects=["General", "Airframe"], tier="core",
                             enDefinition="A hinged flight control surface on the wing trailing edge.",
                             koMeaning="에일러론", topic="비행조작계")
        merged, report = self.merge(first, second)

        self.assertEqual(len(merged), 1)
        self.assertEqual(report.duplicates_merged, 1)
        self.assertEqual(report.records_in, 2)
        self.assertEqual(report.records_out, 1)
        record = merged[0].record
        self.assertEqual(record["subjects"], ["General", "Airframe"])
        self.assertEqual(record["tier"], "core")
        self.assertTrue(record["enDefinition"].startswith("A hinged"))

    def test_conflicts_are_reported(self):
        first = make_record(term="Rivet", ataChapter="ATA 51")
        second = make_record(term="RIVET", ataChapter="ATA 20")
        _merged, report = self.merge(first, second)
        self.assertEqual(len(report.conflicts), 1)
        conflict = report.conflicts[0]
        self.assertEqual(conflict["key"], {"term": "rivet", "type": "term"})
        self.assertIn("ataChapter", conflict["fields"])

    def test_acronym_and_term_are_not_merged(self):
        acronym = make_record(term="AD", type="acronym", expansion="Airworthiness Directive")
        term = make_record(term="AD", type="term")
        merged, report = self.merge(acronym, term)
        self.assertEqual(len(merged), 2)
        self.assertEqual(report.duplicates_merged, 0)

    def test_acronym_link_is_recorded(self):
        acronym = make_record(term="AD", type="acronym", expansion="Airworthiness Directive")
        spelled = make_record(term="Airworthiness Directive", type="term", ataChapter="ATA 05")
        _merged, report = self.merge(acronym, spelled)
        self.assertEqual(len(report.acronym_links), 1)
        self.assertEqual(report.acronym_links[0]["acronym"], "AD")

    def test_ids_are_deterministic(self):
        records = [make_record(term="Aileron"), make_record(term="Fuel Tank", ataChapter="ATA 28")]
        first, _ = self.merge(*records)
        second, _ = self.merge(*reversed(records))
        # order independent: the same set of records yields the same ids
        self.assertEqual(
            sorted(r.record["id"] for r in first), sorted(r.record["id"] for r in second)
        )
        self.assertEqual(
            [r.record["id"] for r in first],
            ["airframe-ata-27-aileron", "airframe-ata-28-fuel-tank"],
        )

    def test_id_shape_and_prefix(self):
        merged, _ = self.merge(make_record(subjects=["Powerplant"], ataChapter="ATA 72", term="Cylinder"))
        self.assertEqual(merged[0].record["id"], "powerplant-ata-72-cylinder")

    def test_slug_collision_gets_hash_suffix(self):
        first = make_record(term="AD", type="acronym", expansion="Airworthiness Directive", ataChapter="ATA 05")
        second = make_record(term="AD", type="term", ataChapter="ATA 05")
        merged, report = self.merge(first, second)
        ids = [item.record["id"] for item in merged]
        self.assertEqual(len(set(ids)), 2)
        self.assertTrue(any(len(i.split("-")) > 3 for i in ids), ids)
        self.assertGreaterEqual(report.ids.slug_collisions, 1)
        for record_id in ids:
            self.assertRegex(record_id, r"^[a-z0-9-]+$")

    def test_explicit_ids_are_preserved(self):
        record = make_record(id="custom-id-001")
        merged, report = self.merge(record)
        self.assertEqual(merged[0].record["id"], "custom-id-001")
        self.assertEqual(report.ids.explicit, 1)

    def test_duplicate_explicit_id_is_an_error(self):
        with self.assertRaises(schema.SchemaValidationError) as ctx:
            self.merge(make_record(id="dup"), make_record(term="Other", id="dup"))
        self.assertIn("duplicate id", ctx.exception.render())

    def test_merge_validates_every_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_jsonl(root, "batch.jsonl", [make_record(ataChapter="ATA 99")])
            with self.assertRaises(schema.SchemaValidationError) as ctx:
                dedup_and_merge.merge_and_validate(root)
        rendered = ctx.exception.render()
        self.assertIn("ataChapter", rendered)
        self.assertIn("batch.jsonl:1", rendered)

    def test_merge_and_validate_accepts_good_batches(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_jsonl(root, "batch.jsonl", synthetic_records(6))
            merged, report = dedup_and_merge.merge_and_validate(root)
            self.assertEqual(len(merged), 6)
            self.assertEqual(report.records_out, 6)

    def test_json_array_batch_file_is_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "b").mkdir(parents=True)
            (root / "b" / "pack.json").write_text(
                json.dumps({"records": [make_record(term="Flap")]}), encoding="utf-8"
            )
            records, errors = schema.collect_batch_records(root / "b")
            self.assertEqual(errors, [])
            self.assertEqual(len(records), 1)

    def test_bad_json_line_reports_file_and_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = write_jsonl(root, "broken.jsonl", [make_record()])
            with path.open("a", encoding="utf-8") as handle:
                handle.write("{not json}\n")
            records, errors = schema.collect_batch_records(root)
            self.assertEqual(len(records), 1)
            self.assertEqual(len(errors), 1)
            self.assertEqual(errors[0].line, 2)
            self.assertIn("broken.jsonl", str(errors[0]))


# --------------------------------------------------------------------------- #
# distribution build
# --------------------------------------------------------------------------- #


class BuildDistTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.batches = self.tmp / "batches"
        self.out = self.tmp / "dist"

    def tearDown(self):
        self._tmp.cleanup()

    def test_chunk_splitting_and_manifest(self):
        records = synthetic_records(12)
        write_jsonl(self.batches, "seed.jsonl", records)
        result = build_dist.build_distribution(
            self.batches, self.out, taxonomy_path=None, chunk_size=5, quiet=True
        )
        manifest = result.manifest
        self.assertEqual(manifest["totalCount"], 12)
        self.assertEqual(manifest["chunkSize"], 5)
        self.assertEqual([c["id"] for c in manifest["chunks"]], ["chunk-000", "chunk-001", "chunk-002"])
        self.assertEqual([c["count"] for c in manifest["chunks"]], [5, 5, 2])
        self.assertEqual(manifest["indexPath"], "index.json")
        self.assertEqual(manifest["taxonomyPath"], "taxonomy.json")
        self.assertTrue(manifest["version"])

        stats = manifest["stats"]
        total_by_subject = sum(stats["bySubject"].values())
        self.assertEqual(total_by_subject, 12)
        self.assertEqual(sum(stats["byType"].values()), 12)
        self.assertEqual(sum(stats["byTier"].values()), 12)
        self.assertEqual(sum(stats["byAta"].values()), 12)

    def test_sha256_matches_chunk_bytes(self):
        import hashlib

        write_jsonl(self.batches, "seed.jsonl", synthetic_records(7))
        manifest = build_dist.build_distribution(self.batches, self.out, chunk_size=3, quiet=True).manifest
        for chunk in manifest["chunks"]:
            payload = (self.out / chunk["path"]).read_bytes()
            self.assertEqual(hashlib.sha256(payload).hexdigest(), chunk["sha256"])

    def test_index_and_chunks_referential_integrity(self):
        records = synthetic_records(23)
        write_jsonl(self.batches, "seed.jsonl", records)
        manifest = build_dist.build_distribution(self.batches, self.out, chunk_size=4, quiet=True).manifest
        index = json.loads((self.out / "index.json").read_text(encoding="utf-8"))

        self.assertEqual(len(index), 23)
        chunk_ids = {}
        for chunk in manifest["chunks"]:
            payload = json.loads((self.out / chunk["path"]).read_text(encoding="utf-8"))
            for record_id, record in payload.items():
                self.assertNotIn(record_id, chunk_ids)
                chunk_ids[record_id] = chunk["id"]
                self.assertEqual(record["id"], record_id)

        self.assertEqual(len(chunk_ids), 23)
        for entry in index:
            self.assertIn(entry["i"], chunk_ids)
            self.assertEqual(entry["c"], chunk_ids[entry["i"]])
            self.assertEqual(
                set(entry),
                {"i", "t", "x", "y", "s", "a", "p", "k", "r", "c"},
            )
        # every index record matches the full record in its chunk
        for entry in index:
            payload = json.loads((self.out / "chunks" / f"{entry['c']}.json").read_text(encoding="utf-8"))
            full = payload[entry["i"]]
            self.assertEqual(entry["t"], full["term"])
            self.assertEqual(entry["k"], full["koMeaning"])
            self.assertEqual(entry["a"], full["ataChapter"])
            self.assertEqual(entry["r"], full["tier"])

    def test_taxonomy_is_copied(self):
        write_jsonl(self.batches, "seed.jsonl", synthetic_records(3))
        build_dist.build_distribution(self.batches, self.out, chunk_size=2, quiet=True)
        self.assertEqual(
            json.loads((self.out / "taxonomy.json").read_text(encoding="utf-8")),
            json.loads((REPO_ROOT / "data" / "taxonomy" / "ata-chapters.json").read_text(encoding="utf-8")),
        )

    def test_rebuild_prunes_stale_chunks(self):
        write_jsonl(self.batches, "seed.jsonl", synthetic_records(12))
        build_dist.build_distribution(self.batches, self.out, chunk_size=5, quiet=True)
        self.assertTrue((self.out / "chunks" / "chunk-002.json").exists())
        build_dist.build_distribution(self.batches, self.out, chunk_size=50, quiet=True)
        self.assertFalse((self.out / "chunks" / "chunk-002.json").exists())
        self.assertEqual(len(list((self.out / "chunks").glob("*.json"))), 1)

    def test_sync_app_mirrors_and_removes_stale_chunks(self):
        app = self.tmp / "app-data"
        app.mkdir()
        (app / "keep-me.txt").write_text("user file", encoding="utf-8")

        write_jsonl(self.batches, "seed.jsonl", synthetic_records(12))
        build_dist.build_distribution(self.batches, self.out, chunk_size=5, sync_app_dir=app, quiet=True)
        self.assertTrue((app / "manifest.json").is_file())
        self.assertTrue((app / "index.json").is_file())
        self.assertTrue((app / "taxonomy.json").is_file())
        self.assertEqual(len(list((app / "chunks").glob("*.json"))), 3)

        # a stale chunk from an older build must disappear on the next sync
        stale = app / "chunks" / "chunk-009.json"
        stale.write_text("{}", encoding="utf-8")

        build_dist.build_distribution(self.batches, self.out, chunk_size=50, sync_app_dir=app, quiet=True)
        self.assertFalse(stale.exists())
        self.assertEqual([p.name for p in (app / "chunks").glob("*.json")], ["chunk-000.json"])
        self.assertEqual((app / "keep-me.txt").read_text(encoding="utf-8"), "user file")

        manifest = json.loads((app / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(len(manifest["chunks"]), 1)

    def test_invalid_batch_exits_non_zero(self):
        write_jsonl(self.batches, "bad.jsonl", [make_record(ataChapter="ATA 99")])
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "pipeline" / "build_dist.py"),
             "--batches-dir", str(self.batches), "--out-dir", str(self.out)],
            capture_output=True, text=True, cwd=str(REPO_ROOT),
        )
        self.assertEqual(proc.returncode, 1)
        self.assertIn("ataChapter", proc.stderr)
        self.assertIn("bad.jsonl:1", proc.stderr)

    def test_chunk_size_must_be_positive(self):
        write_jsonl(self.batches, "seed.jsonl", synthetic_records(2))
        with self.assertRaises(ValueError):
            build_dist.build_distribution(self.batches, self.out, chunk_size=0, quiet=True)


# --------------------------------------------------------------------------- #
# scale
# --------------------------------------------------------------------------- #


class ScaleTests(unittest.TestCase):
    def test_ten_thousand_five_hundred_records(self):
        total = 10_500
        chunk_size = 500
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            batches = root / "batches"
            out = root / "dist"
            write_jsonl(batches, "part-000.jsonl", synthetic_records(total))

            started = time.time()
            result = build_dist.build_distribution(batches, out, chunk_size=chunk_size, quiet=True)
            elapsed = time.time() - started

            manifest = result.manifest
            expected_chunks = (total + chunk_size - 1) // chunk_size
            self.assertEqual(manifest["totalCount"], total)
            self.assertEqual(len(manifest["chunks"]), expected_chunks)
            self.assertEqual(sum(c["count"] for c in manifest["chunks"]), total)

            index = json.loads((out / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(len(index), total)

            seen = set()
            duplicates = []
            for chunk in manifest["chunks"]:
                payload = json.loads((out / chunk["path"]).read_text(encoding="utf-8"))
                self.assertEqual(len(payload), chunk["count"])
                for record_id, record in payload.items():
                    if record_id in seen:
                        duplicates.append(record_id)
                    seen.add(record_id)
                    self.assertEqual(record["id"], record_id)
            self.assertEqual(duplicates, [])
            self.assertEqual(len(seen), total)

            # every index entry resolves to exactly one chunk record
            missing = 0
            for entry in index:
                chunk_path = out / "chunks" / f"{entry['c']}.json"
                payload = json.loads(chunk_path.read_text(encoding="utf-8"))
                if entry["i"] not in payload:
                    missing += 1
            self.assertEqual(missing, 0)

            # a fast, deterministic build
            self.assertLess(elapsed, 60.0, f"build took {elapsed:.1f}s")
            sys.stderr.write(
                f"\n[scale] {total} records in {elapsed:.2f}s "
                f"({total / max(elapsed, 1e-6):,.0f} records/sec, {expected_chunks} chunks)\n"
            )


# --------------------------------------------------------------------------- #
# stats report
# --------------------------------------------------------------------------- #


class StatsReportTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.batches = self.tmp / "batches"
        self.out = self.tmp / "dist"
        write_jsonl(self.batches, "seed.jsonl", synthetic_records(30))
        build_dist.build_distribution(self.batches, self.out, chunk_size=7, quiet=True)

    def tearDown(self):
        self._tmp.cleanup()

    def test_json_report(self):
        stats = stats_report.compute_stats(self.out, TAXONOMY)
        self.assertEqual(stats["totalUniqueWords"], 30)
        self.assertEqual(stats["chunkCount"], 5)
        self.assertEqual(sum(stats["bySubject"].values()), 30)
        self.assertEqual(sum(stats["byType"].values()), 30)
        self.assertEqual(sum(stats["byTier"].values()), 30)
        self.assertEqual(sum(stats["byAta"].values()), 30)
        self.assertTrue(stats["quality"]["referentialIntegrityOk"])
        self.assertGreater(stats["quality"]["averageDefinitionLength"], 0)
        self.assertGreater(stats["coverage"]["chaptersTotal"], 0)
        rendered = stats_report.render_json(stats)
        self.assertIn("totalUniqueWords", rendered)

    def test_markdown_report(self):
        stats = stats_report.compute_stats(self.out, TAXONOMY)
        rendered = stats_report.render_markdown(stats)
        self.assertIn("# A&P Vocabulary Coverage Report", rendered)
        self.assertIn("## By subject", rendered)
        self.assertIn("## Coverage gaps", rendered)
        self.assertIn("## Quality", rendered)

    def test_missing_chapters_are_listed(self):
        stats = stats_report.compute_stats(self.out, TAXONOMY, min_per_chapter=1)
        covered = set(stats["byAta"])
        listed = {c["code"] for c in stats["coverage"]["missingChapters"]}
        for chapter in TAXONOMY.chapter_codes:
            if chapter not in covered:
                self.assertIn(chapter, listed)

    def test_cli_json(self):
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "pipeline" / "stats_report.py"),
             "--dist-dir", str(self.out), "--format", "json"],
            capture_output=True, text=True, cwd=str(REPO_ROOT),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        payload = json.loads(proc.stdout)
        self.assertEqual(payload["totalUniqueWords"], 30)

    def test_cli_markdown(self):
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "pipeline" / "stats_report.py"),
             "--dist-dir", str(self.out), "--format", "markdown"],
            capture_output=True, text=True, cwd=str(REPO_ROOT),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("# A&P Vocabulary Coverage Report", proc.stdout)

    def test_cli_missing_dist_fails(self):
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "pipeline" / "stats_report.py"),
             "--dist-dir", str(self.tmp / "nope")],
            capture_output=True, text=True, cwd=str(REPO_ROOT),
        )
        self.assertNotEqual(proc.returncode, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)