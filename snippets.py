"""Snippet packs: loading, validation and round building.

Packs are JSON files in ``snippets/`` (any ``*.json`` except ``specials.json``)::

    {"id": "classic", "name": "...", "description": "...",
     "snippets": [{"language": "c", "code": "...", "author": "optional credit"}]}

``specials.json`` holds the special round types (blind, bugfix, regex) that are
mixed into any pack when special rounds are enabled.

Packs in ``snippets/private/`` (git-ignored), in ``$PRIVATE_SNIPPETS_DIR`` and in
``$PRIVATE_SNIPPETS_B64`` (gzip+base64 of the pack, safest for Railway variables) or
``$PRIVATE_SNIPPETS_JSON`` (the pack JSON itself) are loaded too,
for company code that must never end up in a public repository.
"""
import base64
import gzip
import json
import logging
import os
import random

log = logging.getLogger(__name__)

SNIPPET_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'snippets')
SPECIALS_FILE = 'specials.json'
PRIVATE_DIR = os.path.join(SNIPPET_DIR, 'private')

ROUND_TITLES = {
    'normal': '',
    'blind': 'BLIND ROUND',
    'bugfix': 'BUG HUNT',
    'regex': 'REGEX HELL',
    'boss': 'FINAL ROUND',
}

ROUND_HINTS = {
    'blind': 'Memorize it! The code vanishes a few seconds after FIGHT.',
    'bugfix': 'One bug hides in this code. Type the FIXED version!',
    'regex': 'Every backslash counts. Good luck.',
    'boss': 'Winner takes (almost) everything.',
}


def clean_code(code):
    """Tabs to spaces, no trailing whitespace and no blank lines."""
    lines = [line.replace('\t', '    ').rstrip() for line in str(code).replace('\r\n', '\n').split('\n')]
    return '\n'.join(line for line in lines if line.strip())


def difficulty(code):
    """Longer code with more symbols is harder to type."""
    symbols = sum(1 for c in code if not c.isalnum() and not c.isspace())
    return len(code) + 0.5 * symbols


def _read_json(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)


def pack_dirs():
    dirs = [SNIPPET_DIR, PRIVATE_DIR]
    if os.getenv('PRIVATE_SNIPPETS_DIR'):
        dirs.append(os.getenv('PRIVATE_SNIPPETS_DIR'))
    return dirs


def load_packs(directories=None):
    packs = {}
    for directory in directories or pack_dirs():
        if os.path.isdir(directory):
            packs.update(_load_pack_dir(directory))
    if directories is None:
        for var in ('PRIVATE_SNIPPETS_B64', 'PRIVATE_SNIPPETS_JSON'):
            raw = os.getenv(var, '').strip()
            if not raw:
                continue
            try:
                for pack in _packs_from_env(var, raw):
                    packs[pack['id']] = pack
                    log.info('Loaded snippet pack "%s" (%d snippets) from %s',
                             pack['name'], len(pack['snippets']), var)
            except (ValueError, KeyError, TypeError, OSError) as exc:
                log.warning('Could not read %s (%d chars): %s', var, len(raw), exc)
    return packs


def _packs_from_env(var, raw):
    if var == 'PRIVATE_SNIPPETS_B64':
        blob = base64.b64decode(''.join(raw.split()))
        if blob[:2] == b'\x1f\x8b':
            blob = gzip.decompress(blob)
        raw = blob.decode('utf-8')
    # strict=False accepts real newlines inside strings, which some variable editors produce from \n.
    data = json.loads(raw, strict=False)
    for item in data if isinstance(data, list) else [data]:
        pack = _parse_pack(item, 'private')
        if pack:
            yield pack


