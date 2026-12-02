"""Load test / demo bots for IRON KEYS.

    python tools/bots.py --bots 20                       # 20 fighters join and play
    python tools/bots.py --bots 8 --drive <MASTER_KEY>   # ...and a bot master runs the whole game

Requires ``pip install "python-socketio[client]"``.
"""
import argparse
import random
import threading
import time

import socketio

NAMES = ['Ada', 'Linus', 'Grace', 'Guido', 'Ken', 'Dennis', 'Bjarne', 'Margaret', 'Barbara', 'Rob',
         'Anders', 'Brendan', 'Yukihiro', 'James', 'Rich', 'Jose', 'Larry', 'Rasmus', 'Bram', 'Tim']
AVATARS = ['🥷', '🤖', '👹', '🐉', '🦊', '🐼', '🦁', '🐯', '🦅', '🦈', '👽', '🧙']


class Bot:
    def __init__(self, url, name, wpm, error_rate):
        self.url, self.name, self.wpm, self.error_rate = url, name, wpm, error_rate
        self.sio = socketio.Client(reconnection=True)
        self.offset = 0.0
        self.round_id = None
        self.me = {}
        self.sio.on('welcome', self.on_welcome)
        self.sio.on('me', lambda me: self.me.update(me))
        self.sio.on('round_prepare', self.on_round)
        self.sio.on('wager_open', lambda d: self.sio.emit('wager', {'pct': random.choice(d['options'])}))
        self.sio.on('error_msg', lambda d: print(f'[{self.name}] {d["message"]}'))
        self.sio.on('game_over', lambda d: print(f'[{self.name}] game over, winner: {d["leaderboard"][0]["name"]}'))

    def start(self):
        self.sio.connect(self.url, transports=['websocket'])
        self.sio.emit('join', {'name': self.name, 'avatar': random.choice(AVATARS)})

    def on_welcome(self, snap):
        self.offset = snap['server_now'] - time.time()
        self.me.update(snap.get('me') or {})
        if snap.get('phase') in ('countdown', 'playing') and snap.get('round'):
            self.on_round({'round': snap['round']})

    def on_round(self, data):
        rnd = data['round']
        self.round_id = (rnd['no'], rnd['starts_at'])
        threading.Thread(target=self.type_round, args=(rnd, self.round_id), daemon=True).start()

    def type_round(self, rnd, round_id):
        delay = rnd['starts_at'] - (time.time() + self.offset)
        time.sleep(max(0.0, delay) + random.uniform(0.2, 0.8))
        answer = rnd['answer']
        chars_per_sec = self.wpm * 5 / 60
        typed, backspaces, last_sent = '', 0, 0.0
        used_power = False
        for ch in answer:
            if self.round_id != round_id:
                return
            if random.random() < self.error_rate:
                if random.random() < 0.5:
                    typed += random.choice('qxz;')
                else:
                    backspaces += 1
            typed += ch
            time.sleep(random.uniform(0.5, 1.5) / chars_per_sec)
            if time.time() - last_sent > 0.3:
                self.sio.emit('progress', {'typed': typed, 'backspaces': backspaces})
                last_sent = time.time()
            attacks = [k for k in self.me.get('powerups', []) if k != 'guard']
            if attacks and not used_power and len(typed) > len(answer) // 3:
                self.sio.emit('use_powerup', {'kind': attacks[0]})
                used_power = True
        if self.round_id == round_id:
            self.sio.emit('submit', {'typed': typed, 'stats': {'backspaces': backspaces, 'keys': len(typed), 'cv': 0.4}})


def drive(url, key, pause, settings):
    master = socketio.Client()
    done = threading.Event()

    def on_results(data):
        top = data['results'][0] if data['results'] else None
        print(f'Round {data["round"]} ({data["value"]} pts) won by {top and top["name"]}')
        time.sleep(pause)
        master.emit('next_round')

    master.on('round_results', on_results)
    master.on('game_over', lambda d: (print('FINAL:', [(e['name'], e['score']) for e in d['leaderboard'][:5]]),
                                      print('AWARDS:', [a['title'] + ': ' + a['name'] for a in d['awards']]),
                                      done.set()))
    master.on('master_denied', lambda d: (print('Wrong master key'), done.set()))
    master.on('error_msg', lambda d: print('[master]', d['message']))
    master.connect(url, transports=['websocket'])
    master.emit('join_master', {'key': key})
    time.sleep(0.5)
    if settings:
        master.emit('update_settings', settings)
    time.sleep(0.5)
    master.emit('start_game')
    done.wait()
    master.disconnect()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--url', default='http://localhost:5000')
    parser.add_argument('--bots', type=int, default=10)
    parser.add_argument('--wpm-min', type=int, default=35)
    parser.add_argument('--wpm-max', type=int, default=110)
    parser.add_argument('--error-rate', type=float, default=0.03)
    parser.add_argument('--drive', metavar='MASTER_KEY', help='also act as game master and run a full game')
    parser.add_argument('--pause', type=float, default=3.0, help='seconds between rounds when driving')
    parser.add_argument('--rounds', type=int, help='rounds to play when driving (3, 5, 7, 10, 12 or 15)')
    args = parser.parse_args()

    bots = []
    for i in range(args.bots):
        name = NAMES[i % len(NAMES)] + (f' {i // len(NAMES) + 1}' if i >= len(NAMES) else '')
        bot = Bot(args.url, f'{name} (bot)', random.randint(args.wpm_min, args.wpm_max), args.error_rate)
        bot.start()
        bots.append(bot)
    print(f'{len(bots)} bots joined {args.url}')
    try:
        if args.drive:
            drive(args.url, args.drive, args.pause, {'rounds': args.rounds} if args.rounds else {})
        else:
            while True:
                time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        for bot in bots:
            bot.sio.disconnect()


if __name__ == '__main__':
    main()
