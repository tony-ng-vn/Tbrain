# Selecting conversations from previews

When the first few hits repeat the same detail, look for another event or item in the next results.
One sports question needed a volleyball game found at rank twelve, alongside a soccer tournament and a run.
Inspecting more leads helped in this case, but the overall gain was small.

## Manual selection trial

On December 17, 2026, the [frozen vocabulary replay](hints.md) found all supporting sessions in the first five on 446 of 470 LongMemEval-S questions.
Keeping five after inspecting up to fifteen raised that to 447.
The 237 development questions retained their original order.
On 233 reserved questions the result went from 218 to 219 complete sets, with no losses.
Of 890 labeled sessions across both splits, 866 were selected versus 864 before.
Three questions require more than five sessions.

We generated 128-unit previews without answers, gold session IDs, timestamps or answer markers.
The reviewing agent used questions and excerpts from the reserved split, including abbreviated snippets and filtered lists of potentially relevant later hits.
The review focused on counts, totals and ordering and was selective.
The agent had seen earlier questions, aggregate scores and some prior diagnostics.
It recorded [eight changes](data/agent-picks.json) before scoring, using one-based ranks and the digest of the ordered passage IDs.
All other questions kept their first five.
The scorer can replay these choices, but cannot reproduce a fresh agent's judgment.
These choices are outside the product.
They do not change the default ranking or establish a blind result.

The [Attemory report](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md#benchmark-results) still showed 0.9638 for the large model at five on the measurement date.
The half-error target is 462 complete sets, leaving 15 even with these choices.
The agent inputs and selection costs differ from the published protocol.

## Database reads

The timing trial compares v0.148.1 with 5dee709 on Node 26.15.0 and PostgreSQL 17.
It uses the same inputs in both arms and alternates which reader goes first.
The second request browses the original first five leads independently of manual choices.
It requests up to forty turns across those episodes with the same preview length.

| 470 pairs each | Database bytes before / after | Median ms | p95 ms | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Rank conversations | 10,277,584 / 9,266,421 | 12.405 / 12.030 | 42.364 / 42.121 | 269 |
| Browse previews | 27,932,585 / 5,387,556 | 3.164 / 1.615 | 3.687 / 1.928 | 460 |

[Results](data/selection.jsonl) measure bytes received on the PostgreSQL connection and local storage time, excluding independent checks.
The preview responses were identical, so there was no model input saving.
The runner checked IDs, episodes, speaker and original text for 6,976 leads and 18,772 browsed turns.
It reopened each lead with its citation offset and verified role and text.
A preliminary run also measured 80.7% fewer browse bytes, with median time moving from 2.902 to 1.536 ms.
The savings depend on how much text falls outside each preview.
Keyword hits and explicit reads can start anywhere and still require the original.

On [ten million short passages](candidate-reads.md#reproduce), database bytes fell from 3,337,260 to 2,148,090 over 240 paired pages.
Both the [first](data/selection-scale.jsonl) and [repeat](data/selection-warm.jsonl) runs verified 9,600 positions, original slices and readbacks each.
The ten-conversation first-page p95 rose from 8.595 to 8.932 ms on the first run.
On repeat it fell from 1.473 to 1.206 ms.
These measurements do not predict hosted latency.

## Reproduce

Use the [isolated setup](README.md#how-to-run-it) and verified cleaned S file.
Keep the intermediate public passages outside the checkout.

```sh
set -eu
base=$(mktemp -d)
git archive 5dee709 package.json scripts/brain.mjs scripts/lib | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
cd experiments/memory-bench
node episodes.mjs "$dir/s.json" --selection "$base" > "$dir/selection.jsonl"
python3 selection.py < "$dir/selection.jsonl"
node browse-scale.mjs "$base" "$socket_dir" "$port" --preview
node browse-scale.mjs "$base" "$socket_dir" "$port" --preview
```
