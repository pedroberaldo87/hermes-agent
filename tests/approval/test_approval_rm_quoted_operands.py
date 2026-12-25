"""`rm` recursive flags that follow a quoted or partly quoted operand still ask for approval."""

from approval.gate import detect_dangerous_command


class TestDetectDangerousRm:
    def test_rm_flags_after_quoted_operands_detected(self):
        # A quote wraps an operand, it does not end the command.
        for cmd in (
            'rm "notes" -rf',
            'rm "$HOME/notes" -rf',
            "rm 'My Notes' -r -f",
            'rm "build" "dist" --recursive',
        ):
            assert detect_dangerous_command(cmd)[0] is True, f"{cmd!r} should require approval"
        for cmd in ('rm "a" -- -rf', 'rm "a -rf b"', 'echo "rm me"; ls "x" -r'):
            assert detect_dangerous_command(cmd)[0] is False, f"{cmd!r} is not a recursive delete"

    def test_rm_flags_after_glued_quote_detected(self):
        for cmd in (
            'rm build/"a b" -rf',
            "rm build/'a b' -rf",
            'rm $HOME/"x y" -rf',
            'rm ~/"My Docs" -rf',
            'rm a"b" -rf',
        ):
            assert detect_dangerous_command(cmd)[0] is True, f"{cmd!r} should require approval"
        # Here the glued quote closes prose, so it must not open an operand.
        for cmd in ('git commit -m "rm old" -m "pass -r"', 'echo "rm me";ls "x" -r'):
            assert detect_dangerous_command(cmd)[0] is False, f"{cmd!r} is not a recursive delete"
