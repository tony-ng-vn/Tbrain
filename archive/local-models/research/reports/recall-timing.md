# Historical operation timings

## Local timing

Set `TBRAIN_TIMING=1` on the local server for numeric stage measurements.
MCP tool responses include `_meta["tbrain/timing_ms"]` with traceStart, handler and traceFinish.
Inside the recall handler, checkout measures pool acquisition and parallel measures the union of vocabulary lookup and embedding.
The vocabulary and embedding spans overlap.
Use parallel once when accounting for those two spans.
Candidates covers retrieval through ranking and provenance.
The browser save endpoint sends validate and save durations in Server-Timing.
Measure the client separately to include transport and rendering.
These timing fields omit request text and identifiers and do not add events to the durable journal.

### Synthetic replay on 2026-12-16

The following measurements used disposable PostgreSQL, a cached local model and a production browser build on one Mac.
Each column shows p95 in milliseconds.
Cold recall used 20 fresh stdio processes.
Cold saves used the first save after each of 20 page loads on a running server.
Warm measurements used 100 calls after the first in one process or page.
The recall client repeated the same synthetic question to exercise the warm embedding cache.
Save timing ends at the first animation frame after the editor closes.
A frame callback does not measure physical display latency.

| Stage | First call | Warm |
| --- | ---: | ---: |
| MCP initialization | 297.267 | n/a |
| checkout | 12.972 | 0.045 |
| embedding | 431.895 | 0.048 |
| vocabulary | 14.826 | 0.034 |
| parallel | 431.907 | 0.053 |
| candidates | 7.036 | 2.738 |
| handler | 448.457 | 3.380 |
| traceStart | 5.767 | 4.892 |
| traceFinish | 8.268 | 6.380 |
| Recall round trip | 464.932 | 14.961 |
| Initialization plus recall | 847.380 | n/a |
| validate | 0.224 | 0.164 |
| save | 1.559 | 1.107 |
| Click to headers | 36.000 | 3.600 |
| Click to editor close frame | 47.900 | 24.300 |
| Headers to frame | 19.300 | 21.600 |

The handler includes checkout, parallel preparation, candidate selection and response work.
Save SQL and validation are part of the HTTP measurement.
Individual percentiles cannot be summed.
Warm recall p95 was 3.20 ms with recording disabled, 32.04 ms with durable JSON and 14.96 ms with the full-sync SQLite journal.
Two additional runs with stage timing disabled measured 17.40 and 20.66 ms on SQLite, versus 32.50 and 33.04 ms on JSON.
Keep durability enabled for normal use.
