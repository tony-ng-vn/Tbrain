"""Score only after retrieval, using the persona field from the verified public corpus."""
import hashlib
import json
import sys
from pathlib import Path

import pyarrow.parquet as pq

corpus = Path(sys.argv[1]) / "corpus.parquet"
assert hashlib.sha256(corpus.read_bytes()).hexdigest() == "8136de70e4d97645747bb1f3b97b55213c6a7c2061f3db4493bf3581a0f3b8a8"
people = pq.read_table(corpus, columns=["persona"])["persona"].to_pylist()
rows = [json.loads(line) for line in Path(sys.argv[2]).read_text().splitlines()]
assert [r["index"] for r in rows] == list(range(360))


def found(r, arm, k=10):
    return bool(set(r[arm][:k]).intersection(r["gold"]))


def measure(part, arm):
    full = lambda r: set(r["gold"]) <= set(r[arm])
    wrong = sum(people[i] != people[r["gold"][0]] for r in part for i in r[arm])
    return dict(returned=sum(len(r[arm]) for r in part), wrong=wrong,
                first=sum(found(r, arm, 1) for r in part), hits=sum(found(r, arm) for r in part),
                complete=sum(full(r) for r in part),
                combined=sum(set(r["gold"]) <= set(r["leads"] + r[arm]) for r in part))


for group in ["overall", *dict.fromkeys(r["task"] for r in rows)]:
    part = [r for r in rows if group in ("overall", r["task"])]
    result = {arm: measure(part, arm) for arm in ("broad", "scoped")}
    gained = sum(found(r, "scoped") and not found(r, "broad") for r in part)
    lost = sum(found(r, "broad") and not found(r, "scoped") for r in part)
    print(json.dumps(dict(group=group, n=len(part), **result, gained=gained, lost=lost)))
