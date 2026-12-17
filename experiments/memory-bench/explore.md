# Finding and checking several leads

A frontier agent can ask eight independent questions, inspect their short previews and choose which originals to verify.
In v0.131.0 this takes two MCP calls if it opens one hit per question.
The agent still decides what to read or search next.
Existing clients can keep using individual searches and reads.

## Measured on December 17, 2026

Each row compares serial calls with two exploration calls on the same code, alternating which went first.
Timings include request handling through the HTTP MCP handler, SQL and JSON encoding and decoding on one local connection.
The grant lookup is simulated for both arms.
The SQL count covers evidence retrieval only.
See the [recorded counts and response sizes](data/explore.jsonl).

| Workload | Groups of eight | Calls and SQL statements | Median ms | p95 ms | Faster groups |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ten public LoCoMo histories | 33 | 528 to 66 | 30.02 to 22.15 | 38.74 to 31.52 | 33 |
| Scoped queries on ten million synthetic passages | 12 | 192 to 24 | 27.95 to 18.13 | 63.83 to 24.34 | 11 |

All 1,434 ordered hits, page continuations and 360 original reads including context matched.
The harness checks preview text against the public fixture or the matching synthetic hit.
Discovery responses fell from 990,286 to 707,826 bytes on LoCoMo.
The smaller previews deliberately carry less metadata and may truncate text.
Including source reads, savings fell to 12.6% on LoCoMo and 6.0% at scale.
One synthetic group slowed down.
The p95 for twelve groups is the maximum.

The eightfold reduction applies to calls for independent leads.
It does not measure hosted latency, parallel clients, model tokens, answer accuracy or a competitive win.
A new call sees a new snapshot.
An older installation without the metadata projection may retry against the original records.

## Reproduction

Use an isolated loopback test cluster and the public inputs in [agent probes](probes.md).
Run the scale command on the existing synthetic fixture only.

```sh
node experiments/memory-bench/explore.mjs "$dir/locomo10.json" "$dir/probes.jsonl"
node experiments/memory-bench/explore.mjs --scale "$socket_dir" "$port"
```

Use the 120 recorded probes on history zero and the first sixteen questions on each other history.
At scale, look up the episode of each synthetic identifier before timing a scoped search for `project`.
This warms some data and excludes the cost of finding an episode.
Both arms request four message hits per question and open the first with one neighbor per side and a 2000-unit limit per passage.
Serial discovery uses compact results and the batch uses 128-unit previews.
Each group starts with a new application cache per arm.
