"""Compare complete flat replays without retaining corpus text or ranks."""
import json
import sys
from pathlib import Path

import pyarrow.parquet as pq

directory, before, after = map(Path, sys.argv[1:])
people = pq.read_table(directory / "corpus.parquet", columns=["persona"])["persona"].to_pylist()
runs = [[json.loads(line) for line in file.read_text().splitlines()] for file in (before, after)]
for i, (a, b) in enumerate(zip(*runs, strict=True)):
    assert a["index"] == b["index"] == i
    assert all(a[key] == b[key] for key in ("gold", "task", "matched"))
    for r in (a, b):
        assert set(r["ranks"]) <= set(r["candidates"])
        assert len(set(r["ranks"])) == min(50, len(r["candidates"]))
        assert len(set(r["candidates"])) == len(r["candidates"]) <= 512
        assert set(r["matched"]) <= set(r["gold"])
assert len(runs[0]) == 360


def count(rows):
    def hits(k):
        return {r["index"] for r in rows if set(r["gold"]) & set(r["ranks"][:k])}

    return dict(match=sum(bool(r["matched"]) for r in rows),
                candidates=sum(bool(set(r["gold"]) & set(r["candidates"])) for r in rows),
                first=len(hits(1)), ten=len(hits(10)), fifty=len(hits(50)),
                complete=sum(set(r["gold"]) <= set(r["ranks"][:10]) for r in rows),
                wrong=sum(people[j] != people[r["gold"][0]] for r in rows for j in r["ranks"]),
                hits=hits(10))


for group in ("overall", *dict.fromkeys(r["task"] for r in runs[0])):
    a, b = [count([r for r in run if group in ("overall", r["task"])]) for run in runs]
    old, new = a.pop("hits"), b.pop("hits")
    print(json.dumps(dict(task=group, before=a, after=b, gained=len(new-old), lost=len(old-new))))
