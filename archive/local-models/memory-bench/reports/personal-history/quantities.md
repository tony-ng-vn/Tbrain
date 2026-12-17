# Personal ages and spending comparisons

On cleaned LongMemEval-S, Tbrain found every supporting message in the first five results for 394 of 470 questions (83.83%) with every user message indexed and a cap of twelve citations per conversation.
This is six more than [v0.100.0](asides.md) and leaves 33 questions to the [427 target](discussions.md).
We did not rerun the competitor.

## Paired results

Opening indexes the first user turn of each conversation.
Expanded indexes all user turns.
The cap limits citations per conversation.
Each pair shows the previous and updated results at five.
Complete requires every supporting message.
The all-conversations column requires a citation from each supporting conversation.

| Index | Cap | Changed lists | Complete | All conversations | Message nDCG |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 5 | 7 | 386 / 387 | 426 / 427 | 0.81832 / 0.81961 |
| Opening | 12 | 7 | 386 / 387 | 426 / 427 | 0.81832 / 0.81995 |
| Expanded | 5 | 7 | 388 / 392 | 431 / 432 | 0.80031 / 0.80300 |
| Expanded | 12 | 8 | 388 / 394 | 431 / 433 | 0.80031 / 0.80383 |

| Index | Cap | Development (237) | Reserved (233) | Paired 95% interval for change |
| --- | ---: | ---: | ---: | ---: |
| Opening | 5 or 12 | 194 / 195 | 192 / 192 | 0 to 3 questions |
| Expanded | 5 | 203 / 204 | 185 / 188 | 1 to 8 questions |
| Expanded | 12 | 203 / 205 | 185 / 189 | 2 to 11 questions |

On the expanded index with a cap of twelve, the six gains split evenly between age and spending questions.
The ten incoming citations included eight supporting messages.
Three complete gains required messages previously at positions 41, 44 and 48.
Complete coverage at ten rose from 409 to 412, at twenty from 425 to 428 and at forty from 437 to 440.
At fifty it stayed at 465, four short of the target of 469.
Across all four configurations no supporting message left the first five and no complete hit was lost at any cutoff through fifty.
The replays checked 22,879 and 23,373 citations with a cap of five and 23,036 and 23,447 with a cap of twelve.

## Choosing evidence

A person might mention their age while asking about a career change, or state what they paid in a later message about a purchase.
Local hybrid reranking with multiple citations per conversation now reads up to fifty eligible messages for recognized English questions about personal age or spending comparisons.
It keeps the original maximum of twenty messages scored by MiniLM.
It checks the first 700 characters of each candidate and uses the same attribution as the returned citation.
The first hit stays fixed.

For a question like "How old was I when I moved?", the reader looks for wording such as "I turned 32", "at age 27" and "22-year-old".
It can fill slots five and four, in that order, with user messages from positions six through fifty.
It keeps an existing age clue and takes at most one new message per conversation.
This can displace a conversation or surface an age belonging to someone else.

A spending comparison needs a monetary clue and wording such as "total", "difference" or "more".
The reader considers a user statement with a currency sign or unit only for a slot from the same conversation.
It preserves opening messages and citations with currency figures.
It prefers a qualifying opening and otherwise takes the first qualifying follow-up, replacing at most one result per conversation in slots two through five.
Amounts can be estimates, proposals or quotes in different currencies.
An earlier price can outrank a later correction.

Each exchange moves the displaced citation to the incoming citation's former position.
This avoids shifting unrelated results at intermediate cutoffs, but it can move a relevant citation much farther down.
An uncached page that overlaps the first fifty reads the full window, with extra rows when the requested page or lookahead requires them.
The ranking cache still stores only IDs and a version stamp for the selected results.
A cache hit rechecks visibility and attribution.

## Alternatives and limits

On the previous lists at a cap of twelve we separately scored positions 41 through 50 with local MiniLM in groups of five.
We used the original query and the first 700 characters of each passage.
The model scored 4,432 passages on the opening index and 4,668 on the expanded index.
Putting the highest scorer from this group into the fifth slot whenever available would gain four complete hits and lose 28 on the opening index.
On the expanded index that would gain seven and lose 42.
Requiring a positive logit still gained only two against five losses and three against six losses respectively.
We rejected the extra inference.

We also tried broader numeric clues, moving all qualifying messages forward together and relaxing the conversation restriction on prices.
Moving several messages together sometimes delayed complete coverage at intermediate cutoffs.
Both splits informed the rules, so the reserved results measure regressions on reused data.
The paired 95% intervals use 10,000 resamples and omit this selection effect.
The four live runs used exact vector scans within isolated histories, cached Nomic q8 embeddings and local MiniLM.
They exclude thirty abstention questions and do not measure answer generation or approximate retrieval at scale.

## First-page cost

On ten million synthetic passages, we requested the first five results with a cap of twelve.
We prefixed the [mixed and overlapping terms](personal-tail.md#timing-check) with "How old was I when I bought " or "How much more money did I spend on ".
We used a fixed vector and zero passage scores in a local read-only PostgreSQL transaction without the application ranking cache.
Each query ran in four warmup pairs and 100 measured pairs, alternating execution order.
The table shows previous and updated times in milliseconds after the benchmark replays finished.
Medians average the two middle observations and percentiles use nearest rank.

| Question | Terms | Median | p95 | p99 |
| --- | --- | ---: | ---: | ---: |
| Age | Mixed | 13.61 / 14.47 | 14.08 / 14.89 | 14.23 / 15.20 |
| Age | Overlapping | 20.34 / 21.26 | 21.25 / 21.97 | 21.51 / 22.55 |
| Spending | Mixed | 14.23 / 15.08 | 14.60 / 15.52 | 14.89 / 15.68 |
| Spending | Overlapping | 21.05 / 21.94 | 21.80 / 22.70 | 22.04 / 22.87 |

The median overhead ranged from 0.85 to 0.92 ms.
During the four concurrent replays median changes ranged from -1.01 to +3.28 ms and p95 reached 68.07 ms on the updated reader.
The 74 mixed and 155 overlapping hits per question retained identical IDs and order in both runs.
These timings measure the wider read and checks on a fixture without qualifying promotions.
They exclude model inference and cannot establish end-to-end latency.

## Reproduce

Use the [pinned input and loopback database](../README.md#how-to-run-it) and [local reranking setup](../passages/deep-messages.md#method-and-limitations).
The first command reconstructs all four rankings from the [prior reader](asides.md) and [zero-based swaps](../../results/personal-history/quantities.jsonl).
The last command compares every field of the four live runs against those rankings, including unchanged citations.
The control that scored later passages was exploratory and is separate from the replay commands.

```sh
node experiments/memory-bench/compare-quantities.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/open5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/all5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/open12.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/all12.jsonl"
node experiments/memory-bench/compare-quantities.mjs "$dir/open5.jsonl" "$dir/all5.jsonl" "$dir/open12.jsonl" "$dir/all12.jsonl"
```
