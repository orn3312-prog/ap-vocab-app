"""Unit tests for the FAA candidate extractor (Worker B, task_b6189ed8dc4b).

Fast, offline, synthetic fixtures only — no network, no PDFs, no corpus
files. The module is imported straight from ``pipeline/`` (no package
``__init__``), matching how the pipeline is run.

Run with:
    python3 -m unittest discover -s tests -p "test_extractor.py" -v
"""

import json
import os
import sys
import tempfile
import unittest
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

# Make `pipeline/` importable regardless of the discovery working directory.
_PIPELINE = Path(__file__).resolve().parent.parent / "pipeline"
sys.path.insert(0, str(_PIPELINE))

import extract_faa as x  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

@contextmanager
def patched_dictionary(words):
    """Force system_dictionary() to return `words` (a set/collection).

    The real dictionary is loaded lazily from /usr/share/dict/words; tests
    that depend on the English-word check patch the module globals so they
    are deterministic and never touch the filesystem. Originals restored.
    """
    saved_words = x._dict_words
    saved_tried = x._dict_tried
    x._dict_words = set(words)
    x._dict_tried = True
    try:
        yield
    finally:
        x._dict_words = saved_words
        x._dict_tried = saved_tried


FINAL_TERM_KEYS = {"term", "type", "expansion", "subject", "ataChapter",
                   "source", "frequency", "fromGlossary", "contextSnippet"}


# ---------------------------------------------------------------------------
# Import safety / offline degradation
# ---------------------------------------------------------------------------

class TestImportSafety(unittest.TestCase):
    def test_module_imports_and_main_is_guarded(self):
        # Importing the module must not run the pipeline (main is guarded by
        # `if __name__ == "__main__"`). If it did, this test process would
        # block on downloads. Reaching here at all proves the guard works.
        self.assertTrue(callable(x.main))
        self.assertTrue(hasattr(x, "build_all_candidates"))

    def test_system_dictionary_returns_set_without_raising(self):
        result = x.system_dictionary()
        self.assertIsInstance(result, set)

    def test_is_english_word_returns_bool(self):
        self.assertIsInstance(x.is_english_word("brake"), bool)
        self.assertIsInstance(x.is_english_word("zzzxq"), bool)


# ---------------------------------------------------------------------------
# Text normalization & hyphen repair
# ---------------------------------------------------------------------------

class TestNormalization(unittest.TestCase):
    def test_normalize_unicode_dashes_and_quotes(self):
        self.assertEqual(x.normalize_unicode("a\u2212b"), "a-b")
        self.assertEqual(x.normalize_unicode("a\u2019b"), "a'b")
        self.assertEqual(x.normalize_unicode("a\u201cb"), 'a"b')
        self.assertEqual(x.normalize_unicode("a\u00a0b"), "a b")

    def test_repair_line_break_hyphenation_keeps_hyphen(self):
        # 'current-\ncarrying' -> hyphen preserved (compound vs hyphenation
        # is indistinguishable without a dictionary).
        self.assertEqual(x.repair_hyphenation("current-\ncarrying"),
                         "current-carrying")

    def test_repair_broken_hyphen_space_artifact(self):
        # 'air- craft' never occurs in real prose -> fuse to 'aircraft'.
        self.assertEqual(x.repair_hyphenation("air- craft"), "aircraft")

    def test_repair_leaves_intact_words_alone(self):
        text = "the wing and fuselage"
        self.assertEqual(x.repair_hyphenation(text), text)


# ---------------------------------------------------------------------------
# Page splitting & section classification
# ---------------------------------------------------------------------------

