"""Count one compact response per question, never save passage text."""
import json
import sys
import tiktoken

encoder = tiktoken.get_encoding("o200k_base")
rows = []
for line in sys.stdin:
    r = json.loads(line)
    for arm in r["arms"].values():
        arm["tokens"] = len(encoder.encode_ordinary(arm.pop("text")))
    rows.append(r)
assert len(rows) == len({r["id"] for r in rows}) == 470
for split in ("dev", "reserved", "all"):
    group = [r for r in rows if r["split"] == split or split == "all"]
    out = dict(split=split, questions=len(group), needed=sum(r["needed"] for r in group))
    for key in ("five", "opening", "nearby", "ten"):
        stats = {k: sum(r["arms"][key][k] for r in group) for k in group[0]["arms"][key]}
        delta = [r["arms"]["opening"]["complete"] - r["arms"][key]["complete"] for r in group]
        if key != "opening":
            stats.update(opening_gains=delta.count(1), opening_losses=delta.count(-1))
        out[key] = stats
    print(json.dumps(out, separators=(",", ":")))