def _load_pack_dir(directory):
    packs = {}
    for filename in sorted(os.listdir(directory)):
        if not filename.endswith('.json') or filename == SPECIALS_FILE:
            continue
        try:
            pack = _parse_pack(_read_json(os.path.join(directory, filename)), filename[:-5])
            if pack:
                packs[pack['id']] = pack
        except (OSError, ValueError, KeyError, TypeError) as exc:
            log.warning('Skipping snippet pack %s: %s', filename, exc)
    return packs


def _parse_pack(data, default_id):
    snippets = [
        {'language': str(s.get('language', 'code')).lower(), 'code': clean_code(s['code']),
         'author': str(s.get('author', ''))}
        for s in data.get('snippets', []) if s.get('code')
    ]
    if not snippets:
        return None
    pack_id = str(data.get('id') or default_id)
    return {'id': pack_id, 'name': data.get('name', pack_id), 'description': data.get('description', ''),
            'snippets': snippets}


def bugfix_is_valid(entry):
    """Buggy and fixed code must line up line-by-line (same lengths) so the
    buggy version can be used as ghost text while the fixed one is scored."""
    code, answer = entry.get('code', ''), entry.get('answer', '')
    a, b = code.split('\n'), answer.split('\n')
    return bool(code) and code != answer and len(a) == len(b) and all(len(x) == len(y) for x, y in zip(a, b))


def load_specials(directory=SNIPPET_DIR):
    specials = {'blind': [], 'bugfix': [], 'regex': []}
    path = os.path.join(directory, SPECIALS_FILE)
    if not os.path.exists(path):
        return specials
    try:
        data = _read_json(path)
    except (OSError, ValueError) as exc:
        log.warning('Could not read %s: %s', path, exc)
        return specials
    for kind in specials:
        for entry in data.get(kind, []):
            if not entry.get('code'):
                continue
            item = {
                'language': str(entry.get('language', 'code')).lower(),
                'code': clean_code(entry['code']),
                'hint': entry.get('hint', ''),
            }
            if kind == 'bugfix':
                item['answer'] = clean_code(entry.get('answer', ''))
                if not bugfix_is_valid(item):
                    log.warning('Skipping invalid bugfix snippet: %r', item['code'][:40])
                    continue
            specials[kind].append(item)
    return specials


def special_positions(total_rounds):
    """Round numbers (1-based) that become special rounds."""
    if total_rounds < 5:
        return {}
    positions = {max(2, round(total_rounds * 0.3)): 'blind', round(total_rounds * 0.6): 'bugfix'}
    if total_rounds >= 6:
        positions[total_rounds - 1] = 'regex'
    return positions


def build_rounds(pack, total_rounds, specials=None, use_specials=False, rng=random):
    """Pick one snippet per round with difficulty increasing round by round."""
    ordered = sorted(pack['snippets'], key=lambda s: difficulty(s['code']))
    n = len(ordered)
    rounds = []
    for i in range(total_rounds):
        lo = i * n // total_rounds
        hi = max(lo + 1, (i + 1) * n // total_rounds)
        bucket = ordered[lo:hi] if lo < n else ordered[-1:]
        snippet = rng.choice(bucket)
        rounds.append({'type': 'normal', 'language': snippet['language'], 'code': snippet['code'],
                       'answer': snippet['code'], 'hint': '', 'author': snippet.get('author', '')})
    rounds[-1]['type'] = 'boss'

    if use_specials and specials:
        for no, kind in special_positions(total_rounds).items():
            if 1 <= no < total_rounds and specials.get(kind):
                entry = rng.choice(specials[kind])
                rounds[no - 1] = {'type': kind, 'language': entry['language'], 'code': entry['code'],
                                  'answer': entry.get('answer', entry['code']), 'hint': entry.get('hint', ''),
                                  'author': ''}

    for no, rnd in enumerate(rounds, start=1):
        rnd['no'] = no
        rnd['title'] = ROUND_TITLES[rnd['type']]
        base_hint = ROUND_HINTS.get(rnd['type'], '')
        rnd['hint'] = ' '.join(h for h in (base_hint, rnd['hint']) if h)
    return rounds