class TestPageSplitting(unittest.TestCase):
    def test_split_pages(self):
        text = "--- PAGE 1 ---\nalpha\n--- PAGE 2 ---\nbeta\ngamma"
        pages = x.split_pages(text)
        self.assertEqual(pages, {1: "alpha", 2: "beta\ngamma"})

    def test_classify_handbook_pages(self):
        pages = {
            1: "body one",
            2: "body two",
            5: "G-3\nsome glossary text",
            6: "G-4\nmore glossary text",
            7: "I-1\nindex text",
            8: "I-2\nmore index text",
        }
        sections = x.classify_handbook_pages(pages)
        self.assertEqual(sections["glossary"], [5, 6])
        self.assertEqual(sections["index"], [7, 8])
        self.assertEqual(sections["body"], [1, 2])

    def test_classify_without_glossary_markers(self):
        pages = {1: "a", 2: "b"}
        sections = x.classify_handbook_pages(pages)
        self.assertEqual(sections["body"], [1, 2])
        self.assertEqual(sections["glossary"], [])

    def test_pages_to_text_joins_selected(self):
        pages = {5: "G-3\nhead", 6: "G-4\ntail"}
        text = x.pages_to_text(pages, [5, 6])
        self.assertIn("head", text)
        self.assertIn("tail", text)


# ---------------------------------------------------------------------------
# Glossary parser: line-anchored entries + LIS ordering
# ---------------------------------------------------------------------------

class TestGlossaryParser(unittest.TestCase):
    def test_longest_increasing_indices_is_maximal(self):
        keys = ["aileron", "altimeter", "brake", "airframe"]
        idx = x.longest_increasing_indices(keys)
        subseq = [keys[i] for i in idx]
        # strictly increasing
        self.assertEqual(subseq, sorted(subseq))
        self.assertEqual(len(set(subseq)), len(subseq))
        # maximal: the only length-3 increasing run here
        self.assertEqual(len(idx), 3)
        self.assertEqual(subseq, ["aileron", "altimeter", "brake"])

    def test_longest_increasing_empty(self):
        self.assertEqual(x.longest_increasing_indices([]), [])

    def test_looks_like_headword(self):
        self.assertTrue(x.looks_like_headword("Aileron"))
        self.assertTrue(x.looks_like_headword("Fuel injector"))
        self.assertFalse(x.looks_like_headword("the"))          # stopword
        self.assertFalse(x.looks_like_headword("lowercase start"))   # caps start
        # more than HEADWORD_MAX_WORDS words
        self.assertFalse(x.looks_like_headword(
            "Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India"))

    def test_parse_glossary_drops_out_of_order_fragment(self):
        text = (
            "G-5\n"
            "Aileron. A flight control surface on the wing.\n"
            "Altimeter. An instrument that indicates altitude.\n"
            "Brake. A device that slows the aircraft.\n"
            "Airframe. The structural body of the aircraft.\n"
        )
        entries = x.parse_glossary(text)
        terms = [e["term"] for e in entries]
        # 'Airframe' sorts before 'Altimeter' but appears after 'Brake';
        # LIS keeps the alphabetized chain and drops the fragment.
        self.assertEqual(terms, ["Aileron", "Altimeter", "Brake"])

    def test_parse_glossary_extracts_acronym_expansion(self):
        text = (
            "G-9\n"
            "ADC. Air Data Computer. Computes and provides air data.\n"
        )
        entries = x.parse_glossary(text)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["term"], "ADC")
        self.assertEqual(entries[0]["expansion"], "Air Data Computer")

    def test_acronym_from_glossary_entry_prefix_form(self):
        entry = {"term": "AD (Airworthiness Directive)",
                 "definition": "", "expansion": None}
        out = x.acronym_from_glossary_entry(entry)
        self.assertIn(("AD", "Airworthiness Directive"), out)

    def test_acronym_from_glossary_entry_paren_form(self):
        entry = {"term": "Buttock line (BL)",
                 "definition": "", "expansion": None}
        out = x.acronym_from_glossary_entry(entry)
        self.assertEqual(out, [("BL", "Buttock line")])

    def test_acronym_from_glossary_entry_shape_with_expansion(self):
        entry = {"term": "FADEC", "definition": "x",
                 "expansion": "Full Authority Digital Engine Control"}
        out = x.acronym_from_glossary_entry(entry)
        self.assertEqual(out,
                         [("FADEC", "Full Authority Digital Engine Control")])


# ---------------------------------------------------------------------------
# Index parser
# ---------------------------------------------------------------------------

