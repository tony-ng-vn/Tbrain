"""Count only the MCP text visible to the agent, never the structured copy."""
import json
import math
import sys
import tiktoken

encoder = tiktoken.get_encoding("o200k_base")
samples = {}
for line in sys.stdin:
    row = json.loads(line)
    for arm in ["prior", "cited"]:
        row[arm]["tokens"] = sum(len(encoder.encode_ordinary(text)) for text in row[arm].pop("text"))
    samples.setdefault((row["fixture"], row["limit"]), []).append(row)


def stats(rows, arm):
    times = sorted(r[arm]["ms"] for r in rows)
    result = {k: sum(r[arm][k] for r in rows) for k in ["calls", "sql", "bytes", "tokens"]}
    for percentile in [50, 95]:
        result[f"p{percentile}_ms"] = round(times[math.ceil(len(times)*percentile/100)-1], 2)
    return result


assert samples
for (fixture, limit), rows in samples.items():
    assert [r["group"] for r in rows] == list(range(33 if fixture == "LoCoMo" else 12))
    print(json.dumps(dict(fixture=fixture, limit=limit, groups=len(rows),
        hits=sum(row["hits"] for row in rows), passages=sum(row["passages"] for row in rows),
        faster=sum(row["prior"]["ms"] > row["cited"]["ms"] for row in rows),
        smaller=sum(row["prior"]["tokens"] > row["cited"]["tokens"] for row in rows),
        prior=stats(rows,"prior"), cited=stats(rows,"cited")), separators=(",",":")))
