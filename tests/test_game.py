import random

import pytest

import scoring
import snippets as snippet_lib
from game_engine import Game, COUNTDOWN, BOSS_INTRO, CLOSE_DELAY, GRACE


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t

    def advance(self, seconds):
        self.t += seconds


PACK = {'id': 'test', 'name': 'Test', 'description': '', 'snippets': [
    {'language': 'python', 'code': f'value_{i} = {i}' + ' + 1' * i} for i in range(1, 13)]}
NO_SPECIALS = {'blind': [], 'bugfix': [], 'regex': []}


@pytest.fixture
def setup():
    clock, events = Clock(), []
    game = Game(lambda e, d, to=None: events.append((e, d, to)), clock=clock, rng=random.Random(1),
                packs={'test': PACK}, specials=NO_SPECIALS)
    game.update_settings({'rounds': 3, 'time_limit': 60, 'sudden_death': 0, 'double_or_nothing': False,
                          'powerups': False, 'specials': False})
    return game, clock, events


def join(game, *names):
    for name in names:
        assert game.join(f'sid-{name}', name, '🥷', pid=f'pid-{name}-0000') is None
    return [game.players[f'pid-{n}-0000'] for n in names]


def answer(game):
    return game.round['def']['answer']


def go(game, clock, wait=COUNTDOWN):
    clock.advance(wait + 0.01)
    game.tick()
    assert game.phase == 'playing'


def play_round(game, clock, typed_by_sid, wait=COUNTDOWN):
    go(game, clock, wait)
    for sid, (seconds, text) in sorted(typed_by_sid.items(), key=lambda kv: kv[1][0]):
        clock.t = game.round['starts_at'] + seconds
        assert game.submit(sid, text) is None
    clock.advance(CLOSE_DELAY + 0.01)
    game.tick()
    assert game.phase == 'results'
    return game.last_results


def by_name(results, name):
    return next(r for r in results['results'] if r['name'] == name)


def test_scoring_formula():
    assert [scoring.round_value(r) for r in (1, 2, 9)] == [100, 200, 25600]
    assert scoring.round_value(10, final=True) == 102400
    assert scoring.round_value(10, final=True) >= 2 * sum(scoring.round_value(r) for r in range(1, 10))
    assert scoring.accuracy_mult(49.9) == 0 and scoring.accuracy_mult(100) == 1
    assert scoring.rank_mult(2) == pytest.approx(0.7) and scoring.rank_mult(20) == 0.1
    assert scoring.time_mult(0, 60) == 1 and scoring.time_mult(60, 60) == 0.5 and scoring.time_mult(5, None) == 1
    assert [scoring.streak_mult(s) for s in (1, 2, 3, 4, 9)] == [1, 1.25, 1.5, 2, 2]
    assert scoring.wager_succeeds(95, 2, 4) and not scoring.wager_succeeds(85, 1, 4)
    assert not scoring.wager_succeeds(100, 3, 4)


def test_indentation_and_blank_lines_do_not_matter():
    expected = 'def f():\n    return 1'
    assert scoring.accuracy(expected, 'def f():\n\n  return 1   ') == 100.0
    assert scoring.accuracy(expected, '') == 0.0


def test_rounds_get_longer_and_last_is_boss():
    rounds = snippet_lib.build_rounds(PACK, 6, rng=random.Random(3))
    lengths = [len(r['code']) for r in rounds]
    assert lengths == sorted(lengths)
    assert rounds[-1]['type'] == 'boss' and rounds[-1]['title'] == 'FINAL ROUND'


def test_real_packs_and_special_rounds_are_valid():
    packs, specials = snippet_lib.load_packs(), snippet_lib.load_specials()
    assert {'classic', 'polyglot'} <= set(packs)
    for private in set(packs) - {'classic', 'polyglot'}:  # git-ignored team packs, if present
        assert all(s['code'] for s in packs[private]['snippets'])
    assert all(specials[k] for k in ('blind', 'bugfix', 'regex'))
    assert all(snippet_lib.bugfix_is_valid(b) for b in specials['bugfix'])
    rounds = snippet_lib.build_rounds(packs['classic'], 10, specials, use_specials=True, rng=random.Random(2))
    assert [r['type'] for r in rounds][2::3] == ['blind', 'bugfix', 'regex']
    assert rounds[-1]['type'] == 'boss'


def test_numeric_settings_survive_json_round_trip(setup):
    game, _, _ = setup
    assert game.update_settings({'growth': '1.5'}) is None
    assert game.update_settings({'growth': '2'}) is None and game.settings['growth'] == 2.0
    assert game.update_settings({'time_limit': 'auto'}) is None and game.settings['time_limit'] == 'auto'
    assert game.update_settings({'growth': '7'}) == 'Invalid value for growth'


