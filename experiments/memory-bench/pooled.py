"""Verify memsystem-pi's published Parquet hashes before exporting local fixtures."""
import hashlib
import json
import sys
from math import log2
from statistics import mean
from pathlib import Path

import pyarrow.parquet as pq

root = Path(sys.argv[1])
corpus = root / "corpus.parquet"
transfer = "--transfer" in sys.argv[2:]
expected = ("426fe5a4444c4c46b66a2cdbbf85dff8ab68e418522111e3ce0fed44d9b41150" if transfer
            else "8136de70e4d97645747bb1f3b97b55213c6a7c2061f3db4493bf3581a0f3b8a8")
assert hashlib.sha256(corpus.read_bytes()).hexdigest() == expected
tasks = ("user_evidence", "assistant_facts", "changing_evidence", "changing_evidence_history",
         "preference_evidence", "implicit_connection")
labels = hashlib.sha256()
for task in tasks:
    for kind in ("queries", "qrels"):
        path = root / f"{task}-{kind}.parquet"
        labels.update(path.name.encode())
        labels.update(path.read_bytes())
assert labels.hexdigest() == ("c07444fcebe4ada7f63c3f07c8afbae282293a8ea27f326f08b8fb474dc5b6a3" if transfer
                             else "7680822798c2ff22050737fc3b6fc4a79702c70e544c964278b7997b03df5990")

rows = pq.read_table(corpus).to_pylist()
positions = {row["id"]: i for i, row in enumerate(rows)}
questions, context = [], []
for task in tasks:
    gold = {}
    for row in pq.read_table(root / f"{task}-qrels.parquet").to_pylist():
        gold.setdefault(row["query-id"], []).append(positions[row["corpus-id"]])
    for row in pq.read_table(root / f"{task}-queries.parquet").to_pylist():
        context.append((row["answer"], row["persona"]))
        questions.append([task, row["text"], gold[row["id"]]])
if transfer or len(sys.argv) == 2 or sys.argv[2] == "--conversations":
    fixture = dict(messages=[[r["title"], r["text"]] for r in rows], questions=questions)
    if transfer:
        fixture["transfer"] = True
    if "--conversations" in sys.argv[2:]:
        # Retain only the original conversation partition, never query IDs.
        groups = {}
        fixture["conversations"] = [groups.setdefault(r["id"].rsplit("-", 1)[0], len(groups)) for r in rows]
        assert len(groups) == (481 if transfer else 486)
    print(json.dumps(fixture))
    sys.exit()


def tokens(text):
    return set("".join(c if c.isalnum() else " " for c in text.casefold()).split())


def score(i, ranking):
    answer, persona = context[i]
    gold = questions[i][2]
    assert len(set(ranking)) == len(ranking) <= 50
    assert all(0 <= j < len(rows) for j in ranking)
    covered = tokens(answer) - {"a", "an", "and", "or", "the"}
    result = {
        "reference_answer_token_coverage_at_50": int(covered <= tokens(" ".join(rows[j]["text"] for j in ranking))),
        "mean_foreign_persona_fraction_at_50": sum(rows[j]["persona"] != persona for j in ranking) / 50,
    }
    for k in (10, 30, 50):
        matches = [n for n, j in enumerate(ranking[:k], 1) if j in gold]
        result[f"hit_rate_at_{k}"] = int(bool(matches))
        result[f"mean_recall_at_{k}"] = len(matches) / len(gold)
        result[f"mean_reciprocal_rank_at_{k}"] = 1 / matches[0] if matches else 0
        ideal = sum(1 / log2(n + 1) for n in range(1, min(k, len(gold)) + 1))
        result[f"mean_ndcg_at_{k}"] = sum(1 / log2(n + 1) for n in matches) / ideal
    return result


rankings = [json.loads(line) for line in Path(sys.argv[2]).read_text().splitlines()]
assert len(rankings) == len(questions) == 360
for i, row in enumerate(rankings):
    task, _, gold = questions[i]
    assert (row["index"], row["task"], row["gold"]) == (i, task, gold)
    if task == "changing_evidence_history":
        assert row["ranks"] == rankings[i - 60]["ranks"]
raw = (root / "ref.json").read_bytes()
assert hashlib.sha256(raw).hexdigest() == "6b6635fb7c22f6c6609a90bdf1bdbcb57a84c6a2d477f60e2a5dfabd9f6ace94"
source = json.loads(raw)["metrics"]
for task in ("overall", *tasks):
    part = [score(i, r["ranks"]) for i, r in enumerate(rankings) if task in ("overall", r["task"])]
    baseline = dict(source["overall"] if task == "overall" else source["tasks"][task])
    for section in source["candidate_cutoffs"].values():
        baseline.update(section["overall"] if task == "overall" else section["tasks"][task])
    assert baseline.keys() == part[0].keys()
    scores = {key: round(mean(r[key] for r in part), 6) for key in baseline}
    print(json.dumps(dict(task=task, n=len(part), reference=baseline, tbrain=scores)))
