# Checking search indexing

A committed receipt proves that Tbrain saved a source.
Committed content is available to text search immediately.

Both memory connections offer `index_status`.
Call it with `receipt_id` to inspect one saved archive, or `source_id` to inspect all retained evidence for one source.
Use one filter at a time.
Without a filter, the check includes all stored evidence and approved nodes.
It returns counts, not memory text.

`evidence.total` counts stored passages.
`nodes.total` counts approved nodes and `nodes` is null for a scoped request.
`text_search_available` means the selected scope contains rows.
Visibility, attribution, permissions and query filters still govern individual results.
Counts cannot establish that any particular passage will match.

```sh
node scripts/tbrain.mjs index-status --receipt-id RECEIPT_UUID
node scripts/tbrain.mjs index-status --source-id SOURCE_UUID
```

Verify the receipt and inspect the original source when needed.
Try an exact identifier or a shorter literal query, then search within a returned episode and read the cited messages.
A missing match alone cannot establish absence.
