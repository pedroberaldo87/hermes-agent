"""trajectory_compressor must never overwrite the dataset it reads."""

import pytest

import trajectory_compressor as tc


@pytest.mark.parametrize("run_mode", ["file", "dir"])
def test_output_aliasing_input_is_refused(tmp_path, monkeypatch, run_mode):
    data = tmp_path / "data"
    data.mkdir()
    source = data / "set.jsonl"
    original = '{"conversations": []}\n{"conversations": []}\n'
    source.write_text(original, encoding="utf-8")

    class _Compressor:
        def __init__(self, config):
            pass

        def process_directory(self, input_dir, output_dir):
            pytest.fail("compression started on an in-place run")

    monkeypatch.setattr(tc, "TrajectoryCompressor", _Compressor)
    if run_mode == "file":
        tc._run_file_mode(source, str(data / ".." / "data" / "set.jsonl"), tc.CompressionConfig(), 50.0, 42, False)
    else:
        tc._run_dir_mode(data, str(data), tc.CompressionConfig(), 50.0, 42, False)

    assert source.read_text(encoding="utf-8") == original
