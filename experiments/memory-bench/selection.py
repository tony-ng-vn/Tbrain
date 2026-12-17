"""Apply saved one-based choices only after retrieval, with a digest guard."""
import hashlib
import json
import sys
from math import ceil
from pathlib import Path
from statistics import median

data = Path(__file__).with_name("data")
control = {r["id"]: r for r in map(json.loads, (data / "episodes.jsonl").read_text().splitlines())}
choices = json.loads((data / "agent-picks.json").read_text())
rows = []
for r in map(json.loads, sys.stdin):
    key, order, page = r["id"], r["positions"], r["page"]
    ref = control.pop(key)
    assert ref["split"] == r["split"]
    ids = [page["passages"][i]["id"] for i in page["pages"][0]["matches"]]
    assert len(ids) == len(set(ids)) == len(order) == len(set(order))
    selected = order[:5]
    if key in choices:
        choice = choices.pop(key)
        assert r["split"] == "reserved"
        assert hashlib.sha256("|".join(ids).encode()).hexdigest() == choice["digest"]
        picks = choice["picks"]
        assert len(picks) == len(set(picks)) == 5 and min(picks) >= 1 and max(picks) <= len(ids)
        selected = [order[i-1] for i in picks]
    gold = set(ref["gold"])
    r["old"] = len(gold.intersection(order[:5]))
    r["new"] = len(gold.intersection(selected))
    r["required"] = len(gold)
    rows.append(r)
assert len(rows) == 470 and not choices and not control


def timing(key, arm):
    times = sorted(r[key][arm]["ms"] for r in rows)
    return dict(bytes=sum(r[key][arm]["bytes"] for r in rows),
                median=round(median(times), 3), p95=round(times[ceil(.95*len(times))-1], 3))


for key in ("metrics", "browse"):
    print(json.dumps(dict(search="episodes" if key == "metrics" else "browse",
                          hits=sum(len(r["positions"]) if key == "metrics" else r["turns"] for r in rows),
                          faster=sum(r[key][0]["ms"] > r[key][1]["ms"] for r in rows),
                          before=timing(key, 0), after=timing(key, 1))))
for split in ("dev", "reserved"):
    part = [r for r in rows if r["split"] == split]
    print(json.dumps(dict(split=split, n=len(part), required=sum(r["required"] for r in part),
                          found=[sum(r[a] for r in part) for a in ("old", "new")],
                          complete=[sum(r[a] == r["required"] for r in part) for a in ("old", "new")],
                          gained=sum(r["old"] < r["required"] == r["new"] for r in part),
                          lost=sum(r["new"] < r["required"] == r["old"] for r in part))))
