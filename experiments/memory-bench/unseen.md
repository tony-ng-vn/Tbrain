# Skip passages when changing searches

A conversation can contain more than one useful message.
In v0.149.0, pass the IDs of messages you have already checked in `exclude_evidence_ids` when switching to another query or browsing the conversation.
Use `next_offset` instead when continuing the same search.
A passage excluded as a match can still appear as context or in a direct read.

## Public conversations

Both [ConvoMem pools](message-clues.md) used the same three steps.

1. Find up to eight conversations with the question alone.
2. Search those conversations for up to 40 individual messages with the same question.
3. Browse up to 40 user turns across the first four conversations in rounds.
   Compare browsing normally with skipping messages returned in step two.
   Send only IDs from the selected conversations and speaker.

The [results](data/unseen.jsonl) score the union of steps two and three, excluding the initial conversation leads.
New turns are distinct within each question relative to step two.
Complete means every labeled evidence ID appeared, even if a long message required reopening.
Two judgments can share a question because current facts and their history are scored separately.

| 360 questions per pool | First pool before / after | Separate pool before / after |
| --- | ---: | ---: |
| New turns | 11,338 / 14,396 | 11,138 / 14,358 |
| Any evidence | 291 / 292 | 288 / 288 |
| Complete evidence | 277 / 279 | 273 / 274 |
| Browse request and response bytes | 5,611,159 / 5,666,412 | 5,711,713 / 5,797,364 |
| Browse median ms | 0.999 / 1.012 | 0.977 / 0.994 |

All three gains concerned changed facts or their history.
Neither pool lost a complete set.
The additional turns could still distract an agent.
Sending every previous ID in an earlier trial raised traffic to 6,001,263 and 6,122,011 bytes with identical orders.
The runner alternates which browse comes first, verifies each page against source order and reopens 9,578 and 9,453 distinct citations across all steps.
These public pools were used during development.
This uses conversation structure and additional calls, so it cannot count toward the [flat top-ten target](pooled.md).

In a separate simulation on the first pool, weighting shortlist terms by collection frequency instead of using ordinary term matches reached 300 candidate hits versus 285, but only 226 top-ten hits versus 235.
We retained the existing ranking.

## Ten million synthetic passages

On the [scale fixture](candidate-reads.md#reproduce), assume every other turn was already inspected, alternating the starting position by conversation.
The control fetched two pages of 40, removed seen IDs and restored round-robin order on the client.
The filtered call requested 40 fresh turns once.
Both used cited results, including the cost of serializing the JSON request and response.
The timings include local storage and client processing on Node 26.15.0 and PostgreSQL 17.11, excluding setup, readback and hosted transport.

| Conversations | Median ms before / after | Repeat before / after |
| --- | ---: | ---: |
| 1 | 1.851 / 0.917 | 1.650 / 0.862 |
| 4 | 1.809 / 0.954 | 1.719 / 0.927 |
| 10 | 1.918 / 0.978 | 1.903 / 0.987 |
| 40 | 3.264 / 1.613 | 3.187 / 1.540 |

Both passes verified the same 4,800 positions, text, IDs, episodes and roles each.
This deliberately high-overlap case benefits from removing an entire call.
When little overlaps, sending extra IDs can cost more than it saves.

## Reproduce

Use the [two public pools](message-clues.md#reproduce) and the isolated local database setup.
Keep fixture files and intermediate rankings outside the repository.

```sh
set -eu
cd experiments/memory-bench
python3 pooled.py "$D" --conversations > "$D/grouped.json"
python3 pooled.py "$T" --transfer --conversations > "$T/grouped.json"
for dir in "$D" "$T"; do
  node pooled.mjs "$dir/grouped.json" all 10 unseen > "$dir/unseen.jsonl"
  python3 unseen.py < "$dir/unseen.jsonl"
done
for pass in 1 2; do node unseen-scale.mjs "$socket_dir" "$port"; done
```
