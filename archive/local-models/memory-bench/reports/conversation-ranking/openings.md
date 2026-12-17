# Ranking conversations by their opening message

On cleaned LongMemEval-S with all user messages indexed, local wide reranking retrieved every required conversation in five results for 442 of 470 questions.
Scoring the opening user message separately recovered four questions and lost none at five.
One of the four gains came from the reserved split.
Complete coverage of the exact supporting messages stayed at 267.
The extra pass cost about 38 ms at the median in a small local timing sample.

## Paired results

The control is the [v0.84.0 wide reader](wide.md) with reranking enabled.
Both versions choose one citation per conversation and keep the first hit fixed.
Each cell compares the control with the updated reader on the same 470 histories.
Opening indexes the first user message and expanded indexes every user message.
Both readers can use the same underlying conversation text.

| Index | Cutoff | All conversations | Gains / losses | Any conversation | Session nDCG | All messages | Message nDCG |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Opening | 5 | 436 / 440 | 4 / 0 | 463 / 463 | 0.94828 / 0.94902 | 268 / 269 | 0.70251 / 0.70101 |
| Expanded | 5 | 438 / 442 | 4 / 0 | 464 / 464 | 0.94970 / 0.95235 | 267 / 267 | 0.70030 / 0.70185 |
| Opening | 10 | 456 / 457 | 2 / 1 | 467 / 467 | 0.95589 / 0.95593 | 271 / 271 | 0.70411 / 0.70252 |
| Expanded | 10 | 454 / 457 | 3 / 0 | 468 / 468 | 0.95580 / 0.95826 | 267 / 267 | 0.70124 / 0.70232 |

The opening index gained two complete hits at five on development and two on reserved.
Its unchanged any-hit total at five includes one gain and one loss.
At ten, the single complete loss was on development.
The expanded index gained three complete hits at five on development and one on reserved.
Three gains involved several sessions and one involved temporal reasoning.
The paired 95% bootstrap intervals for net gains at five were 1 to 8 questions on each index and 0 to 5 and 0 to 3 on their respective reserved splits.
These intervals use 10,000 resamples and omit the effect of selecting a rule.

We compared 448 combinations of excerpt, scoring method, weight, other ranking features and question filter on 237 development questions before testing this rule on 233 reserved questions.
Earlier experiments have reused both splits.
These results measure retrieval on familiar histories.
They establish neither generalization to new archives nor answer quality or abstention accuracy.

## What changes

For count and timeline queries, a selected reply can omit the subject of the conversation.
A second MiniLM pass scores the opening separately so the citation keeps its original token budget.
Only local hybrid searches with both wide search and reranking enabled and no role or time filter qualify.
The reader looks for a visible, unredacted user passage at offset zero in the same episode.
It checks the role using the archive association or recognized session source.
Scoring uses up to 700 characters in each of the first twenty positions.
A missing opening falls back to that position's citation to preserve quantized batch boundaries.
If no openings qualify, the reader skips the extra pass.
It adds 0.33 times the opening logit to the existing score without changing the first hit, the selected passages or their attribution.

Of the 470 questions, 270 triggered the event rule.
Ordering changed on 197 histories with the opening index and 216 with the expanded index.
The [half-error targets](wide.md#competitive-targets) still require another 20 complete hits at five and 10 at ten on the expanded index.
Among the 28 remaining misses at five, 14 are temporal, nine span several sessions, four involve preferences and one involves a knowledge update.
Eight are impossible to fix just by sorting the first twenty while preserving the first hit.
The remaining twenty would all have to succeed to reach 462.
At ten, at least two more questions need a better candidate pool even with perfect ordering.

## Cost and verification

The [timing sample](../../results/conversation-ranking/openings-times.jsonl) compares commit `1a1bb6b` with the updated reader on the first 34 qualifying questions in file order using the expanded index.
Both readers used the same local PostgreSQL 17 history, a precomputed query embedding, a warm q8 MiniLM model and three extra workers on an Apple M4 Pro.
Each pair alternated which reader ran first.
The timer covered one five-result search with fresh scoring, excluding model loading, embedding, transport and citation readback.
After two warmup pairs, median latency increased from 56.83 to 95.06 ms and p95 from 68.78 to 110.81 ms.
These estimates cover only 32 event queries and exclude repeat searches served from cached rankings.

Use commit `0812c36` for the original reranking or see [topic similarity](similarity.md) for the current reader.
Run the [wide replay commands](wide.md#reproduce) for both indexes or run `node experiments/memory-bench/compare-wide.mjs` offline.
The saved [opening](../../results/conversation-ranking/openings-opening.jsonl) and [expanded](../../results/conversation-ranking/openings-expanded.jsonl) orders are zero-based permutations of the previous wide citations.
The comparator checks every question, the candidate lists and both timing arms against the corresponding top five.
The full replays used exact vector selection and cached q8 document vectors in the original batch order.
They checked short pages against long pages and verified 100,952 citation reads through exhaustion across the three search settings and two indexes.
