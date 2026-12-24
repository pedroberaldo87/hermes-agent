"""The ascii-video parallel-encoding example must hand the concat step one path per batch."""

from __future__ import annotations

import io
import os
import re
from pathlib import Path
from types import SimpleNamespace

REFERENCES = Path(__file__).resolve().parents[2] / "skills/creative/ascii-video/references"


def test_render_batch_returns_the_segment_it_wrote(tmp_path):
    text = (REFERENCES / "architecture.md").read_text(encoding="utf-8")
    [block] = [b for b in re.findall(r"^```python\n(.*?)^```", text, re.M | re.S)
               if "def render_batch(" in b]
    encoder = SimpleNamespace(stdin=io.BytesIO(), wait=lambda: 0, returncode=0)
    namespace = {
        "os": os,
        "subprocess": SimpleNamespace(Popen=lambda *a, **k: encoder, PIPE=-1, DEVNULL=-3),
        "Renderer": object, "VW": 4, "VH": 2, "FPS": 24, "workdir": str(tmp_path),
    }
    exec(block, namespace)

    seg_path = str(tmp_path / "seg_000000.mp4")
    assert namespace["render_batch"](0, 0, 0, {}, seg_path) == seg_path
