"""Game engine: all game state and rules. ``server.py`` only wires sockets to it.

Every public method takes the engine lock. Time comes from an injectable clock and
all network traffic goes through the injected ``emit(event, data, to=None)``
(``to=None`` broadcasts to everyone; otherwise a socket id or a room name).
Methods that can fail return an error message string, otherwise ``None``.
"""
import json
import logging
import math
import os
import random
import re
import secrets
import threading
import time
import uuid

import scoring
import snippets as snippet_lib

log = logging.getLogger(__name__)

AVATARS = ['🥷', '🤖', '👹', '🐉', '🦊', '🐼', '🦁', '🐯', '🦅', '🦈', '👽', '🧙',
           '🧛', '🧟', '🤠', '🦸', '🦹', '💀', '🐙', '🦖', '🐺', '🦍', '🥋', '👑']

TEAMS = [
    {'id': 0, 'name': 'RED DRAGONS', 'emoji': '🔴', 'color': '#ff3b3b'},
    {'id': 1, 'name': 'BLUE TIGERS', 'emoji': '🔵', 'color': '#3b9dff'},
    {'id': 2, 'name': 'GREEN VIPERS', 'emoji': '🟢', 'color': '#3bff7a'},
    {'id': 3, 'name': 'GOLD PHOENIX', 'emoji': '🟡', 'color': '#ffc83b'},
]

POWERUPS = {
    'smoke': {'name': 'SMOKE BOMB', 'icon': '💨', 'duration': 3.5, 'desc': 'Blurs the race leader\'s screen'},
    'mirror': {'name': 'MIRROR STANCE', 'icon': '🪞', 'duration': 4.0, 'desc': 'Mirrors the race leader\'s code'},
    'freeze': {'name': 'ICE BLAST', 'icon': '🧊', 'duration': 2.5, 'desc': 'Freezes the race leader\'s keyboard'},
    'guard': {'name': 'GUARD', 'icon': '🛡️', 'duration': 0, 'desc': 'Passive: blocks the next attack on you'},
}
ATTACKS = ('smoke', 'mirror', 'freeze')
GHOST_ATTACK = {'name': 'HAUNT', 'icon': '👻', 'duration': 3.0}
MAX_POWERUPS = 3

COUNTDOWN = 4.5        # "ROUND N" + 3-2-1 before FIGHT
BOSS_INTRO = 4.0       # extra time for the final-round intro
WAGER_SECONDS = 15
CLOSE_DELAY = 1.5      # let the last K.O. animation play before results
GRACE = 1.2            # accept in-flight auto-submits after the deadline
BLIND_VISIBLE = 6.0    # seconds the code stays visible after FIGHT in blind rounds
RACE_INTERVAL = 0.3
LOBBY_DROP_AFTER = 120  # seconds before an offline player is dropped from the lobby
PANIC_WINDOW = 2.0
NAME_MAX = 20
TYPED_MAX = 6000

DEFAULT_SETTINGS = {
    'rounds': 10,
    'growth': 2.0,
    'base': 100,
    'time_limit': 'auto',
    'sudden_death': 15,
    'powerups': True,
    'elimination': False,
    'teams': 0,
    'specials': True,
    'double_or_nothing': True,
    'pack': 'classic',
}
SETTING_CHOICES = {
    'rounds': [3, 5, 7, 10, 12, 15],
    'growth': [1.5, 2.0, 3.0],
    'time_limit': ['auto', 0, 60, 90, 120, 180, 300],
    'sudden_death': [0, 10, 15, 20, 30],
    'teams': [0, 2, 3, 4],
}
BOOL_SETTINGS = ('powerups', 'elimination', 'specials', 'double_or_nothing')

_INVISIBLE = re.compile('[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]')
_PID = re.compile(r'^[A-Za-z0-9_-]{8,64}$')


def clean_name(name):
    name = _INVISIBLE.sub('', ' '.join(str(name or '').split()))
    return ' '.join(name.split())[:NAME_MAX]


def _same_choice(choice, value):
    try:
        return float(choice) == float(value)
    except (TypeError, ValueError):
        return str(choice) == str(value)


def _new_stats():
    return {'wpms': [], 'accs': [], 'peak_wpm': 0.0, 'backspaces': 0, 'panic': 0, 'hits': 0,
            'perfects': 0, 'best_streak': 0, 'wins': 0, 'ranks': []}


def _new_round_state(in_round=False):
    return {'in_round': in_round, 'typed': '', 'progress': 0.0, 'pos': 0, 'wpm': 0.0,
            'submitted': False, 'submit_at': None, 'elapsed': None, 'accuracy': None,
            'wpm_final': None, 'last_t': None, 'last_len': 0, 'backspaces': 0, 'order': None,
            'rank': None}


