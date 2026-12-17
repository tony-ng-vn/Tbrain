# Browsing several conversations

Use one `browse` search with `episode_ids` to take turns across a list of conversations.
Keep independent searches when each conversation needs its own limit or continuation.
Reading the first user message in forty conversations rarely answered these questions.
Reading deeper in four conversations was much more useful.

## Public replay on December 17, 2026

We searched 360 questions in each of the [two ConvoMem pools](message-clues.md#reproduce) for up to 40 episode leads, without hints.
We restored the original conversation boundaries for this experiment, giving 486 conversations in the original pool and 481 in the separate pool.
For each question we kept the first four, ten or forty leads and browsed user turns with a cited text limit of 1,600 UTF-16 units.
The fixed control at dcc90f3 asked for ten, four or one turn per conversation respectively, batching eight searches per call.
The v0.148.0 reader shared the same total allowance across those IDs in one call, cycling in list order.
If fewer leads were available, both allowances fell equally.
The role restriction can miss assistant evidence.
The separate pool was checked after choosing these widths and had already been used in other experiments.

| Pool | Leads | Old / new calls | Median ms | p95 ms | Old / new turns | Complete from turns | Complete with leads |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 4 | 360 / 360 | 1.342 / 1.050 | 1.469 / 1.195 | 14,038 / 14,400 | 148 | 232 |
| Original | 10 | 720 / 360 | 2.591 / 1.183 | 2.804 / 1.319 | 14,400 / 14,400 | 53 | 213 |
| Original | 40 | 1,790 / 360 | 7.922 / 2.146 | 8.361 / 2.336 | 14,310 / 14,310 | 0 | 194 |
| Separate | 4 | 360 / 360 | 1.303 / 1.042 | 1.501 / 1.225 | 14,026 / 14,383 | 129 | 232 |
| Separate | 10 | 718 / 360 | 2.533 / 1.159 | 2.837 / 1.349 | 14,356 / 14,360 | 49 | 216 |
| Separate | 40 | 1,792 / 360 | 7.703 / 2.110 | 8.435 / 2.398 | 14,330 / 14,330 | 0 | 201 |

Complete means all labeled message IDs were present, with identical counts for both readers.
The last column also counts the corresponding ranked leads.
These measurements concern the follow-up only, excluding discovery, readback, network and model time.
The [published report](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/docs/convomem-workload-evaluation-summary.json) matched the pinned bytes on the measurement date.
Its flat retrieval protocol gives no credit for these extra calls or conversation structure.

[Token counts](data/browse-rounds.jsonl) use o200k_base on compact JSON arguments and responses once each, excluding tool schemas and transport.
Across both pools the 40-lead requests used 39.5% fewer tokens and responses used 6.5% fewer.
Four-lead responses grew 1.7% because they included 719 additional turns.
No returned turn was truncated in this experiment.
We verified every fixed result was present, including its role, source episode and original text.
We checked the interleaved order and next offset independently against the input and reopened 8,089 and 7,980 distinct citations including leads, following text continuations to the end.
A second run matched all ordered IDs.

## Scale and limitations

On the [ten-million-passage fixture](candidate-reads.md#reproduce), we checked two pages per group for 30 groups at each width without role restrictions.
All 9,600 positions matched the control and source order, with independent ID, text and role readbacks.
On [warm reads](data/browse-rounds-scale.jsonl), 40 conversations took 5.321 / 1.487 ms at the median for page one and 5.264 / 1.857 ms for page two.
Ten conversations fell just short of a twofold gain on page one (1.954 / 0.986 ms).
Single conversations used the direct plan and moved from 0.897 to 0.917 ms on page two.
In development, routing even one conversation through a list added a second sort, so we kept the direct plan.
A list may need up to the offset plus the page size and one lookahead from each conversation before merging.
Deep offsets and very long conversations may cost more.
Timings used Node 26.15.0 and PostgreSQL 17 on one Mac, alternating the first reader.

## Reproduce

Use the [disposable setup](pooled.md#repeat) and [two pinned pools](message-clues.md#reproduce).
Run from the repository root, with the original pool at D and the separate pool at T.
Keep intermediate text outside the repository.

```sh
set -eu
base=$(mktemp -d)
git archive dcc90f3 package.json scripts/brain.mjs scripts/lib | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
cd experiments/memory-bench
python pooled.py "$D" --conversations > "$D/grouped.json"
python pooled.py "$T" --transfer --conversations > "$T/grouped.json"
for dir in "$D" "$T"; do
  node pooled.mjs "$dir/grouped.json" all 10 rounds "$base" > "$dir/rounds.jsonl"
  python browse-rounds.py "$(basename "$dir")" < "$dir/rounds.jsonl"
done
node browse-scale.mjs "$base" "$socket_dir" "$port"
```

Use PyArrow 25.0.1 and tiktoken 0.12.0.
The scale output lists each page in order with the control first.
