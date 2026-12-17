# Distinct clues in crowded message searches

Tbrain v0.147.0 found a labeled message in the first ten for 235 of 360 rows in the [published flat pool](pooled.md), up from 227 at 56b8226.
The [memsystem-pi report](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/docs/convomem-workload-evaluation-summary.json) implies 208 hits.
Halving its 152 misses requires 284 hits.
The gap is 49.
The publisher's main report matched the pinned bytes on December 17, 2026.
Replaying the old reader reproduced all 98 recorded local scores.

## Why results changed

Hundreds of messages repeating one common word could crowd out the only match for two clues.
For multi-term message searches, PostgreSQL's `ts_rank` now limits the influence of repetition when selecting up to 512 eligible candidates.
If the shortlist fills, each term's existing weighted importance is multiplied by its square root during scoring.
A rarer clue can then outweigh repetitions of common ones.
An unusual word can also distract from the right answer.
The shortlist change alone reached 229 hits at ten and 263 at fifty in development.
We also tried removing the preference for personal details, which lost more cases than it gained at ten on the other two development personas.
We kept that preference.

This changes message ranking only.
Single-term, literal, exact, episode and browse searches keep their existing behavior.
Use source and speaker filters when attribution matters, and verify the original passage before relying on the first result.

## Flat message retrieval

Each pool uses 360 rows covering six tasks, including the same 60 changing questions scored for current facts and for history.
The query alone entered retrieval.
Each message stood alone without conversation structure, persona, answer, hints, speaker restriction or follow-up search.
Each cell gives the old and new number of rows containing at least one labeled message unless otherwise noted.

| Measure | [Published pool](data/message-pool.jsonl) | [Separate pool](data/message-pool-transfer.jsonl) |
| --- | ---: | ---: |
| Any matching term before selection | 324 / 324 | 335 / 335 |
| Any in the 512 candidates | 281 / 285 | 293 / 298 |
| First result | 148 / 148 | 149 / 151 |
| First ten | 227 / 235 | 242 / 252 |
| All labeled messages in ten | 199 / 207 | 216 / 225 |
| First fifty | 261 / 268 | 280 / 284 |
| Top-ten gains / losses | 8 / 0 | 12 / 2 |
| Other-persona slots at fifty | 9,062 / 9,119 | 8,684 / 8,720 |

Of the eight gains in the original pool, four were outside the old shortlist and four were previously at ranks 11 through 50.
Six previously correct first results moved down within the first ten.
The new reader still misses 125 rows at ten.
In 36 there is no shared indexed term, in 39 the shortlist omits all relevant messages, and in 50 the ranking puts the first relevant message too low.
The [full comparison](data/pooled-clues.jsonl) includes the wrong-persona regression from 50.34% to 50.66% using the published denominator.
This is distraction within one authorized public pool.
No private data or model inference was used.

The original pool informed development.
After choosing the scoring rule, we built another pool with the same builder and three different public personas.
We skipped the internal auditor because the required user questions file was unavailable.
The resulting 20,264 messages and 422 labels are separate from the original 21,094 messages and 431 labels.
The second pool has no published competitor score.
The two pools checked 17,986 and 17,928 returned passages per reader for ID, episode, speaker, text and read pointer.
The new version reopened 6,622 and 6,404 distinct citations respectively.
These are retrieval checks without an answer judge.

## Ten million synthetic passages

On the [indexed fixture](episode-scope.md), each message query combined a topic, a track and a unique item without restricting the episode.
Both versions found the item first and the correct track in all ten slots.
All 1,200 ID, episode and text readbacks matched.

| Pass | Old p50 / p95 ms | New p50 / p95 ms | New faster |
| --- | ---: | ---: | ---: |
| First | 19.791 / 1534.716 | 12.004 / 1532.672 | 15 / 30 |
| Reversed repeat | 18.059 / 28.859 | 10.194 / 20.343 | 15 / 30 |

The [local timings](data/message-clue-scale.jsonl) alternate query order and reverse it for the same 30 inputs on one open PostgreSQL 17 connection.
They use nearest rank, exclude citation verification and do not control OS or database caches.
The first pass encountered disk reads.
The equal split in paired wins does not support a speed claim from the medians.

## Reproduce

Use the [pinned builder, licensed data and isolated setup](pooled.md#repeat) with PyArrow 25.0.1.
Run from the repository root with D pointing to the original generated pool, T to a separate empty directory and the socket and port pointing to the synthetic fixture.
Keep rankings and public data outside the repository.

```sh
set -eu
base=$(mktemp -d)
git archive 56b8226 package.json scripts/lib scripts/brain.mjs | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
python "$BUILDER" --output "$T" --queries-per-task 20 --filler-conversations 40 --seed 7 --personas \
  21863ea9-dde4-4917-87d4-2c4af770144a_Events_Coordinator.json \
  2421a17c-5d96-467e-b68b-2b175771bb38_Customer_Support_Operations_Analyst.json \
  278c493a-a393-42ad-97bf-d048bb6e4456_Solutions_Engineer__Presales_Consultant.json
cd experiments/memory-bench
python pooled.py "$D" > "$D/fixture.json"
python pooled.py "$T" --transfer > "$T/fixture.json"
for dir in "$D" "$T"; do
  node pooled.mjs "$dir/fixture.json" all 50 audit "$base" > "$dir/old.jsonl"
  node pooled.mjs "$dir/fixture.json" all 50 audit > "$dir/new.jsonl"
  python message-pool.py "$dir" "$dir/old.jsonl" "$dir/new.jsonl"
done
python pooled.py "$D" "$D/new.jsonl" | diff data/pooled-clues.jsonl -
node message-clue-scale.mjs "$base" "$socket_dir" "$port"
```