class TestIndexParser(unittest.TestCase):
    def test_parse_index_basic(self):
        text = (
            "--- PAGE 7 ---\n"
            "I-1\n"
            "Aileron ....... 12-3\n"
            "Altimeter ....... 15-7\n"
            "See Aileron ....... 12-3\n"
            "American wire gauge (AWG ....... 20-1\n"
        )
        entries = x.parse_index(text)
        terms = [e["term"] for e in entries]
        self.assertIn("Aileron", terms)
        self.assertIn("Altimeter", terms)
        # unbalanced paren repaired
        self.assertIn("American wire gauge (AWG)", terms)
        # cross-reference stub dropped
        self.assertNotIn("See Aileron", terms)
        aileron = next(e for e in entries if e["term"] == "Aileron")
        self.assertEqual(aileron["chapter"], 12)


# ---------------------------------------------------------------------------
# PCG parser: U+2212 line-anchored terminators
# ---------------------------------------------------------------------------

class TestPcgParser(unittest.TestCase):
    def test_parse_pcg_terminators_and_internal_hyphens(self):
        text = (
            "--- PAGE 1 ---\n"
            "change bars and front matter only\n"
            "--- PAGE 3 ---\n"
            "ABEAM\u2212 An aircraft is abeam a fix when perpendicular.\n"
            "ACCELERATE-STOP DISTANCE AVAILABLE\u2212 Distance to accelerate and stop.\n"
        )
        entries = x.parse_pcg(text)
        terms = [e["term"] for e in entries]
        # front matter (page <= 2) skipped
        self.assertNotIn("change", " ".join(terms).lower())
        self.assertIn("ABEAM", terms)
        # internal hyphens preserved, entry not split
        self.assertIn("ACCELERATE-STOP DISTANCE AVAILABLE", terms)

    def test_parse_pcg_icao_flag(self):
        text = (
            "--- PAGE 3 ---\n"
            "ALTIMETER [ICAO]\u2212 An instrument indicating altitude.\n"
        )
        entries = x.parse_pcg(text)
        self.assertEqual(len(entries), 1)
        self.assertTrue(entries[0]["icao"])
        self.assertEqual(entries[0]["term"], "ALTIMETER")

    def test_parse_pcg_skips_page_furniture(self):
        text = (
            "--- PAGE 3 ---\n"
            "PCG 3-1\n"
            "Pilot/Controller Glossary\n"
            "12/31/25\n"
            "ZULU\u2212 Coordinated universal time.\n"
        )
        entries = x.parse_pcg(text)
        terms = [e["term"] for e in entries]
        self.assertEqual(terms, ["ZULU"])

    def test_title_case_pcg_term(self):
        self.assertEqual(x.title_case_pcg_term("AIRMET"), "Airmet")
        self.assertEqual(x.title_case_pcg_term("VOR"), "VOR")     # protected
        self.assertEqual(x.title_case_pcg_term("METAR"), "METAR")  # protected
        self.assertEqual(x.title_case_pcg_term("ILS-9"), "ILS-9")  # has digit


# ---------------------------------------------------------------------------
# Acronym shape / pair scanning
# ---------------------------------------------------------------------------

