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


def measure(part, arm):
    follow = arm in ("next", "turns")
    control = "next" if follow else "ranked"

    def ids(r, name):
        return set(r[name]["ranks"] + (r["ranked"]["ranks"] if follow else []))

    def complete(r, name):
        return set(r["gold"]) <= ids(r, name)

    return dict(
        returned=sum(len(r[arm]["ranks"]) for r in part),
        wrong=sum(people[i] != people[r["gold"][0]] for r in part for i in r[arm]["ranks"]),
        partial=sum(r[arm]["partial"] for r in part),
        bytes=sum(r[arm]["bytes"] for r in part),
        any=sum(bool(set(r["gold"]) & ids(r, arm)) for r in part),
        all=sum(complete(r, arm) for r in part),
        gained=sum(complete(r, arm) and not complete(r, control) for r in part),
        lost=sum(complete(r, control) and not complete(r, arm) for r in part),
    )


for group in ["overall", *dict.fromkeys(r["task"] for r in rows)]:
    part = [r for r in rows if group in ("overall", r["task"])]
    scores = {name: measure(part, name) for name in ("ranked", "filtered", "browse", "mixed", "next", "turns")}
    print(json.dumps(dict(group=group, n=len(part), **scores)))