def test_author_credit_reaches_the_round(setup):
    game, clock, _ = setup
    game.packs = {'test': dict(PACK, snippets=[dict(s, author='Fredrik Andersson') for s in PACK['snippets']])}
    join(game, 'Ann')
    game.start_game()
    assert game.snapshot()['round']['author'] == 'Fredrik Andersson'
    res = play_round(game, clock, {'sid-Ann': (5, answer(game))})
    assert res['author'] == 'Fredrik Andersson'


def test_names_are_unique_and_cleaned(setup):
    game, _, _ = setup
    assert game.join('s1', '  Lisa\u200b  the\tDev  ', '🥷') is None
    assert next(iter(game.players.values()))['name'] == 'Lisa the Dev'
    assert 'taken' in game.join('s2', 'lisa THE dev', '🥷')
    assert game.join('s3', '   ', '🥷') == 'Enter a fighter name'


def test_placement_decides_points_and_final_round_dominates(setup):
    game, clock, _ = setup
    join(game, 'Ann', 'Bob', 'Cid')
    assert game.start_game() is None
    text = answer(game)
    res = play_round(game, clock, {'sid-Ann': (5, text), 'sid-Bob': (10, text), 'sid-Cid': (8, text[:3])})
    ann, bob, cid = (by_name(res, n) for n in ('Ann', 'Bob', 'Cid'))
    assert (ann['rank'], bob['rank'], cid['rank'], cid['score']) == (1, 2, None, 0)
    assert bob['mults']['P'] == pytest.approx(0.7) and ann['score'] > bob['score'] > 0

    # Ann wins round 2, Bob wins only the final round and still takes the title
    for _ in range(2):
        assert game.next_round() is None
        text = answer(game)
        final = game.round['is_final']
        winner, loser = ('sid-Bob', 'sid-Ann') if final else ('sid-Ann', 'sid-Bob')
        play_round(game, clock, {winner: (5, text), loser: (20, text), 'sid-Cid': (30, '')},
                   wait=COUNTDOWN + (BOSS_INTRO if final else 0))
    assert game.leaderboard()[0]['name'] == 'Bob'
    assert game.next_round() is None and game.phase == 'gameover'
    assert {'fastest', 'sharpshooter'} <= {a['id'] for a in game.final['awards']}


def test_win_streak_multiplier(setup):
    game, clock, _ = setup
    join(game, 'Ann', 'Bob')
    game.start_game()
    play_round(game, clock, {'sid-Ann': (5, answer(game)), 'sid-Bob': (9, answer(game))})
    game.next_round()
    ann = by_name(play_round(game, clock, {'sid-Ann': (5, answer(game)), 'sid-Bob': (9, answer(game))}), 'Ann')
    assert ann['streak'] == 2 and ann['mults']['S'] == 1.25