class TestAcronymShape(unittest.TestCase):
    def test_valid_acronym(self):
        self.assertTrue(x.valid_acronym("FADEC"))
        self.assertTrue(x.valid_acronym("AD"))
        self.assertFalse(x.valid_acronym("A"))       # too short
        self.assertFalse(x.valid_acronym("abc"))     # not all caps
        self.assertFalse(x.valid_acronym("A"))       # single letter

    def test_is_valid_acronym_blocklist(self):
        self.assertTrue(x.is_valid_acronym("FADEC"))
        self.assertFalse(x.is_valid_acronym("THE"))  # blocklisted word
        self.assertFalse(x.is_valid_acronym("A"))
        self.assertFalse(x.is_valid_acronym("abc"))

    def test_valid_expansion(self):
        self.assertTrue(
            x.valid_expansion("Full Authority Digital Engine Control"))
        self.assertFalse(x.valid_expansion("AB"))          # too short
        self.assertFalse(x.valid_expansion("Figure 3"))    # furniture
        self.assertFalse(x.valid_expansion("ABC DEF"))     # all caps

    def test_looks_like_airport_code(self):
        self.assertTrue(x.looks_like_airport_code("KLAX", "Los Angeles"))
        self.assertFalse(x.looks_like_airport_code("FADEC", "Full Authority"))

    def test_scan_pairs_expansion_then_acronym(self):
        pairs = x.scan_acronym_pairs("Airworthiness Directive (AD) applies.")
        self.assertIn(("AD", "Airworthiness Directive"), pairs)

    def test_scan_pairs_acronym_then_expansion(self):
        pairs = x.scan_acronym_pairs(
            "FADEC (Full Authority Digital Engine Control) manages fuel.")
        self.assertIn(
            ("FADEC", "Full Authority Digital Engine Control"), pairs)

    def test_scan_pairs_rejects_airport_code(self):
        pairs = x.scan_acronym_pairs("Los Angeles (KLAX) is busy.")
        self.assertNotIn("KLAX", {acr for acr, _ in pairs})

    def test_count_acronym_tokens(self):
        counts = x.count_acronym_tokens("Use the VOR and the VOR again, plus ILS.")
        self.assertEqual(counts["VOR"], 2)
        self.assertEqual(counts["ILS"], 1)


# ---------------------------------------------------------------------------
# Standalone acronym quality filter
# ---------------------------------------------------------------------------

class TestStandaloneAcronymFilter(unittest.TestCase):
    # Controlled dictionary + corpus stats for deterministic behavior.
    DICT = {"voltage", "hot", "manual", "accelerate", "brake", "advisory",
            "aircraft", "snap", "on", "not", "and", "procedure",
            "organization", "navigation"}
    NONCAP = Counter({"airspace": 200, "airborne": 60, "voltage": 50})
    FREQ_WORDS = {"procedure", "organization", "navigation", "voltage"}

    def _ok(self, acr):
        return x.is_standalone_acronym(acr, self.NONCAP, self.FREQ_WORDS)

    def test_keeps_real_acronyms(self):
        with patched_dictionary(self.DICT):
            for acr in ["FADEC", "STOL", "IDG", "ITT", "PFD", "VOR", "ACC"]:
                self.assertTrue(self._ok(acr), f"{acr} should be kept")

    def test_rejects_english_words(self):
        with patched_dictionary(self.DICT):
            for acr in ["VOLTAGE", "HOT", "MANUAL"]:
                self.assertFalse(self._ok(acr), f"{acr} should be rejected")

    def test_rejects_common_noncap_headings(self):
        with patched_dictionary(self.DICT):
            self.assertFalse(self._ok("AIRSPACE"))   # noncap 200 >= 5
            self.assertFalse(self._ok("AIRBORNE"))   # noncap 60 >= 5

    def test_rejects_part_numbers_and_models(self):
        with patched_dictionary(self.DICT):
            self.assertFalse(self._ok("AN310"))      # digit run / AN nomen
            self.assertFalse(self._ok("C-5A"))       # aircraft model
            self.assertFalse(self._ok("KDEN"))       # airport code

    def test_rejects_truncation_fragments(self):
        with patched_dictionary(self.DICT):
            self.assertFalse(self._ok("NIZATION"))   # suffix of organization
            self.assertFalse(self._ok("NAVIGAT"))    # prefix of navigation

    def test_rejects_doubled_blocks(self):
        with patched_dictionary(self.DICT):
            self.assertFalse(self._ok("KCOSKCOS"))

    def test_rejects_hyphenated_english(self):
        with patched_dictionary(self.DICT):
            self.assertFalse(self._ok("SNAP-ON"))
            self.assertFalse(self._ok("NOT-AND"))

    def test_rejects_short_and_punctuated(self):
        with patched_dictionary(self.DICT):
            self.assertFalse(self._ok("AB"))     # 2 letters
            self.assertFalse(self._ok("AC-"))    # trailing hyphen
            self.assertFalse(self._ok("ALTITUDE/"))  # trailing slash

    def test_graceful_without_dictionary(self):
        # Empty dictionary => English check is a no-op; the token is kept
        # (frequency/noncap filters still apply). Must not raise.
        empty_noncap = Counter()
        with patched_dictionary(set()):
            self.assertTrue(
                x.is_standalone_acronym("HOT", empty_noncap, set()))

    def test_word_stems(self):
        self.assertIn("brake", x.word_stems("brakes"))
        self.assertIn("advisory", x.word_stems("advisories"))
        self.assertIn("airman", x.word_stems("airmen"))

    def test_is_english_word_with_controlled_dict(self):
        with patched_dictionary({"brake", "advisory"}):
            self.assertTrue(x.is_english_word("brakes"))
            self.assertTrue(x.is_english_word("advisories"))
            self.assertFalse(x.is_english_word("fadec"))


