# Source map and scoring boundaries

The snapshot started on 2026-12-16 and includes additions on 2026-12-17.
Each line of the data files is one result row.
Benchmark rows include multiple versions, controls and anonymous entries.
Counts of rows are not counts of products.
Numeric values are as reported unless a unit conversion is specified.
A missing field or null means unreported or inapplicable.

## Product coverage

Start with portable memory tools such as GBrain, managed memory services such as Mem0, Zep, Supermemory and Honcho, and deployable systems such as Hindsight, MemOS, Cognee and MemMachine.
Compare workflow memory against Mastra, LangMem and the coding track, and compare personal assistants on preference changes, abstention and disclosure.
Include full history, keyword search and vector retrieval as controls.
The [earlier product survey](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/research/2026-07-10-universal-personal-ai-memory-landscape.md) covers personal memory, provenance and cross-agent portability.
The tables below cover the public numbers I could substantiate.
Do not infer a score for a current ChatGPT, Claude, Gemini, Letta or AgentCore release from a model used as a reader or a historical integration.

## Agent Memory Leaderboard

[Official protocol](https://github.com/AML-memory/agent-memory-leaderboard) and [Cycle 2 results](https://agentmemories.ai/results/cycle-2/) released 2026-11-19.
[aml.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/aml.jsonl) retains all 289 rows from six boards, 239 distinct displayed names, 8,165 numeric fields, versions, submission IDs and available repository URLs.
The [publication payload](https://agentmemories.ai/static/cycle2-display.js) had SHA-256 5087ecb1e5c5cb1a63d195d71f8b81456500c0d5d3aa6dacaa98338c9bfac53d.
The extract keeps the displayed values and coding arms, excluding internal weighting detail.
Unicode names are JSON-escaped.
The academic and industry boards identify open and closed entries.
Commercial subsets can repeat entries.
Text, coding and multimodal have separate tasks.
Only compare within a track and evaluation contract.
Some tasks are private, so local runs cannot establish official placement.

| Track and metric | Leader | Published | Target |
| --- | --- | ---: | ---: |
| Text overall | MemoraX | 69.26 | 84.63 |
| Temporal reasoning | MemoraX | 67.05 | 83.525 |
| Evidence support | ZTE-XYDT-FlexMem | 50.15 | 75.075 |
| Forgetting and suppression | QMEM | 54.64 | 77.32 |
| Abstention | NotOxMem | 96.74 | 98.37 |
| Disclosure minimization | EvidenceMemory | 53.87 | 76.935 |
| Coding overall | MemoraX | 68.00 | 84.00 |
| Multimodal overall | MemoraX | 53.68 | 76.84 |

D is the overall score in each track.
Text Q through X cover facts, multi-hop reasoning, time, governance, personalization, rule execution, safety and streaming.
Text Y through AA cover direct facts, attribution and structured fields.
AB through AE cover aggregation, causality, evidence validation and world knowledge.
AF through AH cover dates, ordering and evolving views.
AI through AM cover current values, conflicts, forgetting, applicability and synthesis.
AN through AP cover preferences, stereotype resistance and personal context.
AQ through AU cover domain reasoning, rules, workflows, empirical inference and formatting.
AV and AW measure abstention and disclosure minimization.
Multimodal Q through V cover retrieval, association, time, learning, personalization and evidence governance.
W through Z cover recall, extraction, atomic retrieval and visual reasoning.
AA through AI cover multi-hop, cross-session, relationship, time, updating, synthesis, implicit preference, insufficient evidence and refusal.
Coding scores distinguish relevant and noisy history across 150 tasks each, with separate feature and bug-fix results.
Coding resource tiers are ordinal and cannot support a numeric speedup claim.

## Other public evaluations

- [amb.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/amb.jsonl) contains 116 [Hindsight comparison rows](https://benchmarks.hindsight.ai/benchmarks) with dataset or run URLs.
  The suite covers LongMemEval-S, LoCoMo, PersonaMem, LifeBench, four BEAM lengths, PrecisionMemBench, SDE-Bench, two ViDoRe variants, LegalBench-RAG, ATM-Bench and SupportBench.
  BEAM 10M counts tokens, while our scaling fixture counts passages.
  AMB runs and external claims are labeled separately.
  External claims can differ even within a group.
  The first five AMB memory families use Gemini 3.1 Pro answers and Gemini 2.5 Flash-Lite grading in the linked comparison.
  Accuracy, first-try fixes, recall and nDCG use a 100-point scale.
  Prices are dollars per thousand searches where supplied.
- [mem0.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/mem0.jsonl) records [Mem0 v1, Table 2](https://arxiv.org/html/2504.19413v1) on LoCoMo.
  Search and total latency are seconds, score is judge percentage, spread is the reported plus/minus and tokens are memory tokens.
  RAG names encode retrieved chunks and chunk size.
  Mem0 reports 200 ms search p95 and 1,440 ms total p95.
  The corresponding targets are 100 and 720 ms under that protocol.
- [tax.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/tax.jsonl) records [MemoryTax v1, Table 2](https://arxiv.org/html/2610.29823v1) for 152 questions.
  Each reader has its own group.
  Build and query are USD excluding the judge, and the five accuracy fields are percentages.
  Missing build cost is left null, never treated as a measured zero.
  The individual category denominators are 70, 32, 37 and 13.
- The [ConvoMem report](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) from Markgatcha/memos contributes 16 overall and 36 category percentages to studies.jsonl.
  The [message rankings](public-benchmarks/convomem.md) reproduce the reported scores using the matched evidence in 387 of 525 questions.
  The name identifies this repository only.
  The raw report records local changes at run time and no immutable model revision.
- [studies.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/studies.jsonl) includes [Memora Table 3](https://arxiv.org/html/2604.20006v1) on obsolete memories across three durations, [MemoryArena Table 3](https://arxiv.org/html/2608.13883v1) on multi-session task success and partial progress, and [lexical-dense fusion Tables 2 and 4](https://arxiv.org/html/2606.04194v1) on LoCoMo retrieval.
  All scores are on a 100-point scale, including fusion fractions multiplied by 100.
  Treat Mem0 progressive retrieval as qualified by the paper's footnote.
  Travel success is zero across all four systems, so 50 points is a stretch goal.
- [claims.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/claims.jsonl) records vendor-specific measurements and direct source links.
  GBrain uses retrieval hit counts, while the QA rows depend on reader and grading choices.
  Its wave B rows use 470 questions and store nDCG at ten as a fraction.
  The target calculation converts that fraction to a percentage and keeps it separate from nDCG at five.
  Attemory reports fractions for all supporting sessions at five and all supporting turns at five and fifty.
  We keep the published precision and compare only the session score with other session runs.
  Its report names the cleaned split and denominator without a file digest.
  [Grove](https://x-arc.ai/releases/grove/benchmark/grove-longmemeval-xarc.pdf?v=20261022) reports 452 complete hits at five on 470 non-abstention questions.
  We inferred any-hit counts by multiplying each published percentage by 470 and rounding to the only compatible integer.
  Tables 2 and 4 and the extraction comparison give 99.36% for hybrid, 96.17% and 97.02% for dense small and large, and 98.94% with GPT-4o mini extraction at five.
  The abstract gives 99.79% for hybrid at ten.
  These reported results were not independently reproduced.
  MemoryHub's majority-of-five figure must be kept separate from single-run results.
  The 94.87 Mastra figure is a reported score and must not be reverse-engineered into a count out of 500.

## CueMap retrieval

[CueMap v0.7.5](https://cuemap.dev/research/longmemeval/) reports 470 non-abstention questions.
The 2026-12-17 [snapshot](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/cuemap.jsonl) keeps all three settings separate from the cleaned session and turn comparisons.
It records percentages and top-20 token counts.
Hit means Recall_Any.
The default attaches the preceding message and expands the top reply, so a result can cover more than one message.
The question-type breakdown uses 64 user, 121 multi-session, 30 preference, 127 temporal, 72 update and 56 assistant questions.
The table does not pin a matching dataset digest and we did not reproduce it.
Do not claim a head-to-head result from these targets.

## Additional tests to qualify

[LongMemEval-V2](https://arxiv.org/abs/2605.12493) tests learning from past work.
[MemoryArena](https://arxiv.org/abs/2602.16313) tests downstream actions.
[Interaction preferences](https://arxiv.org/abs/2610.30485) test whether an assistant avoids repeating a question.
[MemDelta](https://arxiv.org/abs/2606.29914) motivates matched budgets and explicit ablations.
Prioritize those capabilities and private-access tests over tuning a single public set.
No comparable local results for these protocols are claimed here.

## D-ACR dialogue retrieval

[Table 11 of the D-ACR study](https://arxiv.org/html/2612.01976v1#A6) reports the full sets of 1,986 LoCoMo queries and 500 LongMemEval conversations.
[dacr.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/dacr.jsonl) records the ten rows for variable segments, BM25 and Contriever with turn-pair and session retrieval.
The 120 hit, recall and precision fractions are converted to percentages at one, three, five and all returned units.
The 40 N values give mean dialogue turns covered and describe the size of the result.
We retain them separately because this count depends on the retrieval unit and a smaller result can discard evidence.
The first D-ACR result covers an average of 24 turns on LoCoMo and 22 on LongMemEval.
The paper checks evidence turns within retrieved units.
A relevant conversation at rank one on our 1,978 eligible questions does not establish a hit under that rule.
Keep both studies separate until the same annotations, eligibility rules and retrieval budgets can be replayed.

## Hebb Mind session retrieval

The [v4 matrix](https://github.com/afx-team/hebb-mind/blob/4a7e285776584c21ef2e861e3d8776654b868121/eval/reports/locomo/matrix/SUMMARY.md) contains seven successful LoCoMo runs.
[hebb.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/hebb.jsonl) records each configuration, SHA-256 of its report, correct count, mean fractional recall and mean retrieval time in milliseconds.
The failed BGE-M3 runs have no score.
Under [the pinned matrix directory](https://github.com/afx-team/hebb-mind/tree/4a7e285776584c21ef2e861e3d8776654b868121/eval/reports/locomo/matrix), each report is at `<config>/locomo/v4/run-1/locomo.json`.
The Git LFS object ID for the source input matches the LoCoMo SHA-256 in our runner.
All 1,986 question IDs and texts matched across all seven reports.
We joined on `locomo_{index}_q{q}` and recomputed both headline counts and average recall on the same 1,978 eligible questions.

The [scorer](https://github.com/afx-team/hebb-mind/blob/4a7e285776584c21ef2e861e3d8776654b868121/eval/benchmarks/locomo_bench.py#L206-L236) counts a hit if any supporting session is present.
Its confidence is the fraction of distinct supporting sessions retrieved.
[hebb-support.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/hebb-support.jsonl) stores history index, question index and the number covered for BGE large with reranking, the best run on both quality measures.
We multiplied each confidence by its gold session count, checked that it was within 1e-9 of an integer and verified the corresponding hit flag.
Timing uses the report's `avg_retrieval_latency_ms` under concurrency four.
We did not run their software or match their hardware, concurrency or database, so the time is a reference only.

Run `node experiments/memory-bench/compare-hebb.mjs` to compare the first ten blend hits with those reported scores.
Each contextual variant only permutes the same ten sessions.
Tbrain returned at least one supporting conversation for 1,935 questions versus 1,894 in the report, gaining 61 and losing 20.
Halving 84 misses requires 1,936 hits.
Mean recall was 94.9125% versus 91.6697%, below the 95.8348% target.
The runs share labels and a nominal result limit but differ in evidence budgets.
Hebb Mind can count related turns alongside ten primary memories and can repeat sessions.
Tbrain returns one citation per distinct session.
Neither score measures answer quality.

## MemORAI retrieval and answer quality

[MemORAI](https://aclanthology.org/2026.findings-acl.1408.pdf) reports results for LongMemEval-S and LoCoMo-10.
[The ledger](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/memorai.jsonl) includes all 30 answer rows in Table 1, all 30 dataset and method combinations from Tables 2 and 3, and four additional retrieval rows for the two Qwen backbones in Table 12.
We checked that the six retrieval scores for gpt-oss-20B in Table 12 match Tables 2 and 3 and counted them once.
The paper specifies Contriever embeddings, three retrieved results for generation, temperature zero and GPT-4o judging.
Keep these reported values separate from local results until question eligibility, recall aggregation, retrieved units and answer scoring match.

In Table 12, Qwen3-30B-A3B reaches 92.28% session recall and 74.13% turn recall at ten on LoCoMo-10.
These imply half-error targets of 96.14% and 87.065% respectively.
The strongest session recall at ten in Table 2 on LongMemEval-S is 98.54%, implying 99.27%.
It cannot substitute for the fraction of questions with every required session retrieved.

Table 13 prints six numbers for seven named generation metrics, and the middle row conflicts with the column positions of Table 1.
We retain the six numbers in printed order here and exclude the ambiguous table from target selection.

| Backbone | First | Second | Third | Fourth | Fifth | Sixth |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen3-8B | 50.65 | 45.58 | 29.66 | 47.15 | 35.02 | 89.52 |
| gpt-oss-20B | 60.22 | 56.71 | 33.00 | 57.90 | 42.57 | 91.71 |
| Qwen3-30B-A3B | 63.26 | 57.82 | 34.97 | 58.88 | 44.58 | 91.80 |

The PDF SHA-256 is `131b42a05e96e04345af1a46fd8ab7b27fa04b3b75042de84b23b64ee9044c12`.

## MemPalace LoCoMo

The [pinned results table](https://github.com/MemPalace/mempalace/blob/f95a9a279fa19d0712d9e369c47e3032ae65a7d9/benchmarks/BENCHMARKS.md#locomo-1986-multi-hop-qa-pairs) supplies the published percentages in [mempalace.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/mempalace.jsonl).
We separate session, speaker, room and dialogue retrieval.
The 96.3% Haiku figure is for fifteen results.
The reported 100% at fifty fits every session, so it provides no ranking target.
The authors flag the 58.0% Wings v1 result as broken and the 34.2% Palace v1 result as a taxonomy mismatch.
We leave these historical controls out of target selection.

The [scoring code](https://github.com/MemPalace/mempalace/blob/f95a9a279fa19d0712d9e369c47e3032ae65a7d9/benchmarks/locomo_bench.py#L940-L958) takes the initial session number from each label and gives full credit if no label yields a session.
Four questions receive that credit.
Tbrain requires a complete session and turn identifier.
Another four questions have no such label.
We verified both published result files against the question text, history ID and evidence list in the original LoCoMo input.
We also reconstructed each stored recall from the retrieved sessions.
The two published top-ten files reproduce 60.3% raw and 88.9% hybrid recall across 1,986 questions.
On the shared 1,978 questions those become 60.1774% and 88.8646%.
These files do not establish the higher 92.4% BGE large figure.

[mempalace-support.jsonl](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/mempalace-support.jsonl) stores history and question positions followed by three pairs of counts.
Each pair gives the native and strict counts, for gold sessions, hybrid hits and raw hits respectively.
For a replay, download the [hybrid](https://github.com/MemPalace/mempalace/blob/f95a9a279fa19d0712d9e369c47e3032ae65a7d9/benchmarks/results_locomo_hybrid_session_top10_20260414_1649.json) and [raw](https://github.com/MemPalace/mempalace/blob/f95a9a279fa19d0712d9e369c47e3032ae65a7d9/benchmarks/results_locomo_raw_session_top10_20260414_1634.json) JSON files.
Run `node experiments/memory-bench/check-mempalace.mjs locomo10.json hybrid.json raw.json` with those files.
The checker pins all three SHA-256 hashes.

## Agent Memory Bench on conv-26

The [September run](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/RESULTS.md) reports five systems with two GoodMem configurations.
The [probe log](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl) supplies the question order, individual judgments, timing, context sizes and ingestion totals.
Use the per-run table and statistics from those records where the repository overview rounds differently.
The six rows of agent-probes.jsonl include versions and the number of disagreements between string matching and the model judge as metadata.
Only the six fields in scores count toward targets.
This is distinct from the other AMB results in amb.jsonl.
See [the replay](public-benchmarks/probes.md) for scope and reproducibility.
