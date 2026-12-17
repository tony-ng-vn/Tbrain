# Filling short pages with nearby evidence

Use `mode: "messages"`, `limit: 10`, `context: 3` and `context_limit: "remaining"` when the answer might be next to the match.
Keep plain message search for a list of matching passages.
Version 0.129.0 leaves every direct hit in place.
It only spends unused slots on visible neighbors, nearest first for each hit, starting with the highest ranked hit.
These appear separately under `before` and `after`.
A neighbor does not need to match the question.
An empty search still returns nothing.

The [current comparison](message-ties.md) uses the v0.130.0 message order.
Use commit 385325a for the v0.129.0 results below.

## Coverage and cost

On 2026-12-17 the [publisher's report](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) still matched the pinned SHA-256 on the publisher's main branch.
We replayed both settings on the same version and scored the same 387 questions with identifiable evidence.
For the opt-in policy we counted every returned message against the ten-slot budget.
Direct hits come first, followed by neighbors in selection order, with earlier messages winning distance ties.
The five-message measures use the first five of those IDs.
This evaluates the page an agent can read.
Direct matches retain their original rank.

| Published sample | Direct only | With spare slots |
| --- | ---: | ---: |
| All supporting IDs in ten | 368 | 371 |
| Any supporting ID in ten | 373 | 377 |
| Returned IDs | 3,478 | 3,858 |
| Mean precision at ten | 12.76% | 10.99% |
| Numerical targets met out of 52 | 24 | 30 |

The six newly met thresholds are hit rate, evidence recall and complete evidence recall at ten for user facts and abstention examples.
Each group reached the reference ceiling by recovering one missed case.
This does not establish correct refusals, better answers or a lead on harder cases.
The reference engine was not rerun and its model revision was not pinned.
The short-page policy was explored on this sample, so these counts are development evidence.

In a separate simulation, raising the weight of assistant turns by half for all personal questions lost two complete sets at ten on the published sample.
We kept direct ranking unchanged.
Six additional [ConvoMem](https://huggingface.co/datasets/Salesforce/ConvoMem/tree/e3e9b39115b02346824c70d349350de738f8be41) samples checked transfer.
The seventh file was the next persona in the pinned listing, fetched after choosing the policy.
Only 395 of its 513 questions had identifiable supporting messages.
The other samples follow the [same exclusions](messages.md#reproduction).
The table shows complete sets and mean precision at ten, direct first.

| Sample | Scored | Complete | Precision | Extra passages |
| --- | ---: | ---: | ---: | ---: |
| Published | 387 | 368 / 371 | 12.76% / 10.99% | 380 |
| Second | 378 | 347 / 348 | 12.05% / 10.65% | 319 |
| Third | 414 | 389 / 391 | 12.84% / 11.22% | 306 |
| Fourth | 390 | 366 / 368 | 12.35% / 10.82% | 235 |
| Fifth | 395 | 364 / 365 | 13.32% / 10.63% | 414 |
| Sixth | 394 | 366 / 372 | 13.98% / 10.75% | 463 |
| Seventh | 395 | 372 / 373 | 12.42% / 11.03% | 273 |

Across 2,753 questions, 674 pages gained 2,390 passages and 16 more pages contained every supporting ID.
Precision fell on all seven samples.
The replay verified 43,212 citation reads including episode controls, direct messages and neighbors.
A supporting ID can point to text beyond a 512-character preview.
Open the cited passage before quoting it.

## Ten million synthetic passages

Use the [synthetic fixture](exact.md) on an open read-only PostgreSQL 17 connection.
For each integer i from 0 through 19, find the episode by exact search for `item` followed by 1279421 + 431001 times i.
Use that identifier without a scope for a one-hit message search.
In a separate pass, search for `project` within each found episode to get a full page.
Use compact view, limit five, no ranking cache, alternating the order of the two settings on each query.
Time just the search with and without the option above.
Reopen all five visible IDs and verify the episode and text outside the timer.

| Search | Median ms | p95 ms | Median response bytes |
| --- | ---: | ---: | ---: |
| One direct hit | 1.660 / 3.344 | 2.054 / 4.259 | 618 / 1,417 |
| Five direct hits | 1.334 / 1.642 | 2.897 / 3.207 | 1,353 / 1,353 |

All 200 citation checks passed.
Full pages were identical but still cost more to plan and execute.
An earlier pass measured 1.484 / 3.307 ms and 1.394 / 1.658 ms at the median.
These short synthetic passages do not establish hosted latency or token costs.

## Reproduction

Follow the [fixture download instructions](messages.md#reproduction) with the current manifest and a disposable local database.
The [stored neighbors](data/convomem-remaining.jsonl) contain only positions for the 113 published cases with extras.
The other questions use the same direct IDs as the plain search.

```sh
for sample in published second third fourth fifth sixth seventh; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" --remaining > "$dir/$sample.jsonl"
done
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {load} from "./experiments/memory-bench/score.mjs";
import {scoreMessages} from "./experiments/memory-bench/compare-convomem.mjs";
for (const name of ["published","second","third","fourth","fifth","sixth","seventh"]) {
  const rows=readFileSync(process.env.dir+"/"+name+".jsonl","utf8").trim().split("\n").map(JSON.parse);
  if (name==="published") {
    assert.deepEqual(rows.map(({index,messages,episodes})=>({index,messages,episodes})),load("convomem-messages"));
    assert.deepEqual(rows.filter(r=>r.neighbors.length).map(({index,neighbors})=>({index,neighbors})),load("convomem-remaining"));
  }
  for (const r of rows) r.page=r.messages.concat(r.neighbors);
  console.log(name,rows.length,scoreMessages(rows,"messages",10),scoreMessages(rows,"page",10));
}
JS
node experiments/memory-bench/compare-convomem.mjs --remaining
```
