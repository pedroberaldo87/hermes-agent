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
    [block] = [b for b in re.findall(r"^```python\n(.*?)^```", text, re.MULTILINE | re.DOTALL)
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


def test_parallel_example_gives_each_batch_its_own_absolute_segment(tmp_path, monkeypatch):
    text = (REFERENCES / "optimization.md").read_text(encoding="utf-8")
    [block] = [b for b in re.findall(r"^```python\n(.*?)^```", text, re.MULTILINE | re.DOTALL)
               if "pool.starmap(render_batch" in b]

    class InlinePool:
        def __init__(self, processes):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def starmap(self, fn, args):
            return [fn(*a) for a in args]

    monkeypatch.chdir(tmp_path)
    namespace = {
        "multiprocessing": SimpleNamespace(Pool=InlinePool),
        "detect_hardware": lambda: {"workers": 4},
        "n_frames": 10, "features": {}, "workdir": ".",
        "render_batch": lambda batch_id, start, end, features, seg_path: seg_path,
    }
    exec(block, namespace)

    segments = namespace["segments"]
    assert len(set(segments)) == len(segments) == 4
    assert all(os.path.isabs(p) for p in segments)
