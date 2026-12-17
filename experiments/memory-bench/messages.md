# Message search on ConvoMem

Use `mode: "messages"` for a question whose evidence may cluster in one conversation.
Use `episodes` to reserve room for different conversations.
Message search scores individual matches directly and drops the length penalty that can hide a detailed answer behind a short reply.
It shares the existing positive terms, speaker preferences and 512-candidate limit.
Literal, exact and episode rankings stay unchanged.

For the optional v0.129.0 policy that uses spare slots for adjacent evidence, see [filling short pages](remaining.md).

The current [score tie comparison](message-ties.md) supersedes the v0.128.0 measurements below.
Use commit 385325a to replay the earlier rankings.

## How close is the result?

On 2026-12-17 we checked the [published report](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) against the current file on the publisher's main branch.
The bytes matched and scoring the recorded message IDs reproduced all 52 metrics.
Tbrain v0.128.0 met 24 of the 52 numerical half-error thresholds on this sample, up from 14 on v0.127.0.
Both versions met all eight overall hit and evidence recall thresholds at five and ten.
Both met the three category retrieval measures each for changing facts and preferences.
The newer version also met the mean reciprocal rank and nDCG targets overall at five and ten, and at ten for assistant facts, changing facts and preferences.
This counts scores from a single published run with an unpinned model revision and a dirty source tree.
We did not rerun the publisher's engine.
Use this comparison for retrieval on this sample only.

| Measure | Published | Half-error target | Episodes | Messages |
| --- | ---: | ---: | ---: | ---: |
| All evidence in five, count | 297 | 342 | 338 | 343 |
| All evidence in ten, count | 340 | 364 | 344 | 368 |
| Any evidence in ten, % | 90.96 | 95.48 | 91.47 | 96.38 |
| Mean evidence recall at ten, % | 89.41 | 94.70 | 90.18 | 95.74 |
| Mean precision at ten, % | 10.08 | 55.04 | 18.25 | 12.76 |
| Mean reciprocal rank at ten, % | 65.36 | 82.68 | 75.41 | 83.62 |
| nDCG at ten, % | 70.49 | 85.24 | 78.52 | 85.85 |

The published run missed 47 complete sets at ten and message search missed 19.
At five the new mode gained ten complete sets and lost five against episode search.
At ten it gained 24 and lost none.
A trial raising the per-episode cap alone reached 362 at ten.
Giving every speaker equal weight in that trial reduced complete coverage to 82.69%.
We chose direct message scoring after exploring alternatives on the published sample, so treat it as development evidence.

Precision divides by the number of results returned.
The ten-result requests returned 3,478 messages versus 2,207 for episode search.
Only 440 relevant positions exist, so even a perfect ranking filling ten slots on every question could reach only 11.37% precision.
The precision target therefore also requires knowing when to return fewer passages.
The reference was perfect on all three retrieval measures for user facts and abstention examples.
Tbrain missed one complete set in each category.
Retrieving abstention evidence does not establish a correct refusal.

## Choosing which reply to read first

Version 0.128.0 reorders the first five message matches before paginating.
For user and assistant turns, each distinct indexed term between 12 and 24 increases the multiplier from one to two.
Repeated words do not increase this count.
The first five form a fixed set, so even a long sixth match cannot displace one of them.
The change can affect the neighbors returned under a shared context budget.
An agent looking for a short correction should check more than the first match.

We tested downweighting questions, which improved first hits only from 265 to 269 in a simulation on the published questions.
An unrestricted length preference reduced complete coverage from 741 to 723 on the nine additional [LoCoMo histories](context-limit.md) and increased median estimated snippet cost from 516 to 604.
We rejected it.
The final rule only applies to dialogue speaker codes used by the archive and session importers.
It leaves those named-speaker LoCoMo turns unchanged.
The cutoffs are development choices and do not establish a general relationship between length and truth.

The table counts questions with a supporting message in position one.
The last column reports median characters in the first returned passage, including the fixture's speaker prefix and counting an empty page as zero.

| Sample | Scored | v0.127.0 | v0.128.0 | Gained | Lost | Characters before / after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Published | 387 | 265 | 293 | 35 | 7 | 212 / 235 |
| Second | 378 | 265 | 295 | 34 | 4 | 203.5 / 216 |
| Third | 414 | 303 | 339 | 38 | 2 | 228.5 / 242 |
| Fourth | 390 | 296 | 310 | 22 | 8 | 203.5 / 219 |
| Fifth | 395 | 276 | 307 | 37 | 6 | 207 / 233 |
| Sixth | 394 | 260 | 298 | 47 | 9 | 185 / 209 |

The sixth persona was the next file in the pinned dataset listing and was reserved until the rule was chosen.
394 of 522 questions had matched evidence.
Mean reciprocal rank at ten rose from 76.93% to 83.35% there.
Across all 2,358 scored questions, the first five IDs matched as sets, later IDs through ten matched in order and all episode controls stayed identical.
The current replay checked 34,818 citation reads across the two search modes.
At a fixed five or ten results precision and recall are unchanged.
The gain is in what a caller sees first.

