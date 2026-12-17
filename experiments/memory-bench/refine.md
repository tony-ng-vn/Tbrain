# Skipping conversations after the first search

When the next question changes, a new search can spend most of its slots on conversations the agent already read.
In v0.135.0 the caller can skip those episodes before the 512-passage cutoff.
Ordinary pagination remains the right control when the query stays the same.
Only exclude conversations when a different passage from the same episode would be less useful than a new lead.

## Changing speaker

On December 17, 2026 we used all 470 [cleaned LongMemEval-S questions](episodes.md) without hints.
We took the first three results of the original ranking and then requested three user-only results, with or without the first three episode IDs excluded.
The single search uses the same total allowance.
A complete set contains every labeled session, even if none of the representative passages contains the answer.

| Search | Returned | Distinct within questions | Any | Complete |
| --- | ---: | ---: | ---: | ---: |
| Original six | 2,807 | 2,807 | 460 | 431 |
| Three plus three user-only | 2,806 | 1,684 | 457 | 402 |
| Same with exclusions | 2,768 | 2,768 | 457 | 424 |

Excluding seen results recovered ten development cases and twelve reserved cases without losing a complete set against the same two-step search.
A single six-result search still found seven more complete sets.
This trial checks the usefulness of a filter when the agent changes speaker.
It provides no reason to force that change on all queries.
We reopened 5,569 passages and checked their text and role, up to the 4,000 character read limit.

## Changing vocabulary

We took two original hits and then requested three more.
On 119 questions we used the [same extra words](hints.md) in the second search, with or without exclusions.
On all other questions both policies continued at offset two.
The original search supplies both the baseline and its two-hit prefix.
Only the prefix is used to choose exclusions.
The fixture was developed on these questions, so this is a paired replay, not a fresh agent evaluation.

| Search | Returned | Distinct within questions | Any | Complete |
| --- | ---: | ---: | ---: | ---: |
| Original five | 2,340 | 2,340 | 459 | 422 |
| Two plus three with alternatives when available | 2,346 | 2,146 | 465 | 417 |
| Same with exclusions | 2,346 | 2,346 | 466 | 444 |

Exclusions recovered 15 development and 12 reserved cases without losing a complete set against the same retry.
Compared with five original results the retry with exclusions gained 24 and lost two.
We reopened 5,154 passages and checked the same citation properties as above.
Using the extra words up front [previously scored 446](hints.md).
Choose this retry when the next words depend on what the agent saw.
The experiment measures neither answer quality nor the cost of generating new queries.
It leaves 18 complete sets to reach 462, and the external comparison still needs matched inputs.

## Scope and cost

One regression test puts 513 stronger matching passages in a single episode.
Excluding it reveals both other episodes, which filtering the returned hits cannot do.

On the [synthetic ten-million-passage fixture](episode-scope.md), each of 40 queries matched twelve unique identifiers across twelve episodes.
We requested the second six by offset or by excluding the first six episode IDs, alternating which ran first.
All 480 returned passages matched the expected page and reopened correctly.
The median and p95 rose from 4.49 and 5.07 ms by offset to 4.62 and 5.18 ms with exclusions.
These times cover the search on an open local PostgreSQL 17 connection after the initial lookup.
They exclude citation readback and transport.
Exclusions require sending more IDs and can change term rarity, so the filter is unsuitable as a general replacement for pagination.

## Reproduce

Use the [disposable setup and pinned data](README.md#how-to-run-it).
The scale reader requires a local socket and opens a read-only connection.

```sh
cd experiments/memory-bench
for arm in refine retry; do
  node episodes.mjs "$dir/s.json" "--$arm" > "$dir/$arm.jsonl"
  node compare-refine.mjs "$dir/$arm.jsonl" "--$arm"
done
node refine-scale.mjs "$socket" "$port"
```
