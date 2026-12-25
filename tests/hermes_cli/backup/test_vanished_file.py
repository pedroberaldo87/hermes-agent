"""Regression for #144066: a file deleted between the scan and the archive step."""

import zipfile
from pathlib import Path

from hermes_cli.backup import _write_zip_entries


def test_write_zip_entries_skips_a_file_deleted_after_the_scan(tmp_path):
    """A short-lived file gone by archive time is not a failed backup."""
    kept = tmp_path / "kept.json"
    kept.write_text("{}")
    files = [(tmp_path / "gone.json", Path("gone.json")), (kept, Path("kept.json"))]
    errors = []
    with zipfile.ZipFile(tmp_path / "out.zip", "w") as zf:
        _write_zip_entries(
            zf, files, tmp_path / "out.zip", on_db_failure=errors.append,
            on_error=lambda rel, exc: errors.append(rel), on_progress=lambda i: None, track_bytes=True)
        assert zf.namelist() == ["kept.json"]
    assert errors == []
