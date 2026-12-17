# Inspecting up to forty leads

On December 17, 2026, Tbrain v0.143.0 could spend all forty exploration slots on one query.
This is useful when an agent needs to inspect many conversations before choosing which originals to open.
If the first page will determine the next question, keep the four-hit default or use a [relative score floor](relative-pages.md).
A wider page pays for every candidate it returns.

## Finding supporting conversations

We repeated the [LongMemEval-S replay with agent hints](hints.md) on the same 470 questions.
The prompts, alternative words, split and scoring rules were unchanged.
The alternative words include development vocabulary and this is not a blind test.
We used one episode per session and unmodified turn content in isolated transactions.

| Conversations inspected | All supporting sessions present | Could fit all support in five of those results |
| ---: | ---: | ---: |
| 5 | 446 | 446 |
| 10 | 462 | 459 |
| 20 | 467 | 464 |
| 30 | 469 | 466 |
| 40 | 469 | 466 |

The last column uses labels after retrieval to measure a ceiling.
Three questions require six distinct sessions, so no selection of five can answer the strict retrieval test for them.
Even perfect selection from the first ten cannot reach 462 complete sets at five.
Twenty gives a candidate pool that could reach the target, but an agent would still have to select correctly.
One reserved question was missing support even at forty.
The [current Attemory results](https://github.com/AttemorySystem/attemory/blob/603c03afa9a04e48b778922eae156a0024752f37/benchmarks/LongMemEval.md#benchmark-results) still report 0.9638 for the large model.
There is no improvement in Tbrain's top-five score or claim about answer quality here.

## Cost of inspecting the same evidence

For each question, we compared successive ten-result preview pages against one request for forty, stopping at exhaustion in both arms.
Both used the default 180-character preview.
The [paired run](data/deep-pages.jsonl) alternated which arm went first.
Every preview field and the final continuation offset matched.
We reopened all 15,991 returned positions by ID and offset and checked role, episode and text against the original fixture.

| Local measurement | Up to four calls | One call |
| --- | ---: | ---: |
| Calls | 1,725 | 470 |
| Median ms | 41.870 | 14.994 |
| p95 ms | 147.118 | 46.565 |
| Compact response bytes | 6,411,266 | 6,086,236 |

The single call was faster on 466 of 470 questions.
It avoids repeated ranking and uses one snapshot even if the archive changes between calls.
The unchanged database in this test allows direct equality checks across calls.
Timing includes the in-process exploration handler with an open connection and excludes serialization, separate validation reads, ingestion, network and agent reasoning.
Response bytes are not token counts.

## Ten million synthetic passages

We repeated twenty pairs per mode and query family against the [indexed fixture](keyword.md).
A topic has 10,000 matches and a unique item has one.
Both arms use the same reader, one read-only transaction, an open connection and identical filters.
The [first run](data/deep-scale.jsonl) alternated request order.
The [repeat](data/deep-reverse.jsonl) reversed it for each input without clearing caches.
All 6,560 positions matched, including independent citation reads.

| Topic query | First median ms, paged / single | Repeat median ms, paged / single | Single faster out of 40 |
| --- | ---: | ---: | ---: |
| Episodes | 14.896 / 4.453 | 13.789 / 4.031 | 30 |
| Messages | 11.671 / 3.270 | 11.524 / 3.268 | 40 |
| Literal | 4.873 / 1.470 | 4.834 / 1.397 | 40 |
| Exact | 397.272 / 101.508 | 387.975 / 95.113 | 30 |

In the first run the single page was faster on only ten of twenty episode pairs and ten of twenty exact pairs.
Exact p95 was 760.69 ms on the first run and 106.97 ms on the repeat.
These timings are sensitive to cache state.
They are not estimates of hosted latency.

Unique items used one call either way.
Several medians rose slightly, including episode searches from 1.099 to 1.255 ms in the first run and from 0.964 to 1.003 ms on the repeat.
There is no reason to request forty when only one match is needed.

## Reproduction

Use the isolated loopback [LongMemEval setup](README.md#how-to-run-it) and the separate ten-million-passage database with its standard exact and optional keyword indexes.
Leave the compact and extended index flags unset.
The reader verifies the cleaned input hash before inserting public turns.

```sh
cd experiments/memory-bench
node episodes.mjs "$dir/s.json" --deep
node deep-scale.mjs "$socket_dir" "$port"
node deep-scale.mjs "$socket_dir" "$port" --reverse
```
