# Memory benchmark ledger

Snapshot taken on 2026-12-16, with CueMap, Grove, D-ACR, [MemORAI](sources.md#memorai-retrieval-and-answer-quality), Hebb Mind, MemPalace, Agent Memory Bench and ConvoMem retrieval added on 2026-12-17.
The goal is to beat the strongest system on each comparable measure, with no regressions in evidence fidelity, private access or user control.
There are 613 external result rows, including variants and controls, with 9,538 scored values across 420 target groups.
This is a dated survey of public evidence.
It cannot count every product, private run or unpublished metric.

See [skipping passages](unseen.md) for extra evidence and request costs when moving from keyword search to browsing.
See [ranking after import](totals.md) for repeated scoring, query plans and the smaller gains after statistics collection.
See [selecting conversations from previews](selection.md) for a manual five-session trial, database traffic and citation checks.
See [browsing several conversations](browse-rounds.md) for the cost and coverage of one shared page versus independent pages.
See [reusing candidate passages](candidate-reads.md) for evidence lookups removed, grouped search gains and slower single citations.
See [distinct message clues](message-clues.md) for direct top-ten hits on two flat pools, candidate misses and unrelated results.
See [browsing conversations](browse.md) for recovering indirect clues, missed replies and the cost of reading more turns.
See [reading overlapping windows once](windows.md) for database traffic and time at identical citation coverage.
See [shared focus](shared-focus.md) for the evidence gained and lost by prioritizing replies within ten passages.
See [short serial numbers](short-serials.md) for exact lookup gains on common prefixes and regressions on rare public IDs.
See [opening the first passage](opening.md) for labeled turn coverage, token use and withdrawal checks.
See [inspecting up to forty leads](deep-pages.md) for the cost of deeper searches and the top-five limit on LongMemEval-S.
See [reading fewer messages](relative-pages.md) for token costs, evidence deferred and continuation checks across ten public samples.
See [exact search in longer messages](extended-exact.md) for paired public reads, ten-million-passage controls and insert costs.
See [searching selected conversations](shortlist.md) for evidence coverage, wrong-persona results and ten-million-passage follow-ups.
See [pooled ConvoMem](pooled.md) for a matched message comparison, update filters and cross-persona errors.
See [compact keyword indexing](compact-keyword.md) for storage, build time and ranked search on longer conversations.
See [broad keyword searches](keyword.md) for paired timings, heap reads and index costs on ten million synthetic passages and public conversations.
See [skipping seen conversations](refine.md) for two-step searches that change the speaker or vocabulary.
See [agent vocabulary and scoped identifiers](hints.md) for the LongMemEval-S replay, losses and ten-million-passage checks.
See [sharing a first page](hit-budget.md) for precision, complete evidence and pagination across nine public samples.
See [opening ranked originals](cited.md) for single-call token costs and verification across eight ConvoMem samples.
See [multi-query exploration](explore.md) for the cost of finding and checking citations through the MCP handler.
See [message score ties](message-ties.md) for the v0.130.0 comparison across eight public samples.
See [individual messages](messages.md) for the 52 ConvoMem comparisons and [filling short pages](remaining.md) for coverage, precision and six additional samples.
See [continuing a search](continuation.md) for the cost of requesting two hits and then eight more.
See [shared context limits](context-limit.md) for citation coverage and cost on ten public conversations.
See [compact citation pages](compact.md) for the token cost of searching and verifying the first citation.
See [episode follow-ups](episode-scope.md) for paired timings of two searches and a citation read on ten million passages.
See [model-free exact search](exact.md) for ten-million-passage lookups and citation checks.
See [conversation retrieval](episodes.md) for the 470-question replay and [agent probes](probes.md) for citation coverage on individual turns.
The [source map](sources.md) describes the public comparison data and its limits.
The [retired local-model archive](../../archive/local-models/README.md) keeps historical reports and raw results separate from current tests.
Do not combine scores from different releases to claim a win.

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
Neither measures answer generation or ten-million-row latency.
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

For a full rerun, supply DATABASE_URL_DEV for a disposable loopback PostgreSQL 17 cluster with pg_trgm and database creation privileges.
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

See [sources and fields](sources.md) and the [scale run](../../archive/local-models/memory-bench/reports/runtime/scale.md).