class TestBuildWordStats(unittest.TestCase):
    def test_build_word_stats(self):
        text = "The voltage is high. FIDEC is a module. voltage again."
        noncap, freq_words = x.build_word_stats([text])
        # 'voltage' appears once in caps (excluded) and twice mixed/lower
        self.assertEqual(noncap["voltage"], 2)
        # 'FIDEC' is all-caps only -> not counted in noncap
        self.assertNotIn("fadec", noncap)
        # nothing reaches the truncation-seed frequency
        self.assertEqual(freq_words, set())


# ---------------------------------------------------------------------------
# Curated-source acronym plausibility gate
# ---------------------------------------------------------------------------

class TestPlausibleAcronym(unittest.TestCase):
    def test_keeps_word_acronyms(self):
        # Curated sources legitimately contain acronyms that spell words.
        for acr in ["CAT", "STAR", "NASA", "NAVAID", "MOSFET", "TIT", "BITE"]:
            self.assertTrue(x.is_plausible_acronym(acr), f"{acr} should pass")

    def test_rejects_part_numbers(self):
        for acr in ["AN6225", "MS28889", "PA-34-200", "MIL-H-5606"]:
            self.assertFalse(x.is_plausible_acronym(acr),
                             f"{acr} should be rejected")

    def test_rejects_chemical_formulas(self):
        for acr in ["CF3CFH2", "K2CO3", "CO2"]:
            self.assertFalse(x.is_plausible_acronym(acr),
                             f"{acr} should be rejected")

    def test_rejects_punctuation_and_doubling(self):
        self.assertFalse(x.is_plausible_acronym("MONITOR-"))
        self.assertFalse(x.is_plausible_acronym("KCOSKCOS"))

    def test_rejects_invalid_shape(self):
        self.assertFalse(x.is_plausible_acronym("abc"))
        self.assertFalse(x.is_plausible_acronym("A"))


# ---------------------------------------------------------------------------
# ATA chapter & subject classification
# ---------------------------------------------------------------------------

class TestAtaClassification(unittest.TestCase):
    def test_term_keyword_hit(self):
        self.assertEqual(
            x.assign_ata("carburetor", "", "FAA-H-8083-32B", None),
            "ATA 73")
        self.assertEqual(
            x.assign_ata("spark plug", "", "FAA-H-8083-32B", None),
            "ATA 74")

    def test_context_keyword_hit(self):
        result = x.assign_ata("widget", "check the lubrication oil system",
                              "FAA-H-8083-32B", None)
        self.assertEqual(result, "ATA 79")

    def test_default_when_no_signal(self):
        self.assertEqual(
            x.assign_ata("zzzqqqxx", "", "FAA-H-8083-30B", None,
                         default="ATA 00"),
            "ATA 00")

    def test_assign_subject_single_evidence(self):
        self.assertEqual(
            x.assign_subject("x", "", {"Powerplant"}, {}), "Powerplant")

    def test_assign_subject_book_counts_fallback(self):
        expected = x.SOURCE_SUBJECT["FAA-H-8083-32B"]
        self.assertEqual(
            x.assign_subject("zzzqqqxx", "", set(),
                             {"FAA-H-8083-32B": 5}),
            expected)

    def test_assign_subject_default_general(self):
        self.assertEqual(x.assign_subject("zzzqqqxx", "", set(), {}),
                         "General")


