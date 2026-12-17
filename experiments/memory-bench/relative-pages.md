# Reading fewer messages on the first page

Use a relative score floor when the agent can decide whether to continue after inspecting the leading citations.
Ask for ten directly when all ten will be read.
On December 17, 2026, the v0.142.0 reader used 54.4% fewer response tokens on the first page with a floor of 0.4, but 21.1% more if every deferred result was requested.

## Public replay

Each of 3,919 questions with identifiable evidence from ten [ConvoMem samples](data/convomem-files.json) ran alone in a disposable database transaction.
We compared three cited message searches in the same snapshot, without hints or neighbors.
The relative search allowed up to ten messages scoring at least 40% of that page's first score.
[Per-sample results](data/relative-pages.jsonl) count one compact JSON response per call using o200k_base, excluding prompts, transport and tool declarations.

| First page | Messages | Response tokens | Mean precision | Relevant messages | Complete sets |
| --- | ---: | ---: | ---: | ---: | ---: |
| Up to ten | 35,659 | 4,772,005 | 12.77% | 4,231 | 3,689 |
| Up to three | 11,698 | 2,330,427 | 33.64% | 3,930 | 3,404 |
| Relative | 10,267 | 2,176,135 | 56.73% | 3,964 | 3,431 |

Precision averages the relevant fraction per question with zero for an empty page.
Pooled precision for the relative search was 38.61%.
A complete set includes every labeled message.
Against three, the relative search gained 100 sets and lost 73.
Against ten, it deferred evidence needed for 258 sets.
We checked IDs, source, episode, speaker and the original slice on every page.
For all 3,862 shortened pages, dropping the floor and continuing from the returned offset recovered the remaining IDs in order, with the same final offset as the ten-result control.
Those follow-ups added 3,603,874 tokens.
We did not evaluate an agent's decision to stop or its final answers.

## Transfer and comparison

We explored cutoffs on the first three samples.
Stopping at a drop relative to the previous message retained too many weak matches in long runs of similar scores.
We chose a fraction of the leading score for each page.
A floating-point simulation dropped some exact ties at 40%.
The measurements above use the inclusive PostgreSQL comparison.
The next six samples had been used for other experiments.

We downloaded the tenth sample after choosing the policy.
Of 516 questions, 377 had identifiable support under the [same rule](messages.md#reproduction).
Relative pages completed 327 sets versus 312 with three and 353 with ten.
They gained 18 and lost three against the three-result control.
Mean precision was 52.25%.
This is one additional public persona, so transfer to unrelated archives is uncertain.

The [publisher's current report](https://github.com/Markgatcha/memos/blob/main/docs/artifacts/convomem-525-retrieval.json) still matched the [pinned bytes](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) on December 17.
On those 387 scored questions, the relative page reached 61.85% mean precision against a [55.04% numerical target](messages.md#how-close-is-the-result).
It completed only 339 sets against a target of 364 and 370 with the full page.
The publisher returned a different number of messages.
Do not combine the shorter page's precision with the full page's recall or claim a matched token win.

## Ten million passages

The [scale check](data/relative-scale.jsonl) used twenty alternating pairs of four scoped message queries on a warm local connection.
Two queries in each group included a unique item identifier and two used only a common word.
Both arms allowed ten matches per query.
The relative pages returned 440 matches versus 800 and were faster in 11 pairs.
Median time was 6.72 versus 9.87 ms and p95 was 12.34 versus 14.19 ms.
All 1,240 positions matched independent searches on ID, episode and text.
This excludes resolving episode IDs, external transport and follow-up reads.
The [synthetic fixture](hit-budget.md) does not measure global lookup or hosted performance.

## Reproduction

Use the [isolated setup and pinned public downloads](messages.md#reproduction) with the current ten-sample manifest.
Pipe the responses directly into the counter.
Run the scale step only against the separate synthetic fixture.

```sh
set -eu
set -o pipefail
for sample in published second third fourth fifth sixth seventh eighth ninth tenth; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" --relative
done | uv run --no-project --with tiktoken==0.12.0 python experiments/memory-bench/relative-pages.py
node experiments/memory-bench/budget-scale.mjs "$socket_dir" "$port" --relative
```
