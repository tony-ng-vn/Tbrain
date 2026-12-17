# Searching across three ConvoMem personas

See [distinct message clues](message-clues.md) for the v0.147.0 replay and its separate transfer check.
Use commit 56b8226 to reproduce the earlier flat scores below.

On December 17, 2026 Tbrain v0.138.0 found a relevant message in the first ten on 227 of 360 rows.
The [memsystem-pi report](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/docs/convomem-workload-evaluation-summary.json) implies 208.
Halving those 152 misses requires 284 hits, leaving a gap of 57.
This is a comparison of message retrieval with a published run.
We did not rerun Qwen, measure answer correctness or establish a speed advantage.

## Matched protocol

Both hashes matched the published report, covering the 21,094-message Parquet corpus and the question and relevance files with 431 judgments.
The [builder](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/service/benchmarks/build-convomem-pilot.py) skips three ambiguous examples.
It uses the final labeled message for current facts and all labeled messages for history.
These are the same 60 questions scored twice.
There are no timestamps to independently establish recency.
The first persona and earlier ConvoMem experiments informed development.
These public rows are not a blind test.

We searched the question alone in messages mode with no source or speaker restriction.
Each corpus row was its own episode, with the same speaker title, newline and text used by the [evaluator](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/service/src/memsystem/workload_evaluation.py).
No persona, task, answer or label entered retrieval.
We checked the ID, episode, text and speaker of all 17,986 hits and reopened all 6,367 distinct citations.
Two rows stopped at 43 results.
We retained the published denominator of 50 for the other-persona fraction, which slightly favors short pages.

| Task | Qwen hits at 10 | Tbrain hits at 10 | Qwen hits at 50 | Tbrain hits at 50 |
| --- | ---: | ---: | ---: | ---: |
| User | 50 | 50 | 55 | 55 |
| Assistant | 59 | 51 | 60 | 55 |
| Current | 27 | 36 | 45 | 41 |
| History | 48 | 54 | 57 | 57 |
| Preference | 15 | 24 | 24 | 33 |
| Implicit | 9 | 12 | 12 | 20 |
| Total | 208 | 227 | 253 | 261 |

At 30 the totals were 243 and 254.
[All 98 paired values](data/pooled.jsonl) include recall, reciprocal rank and discounted gain.
Tbrain trailed on reference token coverage at 50 (34.2% versus 37.5%) and returned more messages from other personas (50.3% versus 35.4%).
These synthetic personas shared a single authorized pool.
Keep real access boundaries in force even when searching across sources.

## Agent follow-up

A trial multiplying the scores of messages containing change words by four dropped first-persona hits at ten from 72 to 52 across the six tasks.
We rejected the automatic boost.
Instead, an agent can try a separate search requiring words it chooses.

For the 60 current questions only, we restricted both searches to user messages.
In the second we required any of the fixed [change terms](pooled.mjs) before ranking.
This uses task knowledge and is separate from the comparison above.
The vocabulary was chosen on the first 20 cases before testing the other 40 in this experiment.

| Depth | User only | With filter | Gained | Lost |
| --- | ---: | ---: | ---: | ---: |
| 1 | 13 | 16 | 3 | 0 |
| 3 | 30 | 32 | 4 | 2 |
| 5 | 36 | 36 | 3 | 3 |
| 10 | 39 | 38 | 3 | 4 |

On the other 40 cases the first result improved from 8 to 10, while the first ten fell from 27 to 26.
Keep an unrestricted search when an update might omit those words.
The filter supplies no proof that an update is authoritative.

## Scale and alternatives

On the [ten-million-passage fixture](exact.md) we searched for a topic and track within either of two cases.
Each of 20 searches had 1,000 track matches before the constraint.
Only 100 were in the requested cases.
In both messages and episodes mode, post-filtering the first ten hits kept 20 of 200 matching both the cases and track.
Applying the filter before ranking returned 200 of 200.
Expanding all four combinations into a literal Boolean query also returned 200 of 200.
The new option keeps the constraint separate from the ranking question.
We verified all 1,200 returned citations across the three arms and two modes.
These are synthetic coverage checks with no latency claim.

## Repeat

Use the [Salesforce ConvoMem](https://huggingface.co/datasets/Salesforce/ConvoMem/tree/e3e9b39115b02346824c70d349350de738f8be41) data only as permitted by its CC BY-NC 4.0 license.
Use the linked builder and report at the pinned revision, PyArrow 25.0.1 and a scratch directory D.
Save the report as ref.json under D.
Run from this directory with DATABASE_URL_DEV pointing to a disposable loopback PostgreSQL instance and BRAIN_SCHEMA set to brain_dev.
Keep downloaded files and local rankings outside the checkout.

```sh
python "$BUILDER" --output "$D" --queries-per-task 20 --filler-conversations 40 --seed 7
python pooled.py "$D" > "$D/fixture.json"
node pooled.mjs "$D/fixture.json" all 50 > "$D/plain.jsonl"
python pooled.py "$D" "$D/plain.jsonl" > "$D/results.jsonl"
diff data/pooled.jsonl "$D/results.jsonl"
for arm in user updates; do
  node pooled.mjs "$D/fixture.json" all 10 "$arm" > "$D/$arm.jsonl"
done
node filter-scale.mjs "$SOCKET_DIR" "$PORT"
```

For the follow-up, pair the two outputs by index and check membership of the single gold ID in each prefix.
The last command needs the separate synthetic tbrain_ten_million database.