# ---------------------------------------------------------------------------
# Term quality gate
# ---------------------------------------------------------------------------

class TestTermQualityGate(unittest.TestCase):
    def test_accepts_real_terms(self):
        self.assertTrue(x.is_valid_term("Aileron"))
        self.assertTrue(x.is_valid_term("fuel injector"))

    def test_rejects_stopwords_and_junk(self):
        self.assertFalse(x.is_valid_term("the"))
        self.assertFalse(x.is_valid_term("Figure 3-12"))
        self.assertFalse(x.is_valid_term("Table 2"))
        self.assertFalse(x.is_valid_term("http://example.com"))
        self.assertFalse(x.is_valid_term("12345"))
        self.assertFalse(x.is_valid_term("see also"))
        self.assertFalse(x.is_valid_term("ab"))     # too short


# ---------------------------------------------------------------------------
# Record finalization & JSONL writer
# ---------------------------------------------------------------------------

class TestRecordsAndWriter(unittest.TestCase):
    def test_finalize_term_record_schema(self):
        rec = x.make_term_record("Aileron", "FAA-H-8083-30B",
                                 x.PRIORITY_GLOSSARY,
                                 definition="A flight control surface.")
        out = x.finalize_term_records([rec])
        self.assertEqual(len(out), 1)
        self.assertEqual(set(out[0].keys()), FINAL_TERM_KEYS)
        self.assertEqual(out[0]["type"], "term")
        self.assertTrue(out[0]["fromGlossary"])
        self.assertTrue(out[0]["ataChapter"].startswith("ATA"))
        self.assertIn(out[0]["subject"], {"General", "Airframe", "Powerplant"})

    def test_finalize_term_dedupes(self):
        r1 = x.make_term_record("Fuel injector", "FAA-H-8083-30B",
                                x.PRIORITY_BODY, freq=3)
        r2 = x.make_term_record("fuel injector", "FAA-H-8083-31B",
                                x.PRIORITY_BODY, freq=5)
        out = x.finalize_term_records([r1, r2])
        self.assertEqual(len(out), 1)

    def test_finalize_acronym_record_schema(self):
        acronym_map = {
            "FADEC": {
                "acronym": "FADEC",
                "expansions": Counter({"Full Authority Digital Engine Control": 2}),
                "context": "The FADEC controls fuel metering.",
                "sources": Counter({"FAA-H-8083-32B": 1}),
                "fromGlossary": False,
                "pairFreq": 2,
                "freq": 4,
                "by_book": {"FAA-H-8083-32B": 4},
            },
        }
        out = x.finalize_acronym_records(acronym_map)
        self.assertEqual(len(out), 1)
        self.assertEqual(set(out[0].keys()), FINAL_TERM_KEYS)
        self.assertEqual(out[0]["type"], "acronym")
        self.assertEqual(out[0]["term"], "FADEC")
        self.assertEqual(out[0]["expansion"],
                         "Full Authority Digital Engine Control")
        self.assertTrue(out[0]["ataChapter"].startswith("ATA"))

    def test_write_jsonl_roundtrip(self):
        records = [
            {"term": "Aileron", "type": "term", "expansion": None,
             "subject": "Airframe", "ataChapter": "ATA 27",
             "source": "FAA-H-8083-31B", "frequency": 3,
             "fromGlossary": True, "contextSnippet": "A control surface."},
            {"term": "AD", "type": "acronym",
             "expansion": "Airworthiness Directive", "subject": "General",
             "ataChapter": "ATA 00", "source": "FAA-H-8083-30B",
             "frequency": 12, "fromGlossary": False,
             "contextSnippet": "An AD was issued."},
        ]
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "out.jsonl"
            x.write_jsonl(path, records)
            lines = path.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 2)
            parsed = [json.loads(ln) for ln in lines]
            self.assertEqual(parsed[0]["term"], "Aileron")
            self.assertEqual(parsed[1]["expansion"], "Airworthiness Directive")
            # every line is valid JSON with the final schema keys
            for rec in parsed:
                self.assertEqual(set(rec.keys()), FINAL_TERM_KEYS)


if __name__ == "__main__":
    unittest.main()