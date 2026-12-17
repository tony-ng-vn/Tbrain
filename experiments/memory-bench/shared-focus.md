# Finding replies within ten passages

Use five direct matches and up to five selected neighbors when a question may match a prompt better than the reply.
In Tbrain v0.145.0 this is an opt-in search with `mode: "episodes"`, `per_episode: 5`, `limit: 5`, `focus: 5` and `context_limit: 5`.
Keep ordinary context for contiguous reading or use more ranked matches when the relevant passages are far apart.
A shared allowance limits what the agent reads, while the database still fetches up to twelve visible messages per side.

## What changed

The [prior comparison](context-limit.md) spent the extra slots on the nearest messages around higher-ranked matches first.
With shared focus, a likely reply near a later hit can take a slot instead.
Each rank costs half a point, equivalent to one matching term.
The speaker, reply and first-person cues are imperfect, especially outside English.
They only affect extra passages.
An exploratory filter keeping only speakers named in the query among the first ten hits reduced complete coverage from 51 to 45 on the development questions.
A speaker can be mentioned by someone else.

## Transfer across nine conversations

After exploring settings on conv-26, we compared four policies on the other nine public [LoCoMo conversations](https://github.com/snap-research/locomo/tree/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376).
We excluded adversarial questions and the first 20 questions per conversation used in earlier development.
These histories have been used in prior work and are not a blind test.
All 1,208 questions count, including nine with missing or empty labels.
Complete means the page contains every labeled turn and the label set is nonempty.
Gains and losses compare complete sets against the nearest-neighbor policy.

| Policy | Any | Complete | Gained / lost | Median snippet tokens | Median bytes | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ten ranked | 886 | 731 | 47 / 136 | 478 | 3,563 | 4.15 / 6.74 |
| Five plus five nearest, radius two | 947 | 820 | 0 / 0 | 456 | 3,641 | 4.68 / 7.21 |
| Five plus five selected, up to five per hit | 1,000 | 872 | 61 / 9 | 478 | 3,740 | 6.03 / 8.58 |
| Five plus five selected, up to one per hit | 972 | 841 | 56 / 35 | 483 | 3,758 | 5.97 / 8.60 |

Sharing five slots freely raised complete coverage from 67.9% to 72.2%, reducing misses by 13.4%.
Every conversation gained more sets than it lost.
Limiting each hit to one neighbor won on development (64 complete versus 63 for freely shared and 61 for nearest out of 92), but lost more sets on transfer.
Both the radius and the selection policy differ from nearest, so this measures the combined choice.

The [public probe log](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl) reproduced all six [reference rows](probes.md) on 2026-12-17.
Across the original 120 questions including 28 adversarial ones, freely shared focus used a median estimated 510 snippet tokens versus 472 for nearest and a target of 106.
No reader or judge ran, so this comparison cannot establish answer quality, refusal rates or a competitive win.

## Scale and verification

On the [synthetic fixture](episode-scope.md), each of 30 searches for a common word was scoped to a different 200-passage episode within ten million short passages.
The [initial run](data/focus-scale.jsonl) measured median / p95 of 2.284 / 7.799 ms for nearest versus 12.545 / 22.414 ms for freely shared focus.
Repeating the same inputs with caches left intact gave 1.721 / 2.031 versus 2.499 / 3.185 ms.
Reversing the order within each group gave 1.689 / 2.076 versus 2.390 / 2.946 ms.
The initial slowdown warrants caution, since cache state was uncontrolled and the wider windows can require extra reads.
All 2,700 returned IDs, positions and texts across three policies and three passes matched the source rows.
These local handler times exclude transport and do not measure unrestricted searches over ten million messages.

Use the [pinned inputs and disposable setup](probes.md#reproduce) and a separate read-only connection to the synthetic fixture.

```sh
node experiments/memory-bench/context-limit.mjs "$dir/locomo10.json" "$dir/probes.jsonl" --focus
node experiments/memory-bench/focus-scale.mjs "$socket_dir" "$port"
```

The scale script rotates order and repeats in reverse order.
The first line of the saved scale results is the earlier single pass before adding the repeat.
The [public replay](data/shared-focus.jsonl) uses the [same timing and size definitions](context-limit.md#reproduction) as before.
Two runs produced identical ordered ID digests.
The replay checks episode, speaker, text, relative position, uniqueness, per-hit caps, ranked IDs and pagination.
Reopening distinct citations per question across all policies yielded 23,612 matching ID and text checks in each run.
