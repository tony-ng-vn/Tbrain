# Memory benchmark ledger

Snapshot taken on 2026-12-16, with CueMap, Grove, D-ACR, [MemORAI](sources.md#memorai-retrieval-and-answer-quality), Hebb Mind, MemPalace, Agent Memory Bench and ConvoMem retrieval added on 2026-12-17.
The goal is to beat the strongest system on each comparable measure, with no regressions in evidence fidelity, private access or user control.
There are 606 external result rows, including variants and controls, with 9,440 scored values across 322 target groups.
This is a dated survey of public evidence.
It cannot count every product, private run or unpublished metric.

See [episode follow-ups](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/episode-scope.md) for paired timings of two searches and a citation read on ten million passages.
See [model-free exact search](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/exact.md) for ten-million-passage lookups and citation checks.
See [sharing work across context windows](runtime/views.md) for paired timings with two extra workers.
See [repeated matches within a conversation](conversation-ranking/repeated.md) for the latest deep search comparison with MemPalace and Hebb Mind.
See [the optional user index](runtime/user-index.md) for role-filtered search costs on ten million passages.
See [reusing passage candidates](runtime/resume.md) for the cost of repeating and continuing a short page.
See [paired search timings](runtime/scoring-time.md) for the effect of starting longer scoring batches earlier.
See [shorter first pages](passages/single-pages.md) for when a named match can stand alone without changing the order.
See [continuation coverage](passages/followups.md) for supporting turns recovered after the first page.
See [short replies](passages/short-replies.md) for the effect of dropping the vocabulary bonus after ten candidates.
See [wide passage search](passages/wide-passages.md) for the coverage and latency tradeoff when scoring up to twenty messages.
See [supporting citations](passages/support.md) for gains and losses from prioritizing the same speaker and deferring weak trailing passages.
See [binary query vectors](runtime/vector-wire.md) for parameter sizes and paired timings on fresh and repeated passage searches.
See [local inference timing](runtime/spin.md) for repeated q8 search costs with fixed citations at two and six embedding threads.
See [optional brief reranking](passages/brief-rerank.md) for first-hit coverage, local scoring cost and checks on generic speaker labels.
See [named speakers](passages/named.md) for first hits, context size and evidence after continuing across all ten timestamped LoCoMo histories.
See [per-turn ingestion](runtime/turn-ingest.md) for local writes, semantic indexing and readback on 419 public turns.
See [Agent Memory Bench](public-benchmarks/probes.md) for a replay of the 120 public questions and the tradeoff between supporting turns and context size.
See [updates across conversations](passages/brief-updates.md) for changing facts, first-page precision and paired gains and losses across five personas.
See [brief passage search](passages/brief.md) for first-page precision and coverage after continuing on four ConvoMem personas.
See [passage ranking](passages/passage-ranking.md) for complete message coverage on three ConvoMem personas and LongMemEval-S, including the remaining precision gaps.
See [individual passages](public-benchmarks/convomem.md) for a matched ConvoMem comparison, a second persona and a LongMemEval transfer check.

See [episode retrieval](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/episodes.md) for the keyword reader with one passage per turn.
See [hybrid retrieval](conversation-ranking/hybrid.md) for local vector search, the partial-index comparison and the cost of a wider search.

See [citation selection](passages/turns.md) for supporting messages within those same ranked sessions.
See [multiple citations](passages/multiple.md) for the tradeoff between message coverage and conversation coverage at a fixed limit.
See [paraphrase coverage](passages/neighbors.md) for hybrid results at five, ten and fifty with matching controls.
See [local reranking](conversation-ranking/rerank.md) for the cost and coverage of scoring twenty eligible messages with a cross-encoder.
See [deeper personal evidence](passages/deeper.md) for coverage at twenty, a rejected trial and warm page costs.
See [source filtering](runtime/source-scope.md) for uncached keyword timings and a local paraphrase missed by global nearest-neighbor search.
See [repeated neighbors](conversation-ranking/repeated-neighbors.md) for the effects of many similar passages in one conversation.
See [counts and timelines](personal-history/events.md) for the effect of indexing later user messages and reranking event questions.

See [shared discussions](personal-history/discussions.md) for first-message accuracy, complete coverage at five and the remaining misses under both indexing budgets.
See [count messages](personal-history/count-messages.md) for opening reports and supporting-message coverage with multiple citations.
See [deeper message retrieval](passages/deep-messages.md) for the effect of raising the local per-conversation cap within fifty results.
See [later personal results](personal-history/personal-tail.md) for the effect of reordering matches after forty.
See [later opening messages](personal-history/later-openings.md) for the effect of including weaker user openings when another turn matches strongly.
See [money and timeline questions](personal-history/history-details.md) for explicit amounts, relative time clues and their effects at cutoffs from forty through fifty.
See [event comparisons](personal-history/durations.md) for duration clues and how many questions can fit all required evidence in the first five results.
See [personal recommendations](personal-history/preferences.md) for the effect of choosing two citations from up to forty messages and the cost on short pages.
See [events mentioned in passing](personal-history/asides.md) for how repeated citations can make room for a new conversation on personal counts.
See [personal ages and spending](personal-history/quantities.md) for the effect of considering fifty results and the cost of wider reads.

See [reranked pages](runtime/reranked-pages.md) for mixed page sizes on ten million passages and the latest unsuccessful ranking experiments.

See [parallel scoring](runtime/parallel-scoring.md) for a local CPU comparison, exact score checks and search timings through five evidence reads.

See [single-citation reranking](conversation-ranking/sessions.md) for conversation coverage, exact message coverage and the upper bound on improvement from reordering the first twenty results.

See [wider hybrid search](conversation-ranking/wide.md) for candidate coverage through exhaustion, exact supporting messages and the effect on reranking.

See [conversation openings](conversation-ranking/openings.md) for the change in top-five coverage and latency when wide reranking also scores the opening user message.

See [topic similarity](conversation-ranking/similarity.md) for the benefit and risk of promoting related conversations with existing opening embeddings.

See [choosing candidates for reranking](conversation-ranking/pool.md) for coverage through forty results when later conversations can enter the final scoring batch.

See [recent action reports](personal-history/actions.md) for the effect of considering past actions below the first five results on personal timeline questions.

See [count ranking](personal-history/counts.md) for changes to the first five conversations and the remaining gaps against published targets.

See [blend mode](conversation-ranking/blend.md) for LoCoMo and LongMemEval retrieval when match strength can change the leading result.

See [expanding a deep search](runtime/expansion.md) for the cost of opening more results on the same snapshot.
See [repeated and narrower searches](runtime/prefix.md) for first-result reuse, deep follow-up costs and a rejected second excerpt.
See [overlapping search pages](runtime/overlap.md) for model calls and latency with one, two and four requests.
See [deep blend](conversation-ranking/depth.md) for the effect of considering twenty sessions at a ten-result limit and [MemPalace](sources.md#mempalace-locomo) for its evidence rules.
See [Hebb Mind session retrieval](sources.md#hebb-mind-session-retrieval) for the difference between finding any supporting conversation and covering all of them.
See [combined context scoring](conversation-ranking/combined.md) for first-hit accuracy and the cost of one-result queries.
See [focused context](passages/focus.md) for fixed message budgets, transfer to LongMemEval-S and the precision limit for distinct evidence.
See [citation windows](passages/windows.md) for exact supporting messages across all 1,986 LoCoMo questions, response costs and limits on precision.
See [contextual scoring time](conversation-ranking/balanced.md) for the effect of batch size on correct first hits within 50 ms and on ranking quality.
See [contextual blend](conversation-ranking/contextual.md) for the effect and cost of scoring a citation with its surrounding messages.

See [nearby search terms](conversation-ranking/adjacent.md) for the effect of matching distinct clues in one or two passages.

See [keyword ranking costs](runtime/reuse.md) for paired response checks and timing on LoCoMo and the ten-million-passage fixture.

See [parallel keyword scans](runtime/scans.md) for broad search latency, execution order and transaction boundaries.

See [same-day action reports](personal-history/timeline.md) for the latest wide hybrid and blend reranking results on LongMemEval-S.

## The first measurable gap

On the [cleaned LongMemEval-S release](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/tree/98d7416c24c778c2fee6e6f3006e7a073259d48f), a strict hit requires every supporting session among five results.
The same 470 questions and session labels feed all four local rows.
The [official protocol](https://github.com/xiaowu0162/LongMemEval) excludes 30 abstention questions from retrieval scoring.
Those questions still matter for a separate abstention test.

| Retrieval path | All at 5 | Any at 5 | All at 10 | nDCG at 5 |
| --- | ---: | ---: | ---: | ---: |
| Archive search with the question verbatim | 75 | 148 | 75 | 0.23758 |
| Archive search with up to 24 unique terms joined by OR | 364 | 432 | 419 | 0.79370 |
| Experimental session BM25 | 406 | 457 | 426 | 0.89739 |
| Experimental session BM25 plus best turn | 411 | 457 | 433 | 0.90900 |
| GBrain 0.48.4.0 without reranker, reported | 439 | 464 | - | - |
| GBrain 0.48.4.0 default, reported | 449 | 469 | - | - |
| GBrain wave B0 default, reported | 451 | 467 | 464 | - |
| Grove hybrid, reported | 452 | 467 | - | - |
| Target from strongest published score | 462 | 470 | 467 | - |

[GBrain's report](https://github.com/garrytan/gbrain/blob/master/docs/eval-bench.md) identifies the same file hash and cutoff.
Its default uses hosted OpenAI embeddings and Voyage reranking.
The no-reranker any-hit count is inferred from 98.72% of 470.
No external result here was independently reproduced.
The [wave B comparison](https://github.com/garrytan/gbrain-evals/blob/main/docs/benchmarks/2026-10-21-external-ideas-wave-b-results.md) uses Voyage embeddings and a hosted reranker.
The [Attemory report](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) gives a stronger 96.38% session result with Qwen3.5 9B.
Halving its reported error rate requires 98.19%, or at least 462 complete hits out of 470.
[Grove](https://x-arc.ai/releases/grove/benchmark/grove-longmemeval-xarc.pdf?v=20261022) reports 452 strict hits at five and 99.79% with at least one hit at ten.
The latter corresponds to 469 questions, making 470 the half-error target for any hit at ten.
GBrain 0.48.4.0 still has the strongest any-hit result at five.
Three questions each require six sessions, so 467 is the strict top-five ceiling.
All-five and any-five use different denominators of success on the same 470 questions.
The two scores must be reported separately.

The combined ranker gained five complete hits over session BM25 and lost none at five.
It missed one more any-hit at ten, so it does not dominate even within this experiment.
It missed 28 of 127 temporal questions and 27 of 121 multi-session questions.
The other misses were two preference questions, one user question and one knowledge update.
This suggests testing date-aware retrieval and coverage of distinct supporting sessions first.
Freeze future changes before evaluating on fresh histories.
This public set is development evidence now.

Both archive arms exercise the actual PostgreSQL search function with one passage per session, under an isolated schema.
The other arms score the full supplied history in memory.
Neither measures the production hybrid recall pipeline, answer generation or ten-million-row latency.
Only conversation content and query text feed ranking.
The local sessions omit dates and role labels.
Gold labels, IDs and answer flags do not enter scoring.
The lab's BM25 uses k1=1.2, b=0.75 and session document frequencies.
Its turn variant adds the best length-normalized turn score using the same frequencies.
The experiment does not change the product's literal search semantics.

## How to run it

From the repository root, run the following commands to score the stored question rankings and print the targets offline.

```sh
node experiments/memory-bench/score.mjs
node experiments/memory-bench/score.mjs targets
node --test tests/memory-bench.test.mjs
```

For a full rerun, supply DATABASE_URL_DEV for a disposable loopback PostgreSQL 17 cluster with pgvector, pg_trgm and database creation privileges.
The harness refuses redirected or remote connections through the existing test helper.
It checks the dataset SHA-256 before opening a database, creates a private disposable database, rolls back every history and removes the database at the end.
It omits the unused trigram index there.
The saved rankings are zero-based positions, with no conversation text.
The [reference scorer](https://github.com/xiaowu0162/LongMemEval/blob/main/src/retrieval/eval_utils.py) gives equal discount to ranks one and two.

```sh
dir=$(mktemp -d)
curl -fsSL https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/longmemeval_s_cleaned.json -o "$dir/s.json"
node experiments/memory-bench/longmemeval.mjs "$dir/s.json" > "$dir/ranks.jsonl"
node experiments/memory-bench/score.mjs "$dir/ranks.jsonl"
cmp "$dir/ranks.jsonl" experiments/memory-bench/data/longmemeval.jsonl
```

## What qualifies as a win

Match the corpus release, eligibility, ingestion unit, reader, judge, tool budget, cutoff, hardware class, concurrency and timing boundary before claiming a lead.
For a score capped at 100, aim for half the gap to 100.
For latency, cost and tokens aim for half, and for throughput aim for double.
A perfect score or zero cost can only be matched on that metric.
At that point use a harder held-out set and keep the original result.
Thresholds are per metric, and a system winning on one can lose on another.
A single candidate must meet the targets together to claim an overall win.
External scores from mixed protocols are research leads only.

Record paired gains and losses, bootstrap intervals across independent histories, model and index build cost, warm and cold p50/p95/p99, throughput, failures, retries, memory and disk.
Report the fraction of questions with all supporting citations inside the latency budget.
Empty or incorrect responses never satisfy a timed success target.
Require zero unauthorized reads, altered originals, fabricated citations or unapproved semantic links on the audited cases.
Test revocation, corrections, forgotten facts, negative questions, duplicate sources and concurrent imports independently.
Use synthetic or public histories only.
Do not publish private archive data or expose write access for a leaderboard.

See [sources and fields](sources.md) and the [scale run](runtime/scale.md).
