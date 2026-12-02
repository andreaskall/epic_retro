"""Scoring: round points = R (round value) x A (accuracy) x P (placement) x T (time) x S (streak).

* R grows exponentially per round and the final round counts double, so the
  final alone is worth about twice all earlier rounds combined.
* A = (accuracy/100)^4, and 0 below 50 % accuracy.
* P = 0.7^(rank-1) with a floor of 0.1, rank decided by net WPM (WPM x A).
* T drains linearly from 100 % to 50 % over the round's time limit.
* S rewards consecutive round wins (winner only).
"""
import math
import unicodedata

ACC_MIN = 50.0
ACC_EXPONENT = 4
RANK_DECAY = 0.7
RANK_FLOOR = 0.1
TIME_FLOOR = 0.5
FINAL_ROUND_MULT = 2
WAGER_MIN_ACCURACY = 90.0
WAGER_OPTIONS = (0, 25, 50, 100)


def normalize(text):
    """Indentation, trailing whitespace and blank lines never matter."""
    text = unicodedata.normalize('NFC', text or '')
    text = text.replace('\r\n', '\n').replace('\r', '\n').replace('\t', '    ')
    return '\n'.join(line.strip() for line in text.split('\n') if line.strip())


def levenshtein(a, b):
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        cur = [i]
        for j, cb in enumerate(b, start=1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def accuracy(expected, typed):
    """Edit-distance similarity in percent (0-100)."""
    exp, act = normalize(expected), normalize(typed)
    if not exp:
        return 100.0
    if not act:
        return 0.0
    if exp == act:
        return 100.0
    # Anything beyond twice the expected length is garbage anyway; capping keeps the O(n*m) edit distance cheap.
    act = act[:2 * len(exp) + 20]
    similarity = max(0.0, 1.0 - levenshtein(exp, act) / max(len(exp), len(act)))
    result = round(similarity * 100.0, 2)
    if len(act) < len(exp) * 0.2:
        result = min(result, 20.0)
    return result


def progress(expected, typed):
    exp_len = len(normalize(expected))
    return 0.0 if exp_len == 0 else min(1.0, len(normalize(typed)) / exp_len)


def wpm(typed, seconds):
    """Words per minute for what was actually typed (5 chars = 1 word)."""
    if seconds <= 0:
        return 0.0
    return round(len(normalize(typed)) / 5 / (seconds / 60), 1)


def round_value(round_no, base=100, growth=2.0, final=False):
    return int(round(base * growth ** (round_no - 1) * (FINAL_ROUND_MULT if final else 1)))


def accuracy_mult(acc):
    return 0.0 if acc < ACC_MIN else (acc / 100.0) ** ACC_EXPONENT


def rank_mult(rank):
    if not rank:
        return 0.0
    return max(RANK_FLOOR, RANK_DECAY ** (rank - 1))


def time_mult(elapsed, limit):
    if not limit:
        return 1.0
    return max(TIME_FLOOR, 1.0 - (1.0 - TIME_FLOOR) * min(1.0, max(0.0, elapsed) / limit))


def streak_mult(streak):
    if streak <= 1:
        return 1.0
    return {2: 1.25, 3: 1.5}.get(streak, 2.0)


def auto_time_limit(answer):
    """Seconds allowed for a snippet when the master picks 'auto'."""
    return int(min(240, max(30, math.ceil(len(normalize(answer)) * 0.45) + 10)))


def round_score(value, acc, rank, elapsed, limit, streak):
    mults = {
        'R': value,
        'A': round(accuracy_mult(acc), 4),
        'P': round(rank_mult(rank), 4),
        'T': round(time_mult(elapsed, limit), 4),
        'S': streak_mult(streak) if rank == 1 else 1.0,
    }
    score = int(round(value * mults['A'] * mults['P'] * mults['T'] * mults['S']))
    return score, mults


def wager_succeeds(acc, rank, field_size):
    """Double or nothing: >= 90 % accuracy and a top-half finish."""
    return bool(rank) and acc >= WAGER_MIN_ACCURACY and rank <= math.ceil(field_size / 2)


def wager_stake(score, pct):
    return int(score * pct / 100)
