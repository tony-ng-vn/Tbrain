"""Count one copy of each MCP text result. Only aggregate sizes and IDs' hashes leave this filter."""
import json
import sys

import tiktoken

encoder = tiktoken.get_encoding("o200k_base")


def tokens(value):
    if value is None:
        return 0
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return len(encoder.encode_ordinary(text))


for line in sys.stdin:
    row = json.loads(line)
    for field in ("full", "compact", "read"):
        row[field] = tokens(row[field])
    print(json.dumps(row, separators=(",", ":")))
