"""Score follow-ups only after the searches and citation checks."""
import json
import sys
from statistics import median

rows = [json.loads(line) for line in sys.stdin]
assert [r["index"] for r in rows] == list(range(360))
for arm in ["before", "after"]:
    for r in rows:
        page = r[arm]["ranks"]
        prior = set(r["prior"])
        assert len(set(page)) == len(page) <= 40
        r[arm]["new"] = len(set(page) - prior)
        if arm == "after":
            assert not prior.intersection(page)
        seen = prior.union(page)
        r[arm]["any"] = int(bool(seen.intersection(r["gold"])))
        r[arm]["complete"] = int(seen.issuperset(r["gold"]))
    totals = {key: sum(r[arm][key] for r in rows) for key in ["any", "complete", "new", "partial", "bytes"]}
    times = sorted(r[arm]["ms"] for r in rows)
    print(json.dumps(dict(arm=arm, slots=sum(len(r[arm]["ranks"]) for r in rows),
                          median=round(median(times), 3), p95=round(times[341], 3), **totals)))
for task in dict.fromkeys(r["task"] for r in rows):
    delta = [r["after"]["complete"] - r["before"]["complete"] for r in rows if r["task"] == task]
    print(json.dumps(dict(task=task, gained=delta.count(1), lost=delta.count(-1))))
