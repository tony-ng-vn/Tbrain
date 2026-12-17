"""Count one compact JSON response per call, without prompt or envelope."""
from collections import defaultdict
import json
import sys

import tiktoken

encoder = tiktoken.get_encoding("o200k_base")
samples = defaultdict(list)
arms = ("full", "three", "relative")
for line in sys.stdin:
    row = json.loads(line)
    for arm in arms:
        value = row[arm]
        value["tokens"] = len(encoder.encode_ordinary(value.pop("text")))
        value["precision"] = value["relevant"] / max(1, value["hits"])
        value["complete"] = int(value["relevant"] == row["needed"])
    row["extra"] = len(encoder.encode_ordinary(row.pop("continuation", "")))
    samples[row["sample"]].append(row)

for sample, rows in samples.items():
    assert len(set(r["index"] for r in rows)) == len(rows)
    result = {"sample": sample, "questions": len(rows)}
    for arm in arms:
        stats = {k: sum(r[arm][k] for r in rows) for k in rows[0][arm]}
        stats["precision"] = round(stats["precision"] * 100 / len(rows), 3)
        result[arm] = stats
    result["gained_vs_three"] = sum(r["relative"]["complete"] > r["three"]["complete"] for r in rows)
    result["lost_vs_three"] = sum(r["relative"]["complete"] < r["three"]["complete"] for r in rows)
    result["continuations"] = sum(r["extra"] > 0 for r in rows)
    result["extra_tokens"] = sum(r["extra"] for r in rows)
    print(json.dumps(result, separators=(",", ":")))
