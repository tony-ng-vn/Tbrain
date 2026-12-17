# When to browse a conversation

In v0.146.0 an agent can browse a single episode without guessing keywords.
Try this when a prior hit points to the right conversation but its wording differs from the question.
When looking for earlier advice, keep assistant replies in scope.
Restricting the follow-up to user turns missed two complete sets that the next page of keyword results found.

## What an additional call recovered

We replayed 360 rows in the [pooled ConvoMem experiment](pooled.md) on December 17, 2026.
The [shortlist](shortlist.md) preserves 486 conversation boundaries for 21,094 messages.
The first call asked for eight episodes using the question alone.
A second call requested up to 40 ranked messages from those episodes.
The third call either continued the search at offset 40 or browsed the first ten visible user turns in each of the first four episodes.
Only the returned episode IDs determined the selection.
The user filter was fixed for all questions, including assistant facts.

| Evidence in message pages | Any / 360 | Complete / 360 | Extra slots used | Extra response bytes |
| --- | ---: | ---: | ---: | ---: |
| First 40 ranked | 275 | 256 | 0 | 0 |
| Then up to 40 more ranked | 279 | 262 | 11,343 | 5,139,899 |
| Then up to 40 user turns | 291 | 277 | 14,038 | 5,433,036 |

Both alternatives allowed the same number of slots.
Browsing filled more and cost 5.7% more JSON bytes for the extra call.
The coverage comparison counts distinct message IDs across both message pages, excluding the initial episode leads.
A complete set requires every labeled message ID, including all historical messages for a history question.
Some ranked excerpts were partial, so finding the ID alone does not establish that the answer was visible.

Compared with continuing, browsing gained 17 complete sets and lost two.
Ten gains came from implicit connections, four from history, two from current facts and one from preferences.
The implicit task moved from 24 to 34 complete sets out of 60.
Both losses were assistant facts.
Of the extra slots, 4,390 of 14,038 browsed turns and 3,960 of 11,343 ranked matches belonged to another persona.
A lower rate still produced more distractions in absolute terms.

## If only one message page fits

We also tried spending the same 40 slots in a single call after finding the episodes.
The separate branches use the leading conversations in their original order.
Each response shares repeated passages across branches.

| Slots per question | Any | Complete | Complete gained / lost vs ranked | JSON bytes |
| --- | ---: | ---: | ---: | ---: |
| 40 ranked | 275 | 256 | 0 / 0 | 6,524,819 |
| 10 ranked plus 10 ranked user turns in each of three episodes | 271 | 251 | 4 / 9 | 4,331,641 |
| 10 ranked plus 10 browsed user turns in each of three episodes | 276 | 258 | 16 / 14 | 5,647,444 |
| 20 ranked plus 5 browsed user turns in each of four episodes | 279 | 262 | 15 / 9 | 5,962,942 |

We inspected the public labels and explored multiple splits before this comparison.
The same 60 changing questions count once for current facts and once for history.
These results are exploratory.
The [published Qwen report](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/docs/convomem-workload-evaluation-summary.json) matched the pinned copy byte for byte on the measurement date.
Its flat top-ten comparison cannot credit extra conversation structure or additional pages.
No agent chose when to stop and no answer judge ran.

## Reproduction and scale

Use the [pinned data, builder and disposable setup](pooled.md#repeat) and the separate [ten-million-passage fixture](episode-scope.md).
Run from this directory at commit `dcc90f3` for the original single-episode benchmark.
See [browsing several conversations](browse-rounds.md) for the paired replay.

```sh
python pooled.py "$D" --conversations > "$D/grouped.json"
node pooled.mjs "$D/grouped.json" all 10 browse > "$D/browse.jsonl"
python compare-browse.py "$D" "$D/browse.jsonl" | diff data/browse.jsonl -
node browse-scale.mjs "$socket_dir" "$port"
```

The [public results](data/browse.jsonl) measure serialized cited responses with a limit of 1,600 UTF-16 units per passage.
The runner verified each excerpt, ID, speaker and conversation against the fixture, including the order and continuation of browsed turns.
It reopened 11,967 distinct citations.
Two runs reproduced every ordered message ID.
The scoring script reads persona labels only after retrieval.

On the [synthetic run](data/browse-scale.jsonl), each of 30 groups requested ten turns each from four distinct 200-passage episodes, then continued from the returned offsets.
Nearest-rank median / p95 was 6.862 / 10.214 ms on the first page and 5.050 / 8.130 ms on the second.
All 2,400 positions matched the source order and every citation reopened with matching ID, text and role.
These local storage calls used short messages without role filters, excluding discovery, verification and network time.
