"""Count compact JSON once per request and response. Keep passage text local."""
import json
import sys
from collections import defaultdict
from math import ceil
from statistics import median

import tiktoken

encoder = tiktoken.get_encoding("o200k_base")
groups = defaultdict(list)


def tokens(payloads):
    return sum(len(encoder.encode_ordinary(json.dumps(p, ensure_ascii=False, separators=(",", ":")))) for p in payloads)


for line in sys.stdin:
    row = json.loads(line)
    groups[row["width"]].append(row)
    for name in ("fixed", "shared"):
        arm = row[name]
        arm["calls"] = len(arm["requests"])
        for key in ("requests", "responses"):
            arm[key] = tokens(arm.pop(key))

for width, rows in groups.items():
    assert [row["index"] for row in rows] == list(range(360))
    result = dict(pool=sys.argv[1], width=width, faster=sum(r["shared"]["ms"] < r["fixed"]["ms"] for r in rows))
    for name in ("fixed", "shared"):
        times = sorted(r[name]["ms"] for r in rows)
        result[name] = {key: sum(r[name][key] for r in rows) for key in ("calls", "requests", "responses", "partial")}
        result[name].update(
            hits=sum(len(r[name]["ranks"]) for r in rows),
            any=sum(bool(set(r["gold"]) & set(r[name]["ranks"])) for r in rows),
            complete=sum(set(r["gold"]) <= set(r[name]["ranks"]) for r in rows),
            with_leads=sum(set(r["gold"]) <= set(r[name]["ranks"] + r["leads"][:width]) for r in rows),
            p50=round(median(times), 3),
            p95=round(times[ceil(.95*len(times))-1], 3),
        )
    print(json.dumps(result, separators=(",", ":")))
