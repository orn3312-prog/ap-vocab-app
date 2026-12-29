"""Pipeline core for the FAA A&P Mechanic vocabulary app.

The package is deliberately dependency free: only the Python 3.9 standard
library is used so the pipeline runs on a stock macOS ``/usr/bin/python3``.

Modules
-------
``schema``
    Canonical taxonomy loading plus batch record validation.
``dedup_and_merge``
    Batch discovery, term normalisation, deterministic merge and ID assignment.
``build_dist``
    Distribution builder (manifest, index, chunks, optional ``app/data`` sync).
``stats_report``
    Coverage / quality reporting over a built distribution.
"""
from __future__ import annotations

from pipeline.schema import (
    FieldError,
    RecordError,
    SchemaValidationError,
    Taxonomy,
    TaxonomyError,
    load_taxonomy,
    validate_record,
    validate_records,
)

__all__ = [
    "FieldError",
    "RecordError",
    "SchemaValidationError",
    "Taxonomy",
    "TaxonomyError",
    "load_taxonomy",
    "validate_record",
    "validate_records",
]