### Scale cost

We compared both checkouts with compact message search at limit ten on the ten-million-passage fixture.
Twenty distinct serial IDs used the same formula as [exact search](exact.md#serial-ids-in-v01251).
For a second test we searched for `project` within the episode of each hit.
We alternated execution order, then repeated with reversed order on the same read-only PostgreSQL 17 connection.
All responses matched, including 440 separate citation checks over both passes.
The table shows nearest-rank milliseconds for search only on the warmed second pass.

| Query | Old median | New median | Old p95 | New p95 |
| --- | ---: | ---: | ---: | ---: |
| Unique ID | 1.13 | 1.18 | 1.31 | 1.46 |
| Common word inside one episode | 1.44 | 1.51 | 1.64 | 1.84 |

An earlier run without that warmup had scoped p95 of 27.34 and 28.59 ms respectively.
The small warm timing differences do not demonstrate hosted speed.

## Earlier checks on v0.127.0

We checked the same approach against four more public personas.
All samples have seen previous experiments and no additional published system scores are assumed.
Each row counts questions with every supporting message in ten results.

| Sample | Scored | Episodes | Messages | Gained | Lost |
| --- | ---: | ---: | ---: | ---: | ---: |
| Second | 378 | 326 | 347 | 21 | 0 |
| Third | 414 | 374 | 389 | 16 | 1 |
| Fourth | 390 | 348 | 366 | 18 | 0 |
| Fifth | 395 | 349 | 364 | 15 | 0 |

Across all five samples the replay verified 29,146 returned IDs and excerpts through separate evidence reads.
On the [LoCoMo development questions](context-limit.md), ten messages recovered 53 complete sets out of 92 versus 51 for ten episode hits, with three gains and one loss.
Any support fell from 62 to 61 and median estimated snippet tokens rose from 466 to 525.
Five episode matches plus five nearby passages still did better on complete sets there.

On the [ten-million-passage fixture](exact.md#serial-ids-in-v01251), twenty unique ID queries returned identical compact hits in message and default episode mode with all twenty citations verified.
Alternating which ran first on an open read-only PostgreSQL 17 connection gave message search a nearest-rank median of 1.99 ms and p95 of 2.56 ms versus 2.02 and 2.85 ms for episode search.
These are rare terms on short synthetic passages and exclude transport and readback.
They cannot predict broad searches or hosted latency.

## Reproduction

Run the following offline to compare the [stored rankings](data/convomem-messages.jsonl) against the [published rankings and relevance labels](data/convomem-reported.jsonl).

```sh
node experiments/memory-bench/compare-convomem.mjs --messages
```

For a fresh run, follow the [isolated database setup](README.md#how-to-run-it).
Use the [Salesforce ConvoMem files](https://huggingface.co/datasets/Salesforce/ConvoMem/tree/e3e9b39115b02346824c70d349350de738f8be41) under their dataset terms.
The [manifest](data/convomem-files.json) pins each file and the reference report.
Each question gets a separate transaction with one episode per conversation.
The query is unchanged and the two calls use limit ten without surrounding context.
The episode comparison allows five passages per episode.
Relevance requires the same speaker and text as a labeled message.
The runner verifies the exact relevant IDs against the published report and excludes the same 138 of 525 questions without matched evidence.
Output contains positions and category names only.
To reproduce the comparison, run this checkout's replay script a second time with its store import pointing to the same module in [v0.127.0](https://github.com/tony-ng-vn/Tbrain/tree/581aaf3).
Use the current manifest for both versions, including the sixth persona.
Compare the first message ID against the gold positions before scoring each top-five set and remaining sequence.

```sh
export dir=$(mktemp -d)
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from "node:fs";
const m=JSON.parse(readFileSync("experiments/memory-bench/data/convomem-files.json"));
async function save(url,name) {
  const res=await fetch(url);
  if (!res.ok) throw Error(String(res.status));
  writeFileSync(process.env.dir+"/"+name,new Uint8Array(await res.arrayBuffer()));
}
const file="convomem-525-retrieval.json";
await save("https://raw.githubusercontent.com/Markgatcha/memos/"+m.reportRevision+"/docs/artifacts/"+file,file);
const base="https://huggingface.co/datasets/Salesforce/ConvoMem/resolve/"+m.revision+"/core_benchmark/evidence_questions/";
for (const [i,sample] of m.samples.entries()) for (const key of Object.keys(sample.files)) {
  const n=key==="changing"?2:1;
  await save(base+key+"_evidence/"+n+"_evidence/"+sample.file,i+"-"+key+".json");
}
JS
for sample in published second third fourth fifth sixth; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" > "$dir/$sample.jsonl"
done
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {load} from "./experiments/memory-bench/score.mjs";
const rows=readFileSync(process.env.dir+"/published.jsonl","utf8").trim().split("\n").map(JSON.parse);
assert.deepEqual(rows.map(({episodes,messages,...rest})=>rest),load("convomem-reported"));
assert.deepEqual(rows.map(({index,episodes,messages})=>({index,episodes,messages})),load("convomem-messages"));
JS
```
