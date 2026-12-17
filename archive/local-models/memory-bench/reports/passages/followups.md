# Finding supporting turns after the first page

The [short reply reader](short-replies.md) often finds a useful message in its second batch but puts it below the first ten results.
Reducing the penalty on the whole batch cost three complete first pages on the first history in an exploratory replay.
The new rule only changes the order after the natural first page, regardless of the requested limit.

For eligible local wide passage searches, the reader keeps the original first page and sorts the remaining scored hits through position twenty.
It adds four points for a non-overlapping span in the leading episode with a gap of at most 300 source text units on either side.
Offsets use JavaScript UTF-16 code units.
Both speakers can supply evidence.
It also reduces the second batch penalty from three points to two in this part of the result.
Ties retain the earlier order.
This uses the offsets of already eligible citations and adds no model calls or database requests.

## Ten timestamped LoCoMo histories

Complete coverage requires every annotated turn for each of 1,540 answerable questions.
The reader follows continuation offsets for fixed cutoffs.
The [paired orders](../../results/passages/followups.jsonl) record positions in the [previous twenty results](../../results/passages/reply-orders.jsonl).
All 1,986 questions, including adversarial questions, retained identical first pages and identical sets of twenty citations.

| Complete evidence | Previous | Current | Gained | Lost |
| --- | ---: | ---: | ---: | ---: |
| First page | 950 | 950 | 0 | 0 |
| Five results | 975 | 985 | 13 | 3 |
| Ten results | 1,068 | 1,082 | 16 | 2 |
| Twenty results | 1,126 | 1,126 | 0 | 0 |

Across all 1,986 questions, median estimated context fell from 268 to 263 tokens at five and from 538 to 523 at ten.
These estimates use newline-joined citation text at four characters per token and exclude metadata.

At ten, complete coverage rose from 104 to 106 of 152 on the first history, 508 to 514 of 733 on histories two through six and 456 to 462 of 655 on the last four.
We examined all three groups while comparing proximity ranges, penalties and how much of the page to protect.
These are exploratory results and need confirmation on independent conversations.

Single-hop questions accounted for twelve of the fourteen net gains at ten.
Open-domain coverage fell from 37 to 36 of 96.
The two losses at ten involved a dated Saturday plan and a question about where a speaker lives.
In both cases reducing the second batch penalty brought messages from another date ahead of an annotated turn.
At five, even a nearby reply can displace a more useful message from another session.

## Public probes

All [120 independent calls](../../results/passages/followup-probes.jsonl) preserved the previous first-page IDs and order.
They covered 62 of 92 answerable questions completely with a median estimated context of 182 tokens.
On resident q8 models with six embedding threads and three extra ranking workers, median search time was 23.0 ms and p95 was 31.6 ms.
All three costs exceed the [targets](../public-benchmarks/probes.md) of 106 tokens, 19.15 ms and 22.15 ms.
The timings are a single local run.

We separately [imported and embedded 419 turns individually](../runtime/turn-ingest.md) and compared both readers on the same indexed database.
Each message had its own episode, so only the smaller penalty could promote a turn.
Complete coverage stayed at 59 of 92 on the first page, rose from 61 to 63 at ten with no losses and stayed at 69 at twenty.
Neither replay measures generated answer accuracy or refusal quality.

## Reproduction

Run `node experiments/memory-bench/compare-wide-passages.mjs --followups` to verify the stored results offline.
For a paired run, use commit `1424094` and the [probe setup](../public-benchmarks/probes.md#reproduce) and a disposable loopback test database.
Set `previous` to a separate checkout of `e780792` with dependencies installed.
The ten-history replay uses exact vector search, checks the previous reader against the recorded labels and lengths, repeats each new first page with a cache, then compares the full citations across both readers.
The recorded run reused document vectors from the same q8 batches during fixture setup.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6 TBRAIN_RERANK_WORKERS=3
node "$bench/probe-bench.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" --wide > "$dir/followup-probes.jsonl"
node "$bench/named.mjs" "$dir/locomo10.json" --followups "$previous" > "$dir/followups.jsonl"
node "$bench/compare-wide-passages.mjs" --followups "$dir/followups.jsonl" "$dir/followup-probes.jsonl"
```
