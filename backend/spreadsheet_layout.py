from collections.abc import Sequence
from textwrap import wrap


def wrapped_row_height(values: Sequence[object], widths: Sequence[int]) -> float:
    lines = max(
        sum(max(1, len(wrap(line, width=width - 4))) for line in str(value or "").split("\n"))
        for value, width in zip(values, widths, strict=True)
    )
    return min(409, max(28, lines * 16 + 10))