class Game:
    def __init__(self, emit, clock=time.time, rng=None, packs=None, specials=None, data_dir=None):
        self.emit = emit
        self.clock = clock
        self.rng = rng or random.Random()
        self.packs = packs if packs is not None else snippet_lib.load_packs()
        self.specials = specials if specials is not None else snippet_lib.load_specials()
        self.data_dir = data_dir
        self.lock = threading.RLock()
        self.join_url = ''
        self.settings = dict(DEFAULT_SETTINGS)
        if self.settings['pack'] not in self.packs and self.packs:
            self.settings['pack'] = next(iter(self.packs))
        self.players = {}
        self.sids = {}
        self.alerts = []
        self.hall = self._load('hall_of_fame.json', [])
        self._race_dirty = False
        self._last_race = 0.0
        self._reset_game_state()
        self._restore()

    # ------------------------------------------------------------------ helpers
    def _reset_game_state(self):
        self.phase = 'lobby'
        self.rounds = []
        self.round_no = 0
        self.round = None
        self.wager_ends_at = None
        self.last_results = None
        self.final = None
        self.game_id = None

    def _reset_player(self, p):
        p.update(score=0, rank=None, prev_rank=None, eliminated=False, streak=0, powerups=[],
                 wager=None, ghost_used=None, team=None, stats=_new_stats(), flags=[],
                 r=_new_round_state())

    def _new_player(self, pid, name, avatar):
        # pid is public (broadcast to everyone); token is the private secret used to reconnect.
        p = {'pid': pid, 'token': uuid.uuid4().hex, 'sid': None, 'name': name, 'avatar': avatar, 'connected': True,
             'joined_at': self.clock(), 'disconnected_at': None}
        self._reset_player(p)
        return p

    def _by_sid(self, sid):
        return self.players.get(self.sids.get(sid))

    def _to(self, to, event, data):
        if to:
            self.emit(event, data, to)

    def _broadcast(self, event, data):
        self.emit(event, data, None)

    def _flag(self, p, kind, detail):
        if kind not in p['flags']:
            p['flags'].append(kind)
        alert = {'t': self.clock(), 'name': p['name'], 'kind': kind, 'detail': detail, 'round': self.round_no}
        self.alerts = (self.alerts + [alert])[-50:]
        log.info('Cheat flag %s for %s: %s', kind, p['name'], detail)
        self._to('masters', 'cheat_alert', alert)

    def _deadline(self):
        if not self.round:
            return None
        times = [t for t in (self.round['ends_at'], self.round['sd_ends_at']) if t]
        return min(times) if times else None

    def _in_round(self):
        return [p for p in self.players.values() if p['r']['in_round']]

    def _value(self, no):
        total = len(self.rounds) or self.settings['rounds']
        return scoring.round_value(no, self.settings['base'], self.settings['growth'], final=no == total)

    def _round_limit(self, answer):
        limit = self.settings['time_limit']
        if limit == 'auto':
            return scoring.auto_time_limit(answer)
        return int(limit) or None

    # ------------------------------------------------------------------ views
    def _public_player(self, p):
        return {'pid': p['pid'], 'name': p['name'], 'avatar': p['avatar'], 'team': p['team'],
                'score': p['score'], 'connected': p['connected'], 'eliminated': p['eliminated']}

    def _lobby(self):
        players = sorted(self.players.values(), key=lambda p: p['joined_at'])
        return [self._public_player(p) for p in players]

    def leaderboard(self):
        players = sorted(self.players.values(), key=lambda p: (-p['score'], p['name'].casefold()))
        board = []
        for p in players:
            entry = self._public_player(p)
            entry.update(rank=p['rank'], prev_rank=p['prev_rank'], streak=p['streak'],
                         powerups=list(p['powerups']))
            board.append(entry)
        return board

    def team_board(self):
        if not self.settings['teams']:
            return []
        board = []
        for team in TEAMS[:self.settings['teams']]:
            members = [p for p in self.players.values() if p['team'] == team['id']]
            board.append(dict(team, score=sum(p['score'] for p in members),
                              members=[{'name': p['name'], 'avatar': p['avatar']} for p in members]))
        return sorted(board, key=lambda t: -t['score'])

    def _race(self):
        players = sorted(self._in_round(), key=lambda p: p['joined_at'])
        return [{'pid': p['pid'], 'name': p['name'], 'avatar': p['avatar'], 'team': p['team'],
                 'progress': round(p['r']['progress'], 4), 'pos': p['r']['pos'], 'wpm': p['r']['wpm'],
                 'done': p['r']['submitted'], 'order': p['r']['order'], 'connected': p['connected']}
                for p in players]

    def _ghosts(self):
        return [{'pid': p['pid'], 'name': p['name'], 'avatar': p['avatar']}
                for p in self.players.values() if p['eliminated']]

    def _public_round(self):
        if not self.round:
            return None
        rnd, d = self.round, self.round['def']
        return {'no': d['no'], 'type': d['type'], 'title': d['title'], 'language': d['language'],
                'code': d['code'], 'answer': d['answer'], 'hint': d['hint'], 'author': d.get('author', ''),
                'value': rnd['value'],
                'limit': rnd['limit'], 'starts_at': rnd['starts_at'], 'ends_at': rnd['ends_at'],
                'sd_ends_at': rnd['sd_ends_at'], 'blind_hide_at': rnd['blind_hide_at'],
                'is_final': rnd['is_final'], 'total_rounds': len(self.rounds),
                'boss_intro': rnd.get('boss_intro', False)}

    def _public_settings(self):
        pack = self.packs.get(self.settings['pack'], {})
        return dict(self.settings, pack_name=pack.get('name', ''))

    def _me(self, p):
        r = p['r']
        return {'pid': p['pid'], 'token': p['token'], 'name': p['name'], 'avatar': p['avatar'], 'team': p['team'],
                'score': p['score'], 'rank': p['rank'], 'eliminated': p['eliminated'],
                'powerups': list(p['powerups']), 'wager': p['wager'], 'streak': p['streak'],
                'ghost_ready': p['eliminated'] and p['ghost_used'] != self.round_no,
                'in_round': r['in_round'], 'submitted': r['submitted'], 'typed': r['typed']}

    def hall_summary(self):
        records = sorted((h['peak'] for h in self.hall if h.get('peak')), key=lambda x: -x['wpm'])[:5]
        return {'champions': list(reversed(self.hall[-8:])), 'records': records}

    def snapshot(self, pid=None):
        snap = {
            'server_now': self.clock(), 'phase': self.phase, 'settings': self._public_settings(),
            'round_no': self.round_no, 'total_rounds': len(self.rounds) or self.settings['rounds'],
            'round': self._public_round(), 'wager_ends_at': self.wager_ends_at,
            'wager_options': list(scoring.WAGER_OPTIONS), 'leaderboard': self.leaderboard(),
            'teams': self.team_board(), 'team_defs': TEAMS, 'lobby': self._lobby(), 'race': self._race(),
            'ghosts': self._ghosts(), 'last_results': self.last_results, 'final': self.final,
            'hall': self.hall_summary(), 'join_url': self.join_url, 'avatars': AVATARS,
            'powerup_defs': POWERUPS,
        }
        if pid and pid in self.players:
            snap['me'] = self._me(self.players[pid])
        return snap

    def _master_players(self):
        out = []
        for p in sorted(self.players.values(), key=lambda p: (-p['score'], p['joined_at'])):
            entry = self._public_player(p)
            r = p['r']
            entry.update(progress=round(r['progress'], 3), wpm=r['wpm'], in_round=r['in_round'],
                         submitted=r['submitted'], accuracy=r['accuracy'], flags=list(p['flags']),
                         powerups=list(p['powerups']), streak=p['streak'], rank=p['rank'],
                         wager=p['wager'])
            out.append(entry)
        return out

    def master_snapshot(self):
        snap = self.snapshot()
        snap.update(
            players_detail=self._master_players(), alerts=self.alerts[-30:], choices=SETTING_CHOICES,
            packs=[{'id': k, 'name': v['name'], 'description': v['description'], 'count': len(v['snippets'])}
                   for k, v in self.packs.items()],
            rounds_preview=[{'no': r['no'], 'type': r['type'], 'title': r['title'], 'language': r['language'],
                             'value': self._value(r['no'])}
                            for r in self.rounds],
        )
        return snap

    def _send_me(self, p):
        self._to(p['sid'], 'me', self._me(p))

    def _send_master_players(self):
        self._to('masters', 'master_players', {'players': self._master_players(), 'phase': self.phase,
                                               'round_no': self.round_no, 'alerts': self.alerts[-30:]})

    def _broadcast_lobby(self):
        self._broadcast('lobby', {'players': self._lobby(), 'teams': self.team_board()})
        self._send_master_players()

    def _refresh_everyone(self):
        for p in self.players.values():
            self._to(p['sid'], 'welcome', self.snapshot(p['pid']))
        self._to('arena', 'arena_state', self.snapshot())
        self._to('masters', 'master_state', self.master_snapshot())

    # ------------------------------------------------------------------ connections
    def hello(self, sid, pid, token=None):
        with self.lock:
            p = self.players.get(pid) if pid else None
            if p and not (token and secrets.compare_digest(str(token), p['token'])):
                p = None
            if not p:
                self._to(sid, 'need_join', self.snapshot())
                return
            self._bind(p, sid)
            self._to(sid, 'welcome', self.snapshot(p['pid']))
            self._broadcast_lobby()
            self._race_dirty = True

    def _bind(self, p, sid):
        if p['sid'] and p['sid'] != sid:
            self.sids.pop(p['sid'], None)
        p['sid'] = sid
        p['connected'] = True
        p['disconnected_at'] = None
        self.sids[sid] = p['pid']

    def join(self, sid, name, avatar, pid=None):
        with self.lock:
            name = clean_name(name)
            if not name:
                return 'Enter a fighter name'
            existing = next((o for o in self.players.values() if o['name'].casefold() == name.casefold()), None)
            if existing and existing['connected']:
                return f'The name "{name}" is already taken'
            if existing:
                # Same fighter on a new device or browser: take over the offline slot and keep the score.
                self._bind(existing, sid)
                self._to(sid, 'welcome', self.snapshot(existing['pid']))
                self._broadcast_lobby()
                self._race_dirty = True
                return None
            if avatar not in AVATARS:
                avatar = self.rng.choice(AVATARS)
            if not (pid and _PID.match(str(pid)) and pid not in self.players):
                pid = uuid.uuid4().hex
            p = self._new_player(pid, name, avatar)
            self._bind(p, sid)
            self.players[pid] = p
            if self.phase not in ('lobby', 'gameover'):
                if self.settings['teams']:
                    p['team'] = self._smallest_team()
                if self.phase in ('countdown', 'playing', 'wager'):
                    p['r']['in_round'] = True
            self._to(sid, 'welcome', self.snapshot(pid))
            self._broadcast('challenger', {'name': name, 'avatar': avatar})
            self._broadcast_lobby()
            self._race_dirty = True
            self._save()

    def disconnect(self, sid):
        with self.lock:
            pid = self.sids.pop(sid, None)
            p = self.players.get(pid)
            if not p or p['sid'] != sid:
                return
            p.update(sid=None, connected=False, disconnected_at=self.clock())
            self._broadcast_lobby()
            self._race_dirty = True
            self._check_all_done()

    def master_join(self, sid):
        with self.lock:
            self._to(sid, 'master_state', self.master_snapshot())

    def arena_join(self, sid):
        with self.lock:
            self._to(sid, 'arena_state', self.snapshot())

    def kick(self, pid):
        with self.lock:
            p = self.players.pop(pid, None)
            if not p:
                return 'Player not found'
            if p['sid']:
                self.sids.pop(p['sid'], None)
                self._to(p['sid'], 'kicked', {})
            self._broadcast_lobby()
            self._race_dirty = True
            self._check_all_done()
            self._save()

    # ------------------------------------------------------------------ settings & flow
    def update_settings(self, changes):
        with self.lock:
            if self.phase not in ('lobby', 'gameover'):
                return 'Settings are locked while a game is running'
            for key, value in (changes or {}).items():
                if key in SETTING_CHOICES:
                    choices = SETTING_CHOICES[key]
                    match = next((c for c in choices if _same_choice(c, value)), None)
                    if match is None:
                        return f'Invalid value for {key}'
                    self.settings[key] = match
                elif key in BOOL_SETTINGS:
                    self.settings[key] = bool(value)
                elif key == 'pack':
                    if value not in self.packs:
                        return 'Unknown snippet pack'
                    self.settings['pack'] = value
            self._broadcast('settings', {'settings': self._public_settings()})
            self._to('masters', 'master_state', self.master_snapshot())
            self._save()

    def _smallest_team(self):
        counts = {t['id']: 0 for t in TEAMS[:self.settings['teams']]}
        for p in self.players.values():
            if p['team'] in counts:
                counts[p['team']] += 1
        return min(counts, key=lambda k: (counts[k], k))

    def start_game(self):
        with self.lock:
            if self.phase not in ('lobby', 'gameover'):
                return 'The game is already running'
            for pid in [pid for pid, p in self.players.items() if not p['connected']]:
                del self.players[pid]
            if not self.players:
                return 'No fighters connected yet'
            pack = self.packs.get(self.settings['pack']) or next(iter(self.packs.values()))
            self.rounds = snippet_lib.build_rounds(pack, self.settings['rounds'], self.specials,
                                                   self.settings['specials'], self.rng)
            self.game_id = uuid.uuid4().hex[:8]
            self.alerts = []
            self.last_results = None
            self.final = None
            players = list(self.players.values())
            for p in players:
                self._reset_player(p)
            if self.settings['teams']:
                self.rng.shuffle(players)
                for i, p in enumerate(players):
                    p['team'] = TEAMS[i % self.settings['teams']]['id']
            self._broadcast('game_started', {'settings': self._public_settings(), 'teams': self.team_board(),
                                             'total_rounds': len(self.rounds)})
            self._begin_round(1)

    def _begin_round(self, no):
        self.round_no = no
        rdef = self.rounds[no - 1]
        is_final = no == len(self.rounds)
        for p in self.players.values():
            p['r'] = _new_round_state(in_round=not p['eliminated'])
            p['wager'] = None
        self.round = {
            'def': rdef, 'value': self._value(no),
            'limit': self._round_limit(rdef['answer']), 'starts_at': None, 'ends_at': None,
            'sd_ends_at': None, 'close_at': None, 'blind_hide_at': None, 'finished': 0,
            'is_final': is_final, 'answer_norm': scoring.normalize(rdef['answer']), 'boss_intro': False,
        }
        bettors = [p for p in self._in_round() if p['score'] > 0]
        if is_final and self.settings['double_or_nothing'] and bettors:
            self.phase = 'wager'
            self.wager_ends_at = self.clock() + WAGER_SECONDS
            self._broadcast('wager_open', {'round': self._public_round(), 'ends_at': self.wager_ends_at,
                                           'server_now': self.clock(), 'options': list(scoring.WAGER_OPTIONS),
                                           'min_accuracy': scoring.WAGER_MIN_ACCURACY})
            for p in self.players.values():
                self._send_me(p)
            self._send_master_players()
        else:
            self.round['boss_intro'] = is_final
            self._prepare(COUNTDOWN + (BOSS_INTRO if is_final else 0))

    def _prepare(self, countdown):
        now = self.clock()
        rnd = self.round
        self.wager_ends_at = None
        rnd['starts_at'] = now + countdown
        rnd['ends_at'] = rnd['starts_at'] + rnd['limit'] if rnd['limit'] else None
        if rnd['def']['type'] == 'blind':
            rnd['blind_hide_at'] = rnd['starts_at'] + BLIND_VISIBLE
        self.phase = 'countdown'
        self._broadcast('round_prepare', {'round': self._public_round(), 'server_now': now,
                                          'race': self._race(), 'leaderboard': self.leaderboard()})
        for p in self.players.values():
            self._send_me(p)
        self._race_dirty = True
        self._send_master_players()

    def place_wager(self, sid, pct):
        with self.lock:
            p = self._by_sid(sid)
            if not p or self.phase != 'wager' or not p['r']['in_round']:
                return 'Betting is closed'
            try:
                pct = int(pct)
            except (TypeError, ValueError):
                return 'Invalid bet'
            if pct not in scoring.WAGER_OPTIONS:
                return 'Invalid bet'
            p['wager'] = {'pct': pct, 'stake': scoring.wager_stake(p['score'], pct)}
            self._broadcast('wager_placed', {'name': p['name'], 'avatar': p['avatar'], 'pct': pct})
            self._send_me(p)
            self._send_master_players()
            waiting = [o for o in self._in_round() if o['connected'] and o['wager'] is None]
            if not waiting:
                self.wager_ends_at = min(self.wager_ends_at, self.clock() + 1.0)

    def next_round(self):
        with self.lock:
            if self.phase != 'results':
                return 'Finish the current round first'
            if self.round_no >= len(self.rounds):
                self._game_over()
            else:
                self._begin_round(self.round_no + 1)

    def end_round(self):
        with self.lock:
            if self.phase == 'wager':
                self._prepare(COUNTDOWN)
                return None
            if self.phase not in ('countdown', 'playing'):
                return 'No round in progress'
            self._close_round()

    def reset(self):
        with self.lock:
            for pid in [pid for pid, p in self.players.items() if not p['connected']]:
                del self.players[pid]
            for p in self.players.values():
                self._reset_player(p)
            self._reset_game_state()
            self.alerts = []
            self._refresh_everyone()
            self._save()

    # ------------------------------------------------------------------ playing
    def tick(self, now=None):
        with self.lock:
            now = self.clock() if now is None else now
            if self.phase == 'wager' and self.wager_ends_at and now >= self.wager_ends_at:
                self._prepare(COUNTDOWN)
            self._start_if_due(now)
            if self.phase == 'playing':
                deadline = self._deadline()
                if (self.round['close_at'] and now >= self.round['close_at']) or (deadline and now >= deadline + GRACE):
                    self._close_round()
            if self.phase in ('countdown', 'playing') and self._race_dirty and now - self._last_race >= RACE_INTERVAL:
                self._race_dirty = False
                self._last_race = now
                self._broadcast('race', {'race': self._race(), 'server_now': now})
                self._send_master_players()
            if self.phase == 'lobby':
                stale = [pid for pid, p in self.players.items()
                         if not p['connected'] and p['disconnected_at'] and now - p['disconnected_at'] > LOBBY_DROP_AFTER]
                for pid in stale:
                    del self.players[pid]
                if stale:
                    self._broadcast_lobby()

    def _start_if_due(self, now=None):
        """The round clock starts at FIGHT (starts_at), not at the next tick."""
        now = self.clock() if now is None else now
        if self.phase == 'countdown' and now >= self.round['starts_at']:
            self.phase = 'playing'
            self._send_master_players()

    def progress(self, sid, typed, backspaces=0):
        with self.lock:
            self._start_if_due()
            p = self._by_sid(sid)
            if not p or self.phase != 'playing' or not p['r']['in_round'] or p['r']['submitted']:
                return
            r, now = p['r'], self.clock()
            typed = str(typed or '')[:TYPED_MAX]
            norm_len = len(scoring.normalize(typed))
            if r['last_t'] is not None and norm_len - r['last_len'] >= 40 and now - r['last_t'] < 0.5:
                self._flag(p, 'burst', f'+{norm_len - r["last_len"]} chars in {now - r["last_t"]:.2f}s')
            elapsed = now - self.round['starts_at']
            answer_len = len(self.round['answer_norm']) or 1
            r.update(typed=typed, last_t=now, last_len=norm_len, pos=norm_len,
                     progress=min(1.0, norm_len / answer_len),
                     wpm=round(norm_len / 5 / (elapsed / 60), 1) if elapsed > 1 else 0.0)
            try:
                r['backspaces'] = max(0, min(100000, int(backspaces)))
            except (TypeError, ValueError):
                pass
            self._race_dirty = True

    def submit(self, sid, typed, stats=None):
        with self.lock:
            self._start_if_due()
            p = self._by_sid(sid)
            if not p:
                return 'Join the game first'
            if self.phase != 'playing':
                return 'No round in progress'
            r = p['r']
            if not r['in_round']:
                return 'You are knocked out this game - haunt the others!'
            if r['submitted']:
                return 'Already submitted'
            now, deadline = self.clock(), self._deadline()
            submit_at = min(now, deadline) if deadline else now
            elapsed = max(0.1, submit_at - self.round['starts_at'])
            typed = str(typed or '')[:TYPED_MAX]
            answer = self.round['def']['answer']
            r.update(typed=typed, submitted=True, submit_at=submit_at, elapsed=elapsed,
                     accuracy=scoring.accuracy(answer, typed), wpm_final=scoring.wpm(typed, elapsed),
                     progress=scoring.progress(answer, typed), pos=len(scoring.normalize(typed)))
            stats = stats if isinstance(stats, dict) else {}
            try:
                r['backspaces'] = max(r['backspaces'], min(100000, int(stats.get('backspaces', 0))))
                keys, cv = int(stats.get('keys', 0)), float(stats.get('cv', 1.0))
            except (TypeError, ValueError):
                keys, cv = 0, 1.0
            if r['wpm_final'] > 200 and r['accuracy'] > 95:
                self._flag(p, 'speed', f'{r["wpm_final"]} WPM at {r["accuracy"]}% accuracy')
            if keys >= 60 and cv < 0.12:
                self._flag(p, 'rhythm', f'robotic key rhythm (cv={cv:.2f} over {keys} keys)')
            if deadline and deadline - submit_at <= PANIC_WINDOW:
                p['stats']['panic'] += 1
            self.round['finished'] += 1
            r['order'] = self.round['finished']
            self._to(sid, 'submitted', {'accuracy': r['accuracy'], 'wpm': r['wpm_final'],
                                        'elapsed': round(elapsed, 2), 'order': r['order']})
            self._broadcast('player_finished', {'pid': p['pid'], 'name': p['name'], 'avatar': p['avatar'],
                                                'order': r['order'], 'perfect': r['accuracy'] == 100,
                                                'server_now': now})
            remaining = [o for o in self._in_round() if o['connected'] and not o['r']['submitted']]
            if r['order'] == 1 and self.settings['sudden_death'] and remaining:
                sd = now + self.settings['sudden_death']
                if not self.round['ends_at'] or sd < self.round['ends_at']:
                    self.round['sd_ends_at'] = sd
                    self._broadcast('sudden_death', {'ends_at': sd, 'server_now': now, 'by': p['name'],
                                                     'avatar': p['avatar'], 'seconds': self.settings['sudden_death']})
            self._race_dirty = True
            self._check_all_done()

    def _check_all_done(self):
        if self.phase != 'playing' or self.round['close_at']:
            return
        players = self._in_round()
        if not any(p['r']['submitted'] for p in players):
            return
        if all(p['r']['submitted'] for p in players if p['connected']):
            self.round['close_at'] = self.clock() + CLOSE_DELAY

    def use_powerup(self, sid, kind):
        with self.lock:
            self._start_if_due()
            p = self._by_sid(sid)
            if not p or self.phase != 'playing':
                return 'Power-ups only work during a round'
            if kind not in ATTACKS or kind not in p['powerups']:
                return 'You don\'t have that move'
            targets = [o for o in self._in_round()
                       if o is not p and o['connected'] and not o['r']['submitted']]
            if not targets:
                return 'No target in sight'
            target = max(targets, key=lambda o: (o['r']['progress'], o['score']))
            p['powerups'].remove(kind)
            self._hit(p, target, kind, POWERUPS[kind])
            self._send_me(p)

    def ghost_attack(self, sid, target_pid):
        with self.lock:
            self._start_if_due()
            p = self._by_sid(sid)
            if not p or self.phase != 'playing' or not p['eliminated']:
                return 'Only knocked-out fighters can haunt'
            if p['ghost_used'] == self.round_no:
                return 'You already haunted someone this round'
            target = self.players.get(target_pid)
            if not target or not target['r']['in_round'] or target['r']['submitted'] or not target['connected']:
                return 'Pick a fighter who is still typing'
            p['ghost_used'] = self.round_no
            self._hit(p, target, 'haunt', GHOST_ATTACK)
            self._send_me(p)

    def _hit(self, attacker, target, kind, spec):
        blocked = 'guard' in target['powerups']
        if blocked:
            target['powerups'].remove('guard')
            self._send_me(target)
        else:
            attacker['stats']['hits'] += 1
            self._to(target['sid'], 'powerup_hit', {'kind': kind, 'name': spec['name'], 'icon': spec['icon'],
                                                    'duration': spec['duration'], 'from': attacker['name']})
        self._broadcast('powerup_event', {'kind': kind, 'name': spec['name'], 'icon': spec['icon'],
                                          'from': attacker['name'], 'from_avatar': attacker['avatar'],
                                          'to': target['name'], 'to_avatar': target['avatar'], 'blocked': blocked})

    def flag_paste(self, sid):
        with self.lock:
            p = self._by_sid(sid)
            if p:
                self._flag(p, 'paste', 'tried to paste')

    def practice_snippet(self):
        with self.lock:
            pack = self.packs.get(self.settings['pack']) or next(iter(self.packs.values()), None)
            if not pack:
                return None
            choices = [s for s in pack['snippets'] if len(s['code']) <= 260] or pack['snippets']
            return dict(self.rng.choice(choices))

    # ------------------------------------------------------------------ results
    def _close_round(self):
        now, rnd = self.clock(), self.round
        answer = rnd['def']['answer']
        deadline = self._deadline()
        entries = self._in_round()
        for p in entries:
            r = p['r']
            if not r['submitted']:
                end = min(now, deadline) if deadline else now
                r['elapsed'] = max(0.1, end - (rnd['starts_at'] or now))
                r['accuracy'] = scoring.accuracy(answer, r['typed'])
                r['wpm_final'] = scoring.wpm(r['typed'], r['elapsed'])
            r['A'] = scoring.accuracy_mult(r['accuracy'])
            r['net'] = round(r['wpm_final'] * r['A'], 2)
            r['rank'] = None

        ranked = sorted((p for p in entries if p['r']['A'] > 0),
                        key=lambda p: (-p['r']['net'], p['r']['elapsed']))
        for i, p in enumerate(ranked, start=1):
            p['r']['rank'] = i
        for p in entries:
            if p['r']['rank'] == 1:
                p['streak'] += 1
                p['stats']['wins'] += 1
                p['stats']['best_streak'] = max(p['stats']['best_streak'], p['streak'])
            else:
                p['streak'] = 0

        results = []
        for p in entries:
            r, st = p['r'], p['stats']
            score, mults = scoring.round_score(rnd['value'], r['accuracy'], r['rank'], r['elapsed'],
                                               rnd['limit'], p['streak'])
            wager = None
            if rnd['is_final'] and p['wager'] and p['wager']['pct'] > 0:
                stake = scoring.wager_stake(p['score'], p['wager']['pct'])
                ok = scoring.wager_succeeds(r['accuracy'], r['rank'], len(entries))
                wager = {'pct': p['wager']['pct'], 'stake': stake, 'success': ok, 'delta': stake if ok else -stake}
            before = p['score']
            p['score'] = max(0, before + score + (wager['delta'] if wager else 0))
            st['wpms'].append(r['wpm_final'])
            st['accs'].append(r['accuracy'])
            st['backspaces'] += r['backspaces']
            if r['accuracy'] >= 80:
                st['peak_wpm'] = max(st['peak_wpm'], r['wpm_final'])
            if r['accuracy'] == 100:
                st['perfects'] += 1
            results.append({
                'pid': p['pid'], 'name': p['name'], 'avatar': p['avatar'], 'team': p['team'],
                'rank': r['rank'], 'accuracy': r['accuracy'], 'wpm': r['wpm_final'], 'net_wpm': r['net'],
                'elapsed': round(r['elapsed'], 2), 'score': score, 'mults': mults, 'streak': p['streak'],
                'wager': wager, 'prev_total': before, 'total': p['score'], 'submitted': r['submitted'],
                'perfect': r['accuracy'] == 100, 'progress': round(r['progress'], 3), 'eliminated': False,
            })
        self._update_ranks()

        eliminated = []
        if self.settings['elimination'] and not rnd['is_final']:
            alive = [p for p in self.players.values() if not p['eliminated']]
            if len(alive) > 2 and entries:
                worst = max(entries, key=lambda p: (p['r']['rank'] is None, p['r']['rank'] or 0,
                                                    -p['r']['progress'], -p['score']))
                worst['eliminated'] = True
                eliminated.append({'pid': worst['pid'], 'name': worst['name'], 'avatar': worst['avatar']})
                for res in results:
                    if res['pid'] == worst['pid']:
                        res['eliminated'] = True

        awarded = None
        if self.settings['powerups'] and not rnd['is_final'] and ranked:
            champ = ranked[0]
            if len(champ['powerups']) < MAX_POWERUPS:
                kind = self.rng.choice(list(POWERUPS))
                champ['powerups'].append(kind)
                awarded = dict(POWERUPS[kind], kind=kind, pid=champ['pid'], to=champ['name'],
                               avatar=champ['avatar'])

        results.sort(key=lambda e: (e['rank'] is None, e['rank'] or 0, -e['progress']))
        self.phase = 'results'
        rnd['close_at'] = None
        self.last_results = {
            'round': self.round_no, 'title': rnd['def']['title'], 'type': rnd['def']['type'],
            'author': rnd['def'].get('author', ''),
            'value': rnd['value'], 'is_final': rnd['is_final'], 'total_rounds': len(self.rounds),
            'results': results, 'leaderboard': self.leaderboard(), 'teams': self.team_board(),
            'eliminated': eliminated, 'powerup': awarded, 'server_now': now,
            'next_value': self._value(self.round_no + 1) if not rnd['is_final'] else None,
        }
        self._broadcast('round_results', self.last_results)
        for p in self.players.values():
            self._send_me(p)
        self._send_master_players()
        self._save()

    def _update_ranks(self):
        for i, p in enumerate(sorted(self.players.values(), key=lambda p: (-p['score'], p['name'].casefold())), 1):
            p['prev_rank'] = p['rank']
            p['rank'] = i
            p['stats']['ranks'].append(i)

    def _awards(self):
        ps = [p for p in self.players.values() if p['stats']['wpms']]
        awards = []

        def add(aid, icon, title, p, desc):
            awards.append({'id': aid, 'icon': icon, 'title': title, 'name': p['name'],
                           'avatar': p['avatar'], 'desc': desc})

        def best(key):
            return max(ps, key=key) if ps else None

        def avg(values):
            return sum(values) / len(values) if values else 0.0

        p = best(lambda p: p['stats']['peak_wpm'])
        if p and p['stats']['peak_wpm'] > 0:
            add('fastest', '⚡', 'FASTEST FISTS', p, f'{p["stats"]["peak_wpm"]:.0f} WPM peak')
        p = best(lambda p: avg(p['stats']['accs']))
        if p:
            add('sharpshooter', '🎯', 'SHARPSHOOTER', p, f'{avg(p["stats"]["accs"]):.1f}% average accuracy')
        p = best(lambda p: p['stats']['perfects'])
        if p and p['stats']['perfects'] > 0:
            add('flawless', '💯', 'FLAWLESS VICTORY', p, f'{p["stats"]["perfects"]} perfect rounds')
        p = best(lambda p: p['stats']['best_streak'])
        if p and p['stats']['best_streak'] >= 2:
            add('onfire', '🔥', 'ON FIRE', p, f'{p["stats"]["best_streak"]} round wins in a row')
        p = best(lambda p: max(p['stats']['ranks'] or [0]) - (p['rank'] or 0))
        if p and len(p['stats']['ranks']) > 1 and max(p['stats']['ranks']) - p['rank'] > 0:
            add('comeback', '🔄', 'COMEBACK KID', p, f'climbed {max(p["stats"]["ranks"]) - p["rank"]} places')
        p = best(lambda p: p['stats']['hits'])
        if p and p['stats']['hits'] > 0:
            add('saboteur', '💀', 'SABOTEUR', p, f'{p["stats"]["hits"]} sabotage hits landed')
        p = best(lambda p: p['stats']['backspaces'])
        if p and p['stats']['backspaces'] > 0:
            add('backspace', '⌫', 'BACKSPACE KING', p, f'{p["stats"]["backspaces"]} backspaces')
        p = best(lambda p: p['stats']['panic'])
        if p and p['stats']['panic'] > 0:
            add('panic', '😱', 'PANIC BUTTON', p, f'{p["stats"]["panic"]} last-second submits')
        if len(ps) >= 3:
            p = min(ps, key=lambda p: avg(p['stats']['wpms']))
            add('tortoise', '🐢', 'THE TORTOISE', p, f'{avg(p["stats"]["wpms"]):.0f} WPM average. Slow and steady!')
        return awards

    def _game_over(self):
        self.phase = 'gameover'
        board = self.leaderboard()
        self._record_hall(board)
        self.final = {'leaderboard': board, 'teams': self.team_board(), 'awards': self._awards(),
                      'hall': self.hall_summary(), 'server_now': self.clock()}
        self._broadcast('game_over', self.final)
        self._send_master_players()
        self._save()

    def _record_hall(self, board):
        if not board or board[0]['score'] <= 0:
            return
        peak = max(self.players.values(), key=lambda p: p['stats']['peak_wpm'])
        self.hall.append({
            'date': time.strftime('%Y-%m-%d %H:%M'), 'players': len(board), 'rounds': len(self.rounds),
            'pack': self.packs.get(self.settings['pack'], {}).get('name', ''),
            'winner': {k: board[0][k] for k in ('name', 'avatar', 'score')},
            'podium': [{k: e[k] for k in ('name', 'avatar', 'score')} for e in board[:3]],
            'peak': ({'name': peak['name'], 'avatar': peak['avatar'], 'wpm': peak['stats']['peak_wpm']}
                     if peak['stats']['peak_wpm'] > 0 else None),
        })
        self.hall = self.hall[-50:]
        self._write('hall_of_fame.json', self.hall)

    # ------------------------------------------------------------------ persistence
    def _load(self, name, default):
        if not self.data_dir:
            return default
        try:
            with open(os.path.join(self.data_dir, name), encoding='utf-8') as fh:
                return json.load(fh)
        except FileNotFoundError:
            return default
        except (OSError, ValueError) as exc:
            log.warning('Could not load %s: %s', name, exc)
            return default

    def _write(self, name, data):
        if not self.data_dir:
            return
        try:
            os.makedirs(self.data_dir, exist_ok=True)
            path = os.path.join(self.data_dir, name)
            tmp = path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as fh:
                json.dump(data, fh, ensure_ascii=False)
            os.replace(tmp, path)
        except OSError as exc:
            log.warning('Could not save %s: %s', name, exc)

    def _save(self):
        players = {pid: {k: v for k, v in p.items() if k not in ('sid', 'r')} for pid, p in self.players.items()}
        self._write('game_state.json', {
            'settings': self.settings, 'phase': self.phase, 'rounds': self.rounds, 'round_no': self.round_no,
            'players': players, 'last_results': self.last_results, 'final': self.final, 'game_id': self.game_id,
        })

    def _restore(self):
        state = self._load('game_state.json', None)
        if not state:
            return
        try:
            self.settings.update({k: v for k, v in state.get('settings', {}).items() if k in DEFAULT_SETTINGS})
            if self.settings['pack'] not in self.packs and self.packs:
                self.settings['pack'] = next(iter(self.packs))
            for pid, saved in state.get('players', {}).items():
                p = self._new_player(pid, saved['name'], saved['avatar'])
                p.update({k: v for k, v in saved.items() if k in p and k not in ('sid', 'connected', 'r')})
                p.update(connected=False, disconnected_at=self.clock(), sid=None, r=_new_round_state())
                self.players[pid] = p
            self.rounds = state.get('rounds', [])
            self.round_no = state.get('round_no', 0)
            self.last_results = state.get('last_results')
            self.final = state.get('final')
            self.game_id = state.get('game_id')
            phase = state.get('phase', 'lobby')
            if phase in ('countdown', 'playing', 'wager'):
                # the in-flight round is lost; the master can replay it with "next round"
                self.round_no -= 1
                phase = 'results'
            self.phase = phase if self.rounds or phase == 'lobby' else 'lobby'
            if self.rounds and self.round_no >= 1:
                rdef = self.rounds[self.round_no - 1]
                self.round = {
                    'def': rdef, 'value': self._value(self.round_no),
                    'limit': self._round_limit(rdef['answer']), 'starts_at': None, 'ends_at': None,
                    'sd_ends_at': None, 'close_at': None, 'blind_hide_at': None, 'finished': 0,
                    'is_final': self.round_no == len(self.rounds), 'answer_norm': scoring.normalize(rdef['answer']),
                }
            log.info('Restored game state: phase=%s round=%s players=%d', self.phase, self.round_no, len(self.players))
        except (KeyError, TypeError, ValueError, IndexError) as exc:
            log.warning('Ignoring corrupt saved state: %s', exc)
            self.players = {}
            self._reset_game_state()
