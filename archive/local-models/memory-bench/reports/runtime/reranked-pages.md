# Reusing a local ranking across page sizes

On the [ten-million-passage fixture](scale.md), a three-request sequence went from 32.498 to 14.165 ms at the median (2.29x) and from 186.369 to 63.425 ms at p95 (2.94x).
Each sequence requested 20 results, narrowed the view to the first five and then requested positions 21 through 40.
All 180 paired responses matched, including citation text, attribution and continuation offsets.
Every measured sequence needed one database ranking instead of three.

| Request | v0.81.0 median / p95, ms | v0.81.1 median / p95, ms |
| --- | ---: | ---: |
| First 20 | 11.015 / 61.783 | 12.835 / 62.083 |
| First five after 20 | 10.896 / 62.403 | 0.599 / 0.762 |
| Positions 21 through 40 | 11.220 / 62.271 | 0.543 / 0.639 |
| Both follow-ups combined | 21.483 / 124.546 | 1.178 / 1.351 |
| All three combined | 32.498 / 186.369 | 14.165 / 63.425 |

First-page latency increased in the pooled sample.
The median of the 60 paired first-page ratios was approximately 1.00.
The separate query medians varied by less than 0.30 ms between versions.
The improvement comes from follow-ups.
There is no evidence of a cold model speedup or a twofold lead over other products.

## Why the order is stable

The local reranker scores at most 20 candidates and keeps the first hit.
For personal questions only, it can reorder positions 11 through 40.
A saved deep ranking can therefore serve the first ten, even when a shallow search would consider fewer messages.
A short prefix cannot supply a deeper page unless the reader already saw the end of the results.

The ranking key now omits the fetch count for pages overlapping the reranked prefix.
It retains the exact question, schema, vector, filters, per-conversation cap and search settings.
With caching enabled the initial lookup can read one additional passage to determine whether another page follows the reranked window.
The reader saves IDs, the existing database stamp and whether the ranking exhausted the results.
If an offset crosses the saved range, the stamp changes or a requested ID disappears, the reader ranks again.
A warm read still fetches the current page, lookahead, attribution and revision state.
Literal searches and queries without reranking keep their existing cache behavior.

## Measurement conditions

The control used commit `90f755d`.
Both readers used the local PostgreSQL 17 fixture in one read-only repeatable-read transaction with 64 MB work memory and HNSW search breadth 200.
The corpus included 100,000 random vectors.
Each query used local hybrid search with five citations allowed per episode, Nomic q8 and MiniLM reranking.
We warmed query embeddings and model scores, then used a fresh archive ranking cache per reader and sequence.
Each query had two warm-up pairs followed by 15 alternating measured pairs.
These are four distinct synthetic queries, repeated on one machine without network transport, writes or concurrent requests.
Actual workloads may use only one page, change filters or invalidate the snapshot before a follow-up.

The [paired samples](../../results/runtime/reranked-pages.jsonl) give milliseconds for each request in order.
Sum times within a sequence before taking percentiles.
The table uses nearest ranks, including rank 30 for the median and 57 for p95.

```sh
node --input-type=module <<'JS'
import {load} from "./experiments/memory-bench/score.mjs";
const rows=load("reranked-pages");
for (const indices of [[0],[1],[2],[1,2],[0,1,2]]) {
  for (const side of ["previous","current"]) {
    const times=rows.map(r=>indices.reduce((sum,i)=>sum+r[side][i],0)).sort((a,b)=>a-b);
    console.log(indices,side,...[0.5,0.95].map(p=>times[Math.ceil(times.length*p)-1].toFixed(3)));
  }
}
JS
```

## Public retrieval checks

We replayed both [discussion benchmark](../personal-history/discussions.md) configurations with the ranking cache enabled.
The opening-index replay searched inside the fixture write transaction, which prevents reuse.
The expanded-index replay loaded each fixture in an isolated test database before starting a read-only repeatable-read transaction.
It exercised 877 warm page reads, including all 470 requests to narrow the initial page to five.
Both runs matched the corresponding v0.81.0 result files byte for byte and checked the original text and role of 46,252 message citations in total.

## Ranking experiments that did not ship

Of 53 opening-index questions that could be recovered by reordering the first 50 messages, 24 needed multiple conversations and 18 involved temporal reasoning.
We tried changing the top ten for event questions by favoring user time references or asides and covering previously unseen capitalized names in comparisons.
We also tried favoring explicit user preferences on recommendation questions.
A third trial removed requests and greetings from user excerpts before scoring event questions with MiniLM.
It preserved the original citations.

The table shows net changes in questions with all supporting messages retrieved at five against the [discussion baseline](../personal-history/discussions.md).
We used the same 237 development and 233 reserved questions and inspected both splits.
These exploratory simulations used the candidates and model scores from local retrieval, with new model scores for shortened excerpts.

| Trial | Opening dev | Opening reserved | All user dev | All user reserved |
| --- | ---: | ---: | ---: | ---: |
| Time and name coverage | +3 | -2 | +3 | +1 |
| Explicit preferences | +1 | -1 | +1 | -1 |
| Shortened excerpts | +3 | -2 | -2 | +1 |

Each trial regressed on at least one split.
The page optimization keeps the existing scoring rules.