def test_sudden_death_and_timeout_uses_latest_progress(setup):
    game, clock, events = setup
    game.update_settings({'sudden_death': 10})
    join(game, 'Ann', 'Bob')
    game.start_game()
    go(game, clock)
    text = answer(game)
    game.progress('sid-Bob', text[:len(text) // 2 + 2])
    assert game.submit('sid-Ann', text) is None
    assert 'sudden_death' in [e for e, _, _ in events]
    clock.advance(10 + GRACE + 0.1)
    game.tick()
    bob = by_name(game.last_results, 'Bob')
    assert game.phase == 'results' and not bob['submitted'] and bob['progress'] > 0.5


def test_reconnect_keeps_player_and_late_joiner_plays(setup):
    game, _, _ = setup
    ann, = join(game, 'Ann')
    game.start_game()
    game.disconnect('sid-Ann')
    assert not ann['connected']
    game.hello('sid-thief', ann['pid'], 'guessed-token')  # the pid is public, the token is not
    assert not ann['connected'] and 'sid-thief' not in game.sids
    game.hello('sid-new', ann['pid'], ann['token'])
    assert ann['connected'] and game.sids['sid-new'] == ann['pid']
    ann['score'] = 500
    game.disconnect('sid-new')
    assert game.join('sid-laptop2', 'ANN', '🤖') is None  # new browser, same name: reclaims the slot
    assert game.sids['sid-laptop2'] == ann['pid'] and ann['score'] == 500 and len(game.players) == 1
    assert game.join('sid-late', 'Late', '🤖') is None
    assert next(p for p in game.players.values() if p['name'] == 'Late')['r']['in_round']


def test_double_or_nothing(setup):
    game, clock, _ = setup
    game.update_settings({'double_or_nothing': True})
    ann, bob = join(game, 'Ann', 'Bob')
    game.start_game()
    for _ in range(2):
        play_round(game, clock, {'sid-Ann': (5, answer(game)), 'sid-Bob': (9, answer(game))})
        game.next_round()
    assert game.phase == 'wager'
    ann_before, bob_before = ann['score'], bob['score']
    assert game.place_wager('sid-Ann', 100) is None and game.place_wager('sid-Bob', 50) is None
    clock.advance(1.1)
    game.tick()
    assert game.phase == 'countdown'
    res = play_round(game, clock, {'sid-Ann': (5, answer(game)), 'sid-Bob': (9, answer(game)[:-8])})
    assert by_name(res, 'Ann')['wager'] == {'pct': 100, 'stake': ann_before, 'success': True, 'delta': ann_before}
    b = by_name(res, 'Bob')
    assert b['wager']['success'] is False and b['total'] == bob_before + b['score'] - bob_before // 2


def test_elimination_and_ghost_haunt(setup):
    game, clock, events = setup
    game.update_settings({'elimination': True})
    join(game, 'Ann', 'Bob', 'Cid')
    game.start_game()
    res = play_round(game, clock, {'sid-Ann': (5, answer(game)), 'sid-Bob': (6, answer(game)), 'sid-Cid': (7, 'no')})
    assert res['eliminated'][0]['name'] == 'Cid'
    game.next_round()
    assert not game.players['pid-Cid-0000']['r']['in_round']
    go(game, clock)
    assert game.ghost_attack('sid-Cid', 'pid-Ann-0000') is None
    assert ('powerup_hit', 'sid-Ann') in [(e, to) for e, _, to in events]
    assert 'already' in game.ghost_attack('sid-Cid', 'pid-Bob-0000')


def test_powerups_target_race_leader_and_guard_blocks(setup):
    game, clock, events = setup
    game.update_settings({'powerups': True})
    ann, bob, cid = join(game, 'Ann', 'Bob', 'Cid')
    game.start_game()
    play_round(game, clock, {'sid-Ann': (5, answer(game)), 'sid-Bob': (6, answer(game)), 'sid-Cid': (7, answer(game))})
    assert len(ann['powerups']) == 1
    ann['powerups'], cid['powerups'] = ['smoke'], ['guard']
    game.next_round()
    go(game, clock)
    game.progress('sid-Cid', answer(game)[:6])
    assert game.use_powerup('sid-Ann', 'smoke') is None
    event = [d for e, d, _ in events if e == 'powerup_event'][-1]
    assert event['to'] == 'Cid' and event['blocked'] and cid['powerups'] == []


def test_round_clock_starts_exactly_at_fight(setup):
    game, clock, _ = setup
    join(game, 'Ann')
    game.start_game()
    starts_at = game.round['starts_at']
    assert game.round['ends_at'] == starts_at + game.round['limit']
    clock.t = starts_at - 0.1
    assert game.submit('sid-Ann', answer(game)) == 'No round in progress'
    clock.t = starts_at + 0.05  # FIGHT has been shown, but the ticker has not run yet
    assert game.submit('sid-Ann', answer(game)) is None and game.phase == 'playing'


def test_paste_burst_is_flagged(setup):
    game, clock, _ = setup
    ann, = join(game, 'Ann')
    game.start_game()
    go(game, clock)
    game.progress('sid-Ann', 'a')
    clock.advance(0.2)
    game.progress('sid-Ann', 'x' * 60)
    assert 'burst' in ann['flags']


def test_state_survives_restart(tmp_path):
    clock = Clock()
    kwargs = dict(clock=clock, packs={'test': PACK}, specials=NO_SPECIALS, data_dir=str(tmp_path))
    game = Game(lambda *a, **k: None, **kwargs)
    game.update_settings({'rounds': 3, 'sudden_death': 0})
    join(game, 'Ann')
    game.start_game()
    go(game, clock)
    game.submit('sid-Ann', answer(game))
    clock.advance(CLOSE_DELAY + 0.1)
    game.tick()
    game.next_round()  # round 2 is in flight when the server "crashes"
    token = game.players['pid-Ann-0000']['token']

    restored = Game(lambda *a, **k: None, **kwargs)
    ann = restored.players['pid-Ann-0000']
    assert ann['token'] == token
    assert ann['score'] > 0 and not ann['connected']
    assert restored.phase == 'results' and restored.round_no == 1
    restored.hello('sid-again', 'pid-Ann-0000', token)
    assert restored.next_round() is None and restored.round_no == 2
