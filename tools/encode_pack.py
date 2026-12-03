"""Print a snippet pack as a single gzip+base64 line for the PRIVATE_SNIPPETS_B64 variable.

    python tools/encode_pack.py snippets/private/mower-g5.json

Base64 contains no quotes, backslashes, '#' or newlines, so variable editors (Railway etc.)
cannot mangle it the way they can mangle raw JSON.
"""
import base64
import gzip
import json
import sys

if len(sys.argv) != 2:
    sys.exit(__doc__)
with open(sys.argv[1], encoding='utf-8') as fh:
    compact = json.dumps(json.load(fh), separators=(',', ':'), ensure_ascii=False)
print(base64.b64encode(gzip.compress(compact.encode('utf-8'), mtime=0)).decode('ascii'))
