"""IRON KEYS - The Code Typing Tournament.

Flask + Socket.IO server. All game rules live in ``game_engine.Game``; this module
only serves pages and wires socket events to the engine.
"""
import io
import logging
import os
import secrets
import socket
import time
from functools import wraps
from urllib.parse import urlparse

import qrcode
import qrcode.image.svg
from flask import Flask, Response, render_template, request
from flask_socketio import SocketIO, join_room
from werkzeug.middleware.proxy_fix import ProxyFix

from game_engine import Game

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PRODUCTION = os.getenv('FLASK_ENV') == 'production'
SOCKET_DEBUG = bool(os.getenv('SOCKETIO_DEBUG'))

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')
logging.getLogger('werkzeug').setLevel(logging.WARNING)
log = logging.getLogger('iron_keys')

app = Flask(__name__)
# Railway/Render/Heroku terminate TLS in a proxy; trust its X-Forwarded-* headers so URLs become https.
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.config['SECRET_KEY'] = os.getenv('SECRET_KEY') or secrets.token_hex(32)
app.config['TEMPLATES_AUTO_RELOAD'] = not PRODUCTION
socketio = SocketIO(app, cors_allowed_origins=os.getenv('CORS_ORIGINS', '*'),
                    logger=SOCKET_DEBUG, engineio_logger=SOCKET_DEBUG)

MASTER_KEY = os.getenv('MASTER_KEY') or secrets.token_urlsafe(6)
DATA_DIR = os.getenv('DATA_DIR', os.path.join(BASE_DIR, 'data'))
TICK_SECONDS = 0.25

game = Game(lambda event, data, to=None: socketio.emit(event, data, to=to), data_dir=DATA_DIR)
master_sids = set()
_ticker = {'started': False}


def lan_ip():
    """Best-effort LAN address so the QR code works from phones/laptops."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(('10.255.255.255', 1))
            return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'


def configured_public_url():
    """PUBLIC_URL with a scheme, so phones open it instead of searching for it."""
    url = os.getenv('PUBLIC_URL', '').strip().rstrip('/')
    if url and '://' not in url:
        url = 'https://' + url
    return url


def public_url():
    configured = configured_public_url()
    if configured:
        return configured + '/'
    url = urlparse(request.host_url)
    host = url.hostname or 'localhost'
    if host in ('localhost', '127.0.0.1', '::1', '0.0.0.0'):
        host = lan_ip()
    port = f':{url.port}' if url.port else ''
    return f'{url.scheme}://{host}{port}/'


def ensure_ticker():
    if _ticker['started']:
        return
    _ticker['started'] = True

    def run():
        while True:
            try:
                game.tick()
            except Exception:  # keep the game loop alive no matter what
                log.exception('Game tick failed')
            socketio.sleep(TICK_SECONDS)

    socketio.start_background_task(run)


def master_only(handler):
    @wraps(handler)
    def wrapper(*args, **kwargs):
        if request.sid not in master_sids:
            socketio.emit('error_msg', {'message': 'Game master only'}, to=request.sid)
            return None
        return handler(*args, **kwargs)
    return wrapper


def reply(error):
    if error:
        socketio.emit('error_msg', {'message': error}, to=request.sid)


def payload(data):
    return data if isinstance(data, dict) else {}


# --------------------------------------------------------------------- pages
@app.route('/')
def index():
    game.join_url = public_url()
    return render_template('index.html')


@app.route('/master')
def master():
    game.join_url = public_url()
    return render_template('master.html')


@app.route('/arena')
def arena():
    game.join_url = public_url()
    return render_template('arena.html')


FAVICON = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
           '<text y=".9em" font-size="90">🥊</text></svg>')


@app.route('/favicon.ico')
@app.route('/favicon.svg')
def favicon():
    return Response(FAVICON, mimetype='image/svg+xml', headers={'Cache-Control': 'max-age=86400'})


@app.route('/qr.svg')
def qr_svg():
    img = qrcode.make(public_url(), image_factory=qrcode.image.svg.SvgPathImage, border=1)
    buf = io.BytesIO()
    img.save(buf)
    return Response(buf.getvalue(), mimetype='image/svg+xml', headers={'Cache-Control': 'no-store'})


# --------------------------------------------------------------------- sockets
@socketio.on('connect')
def on_connect(auth=None):
    ensure_ticker()


@socketio.on('disconnect')
def on_disconnect(*_args):
    master_sids.discard(request.sid)
    game.disconnect(request.sid)


@socketio.on('time_sync')
def on_time_sync(_data=None):
    return {'server_now': time.time()}


@socketio.on('hello')
def on_hello(data=None):
    join_room('players')
    data = payload(data)
    game.hello(request.sid, data.get('pid'), data.get('token'))


@socketio.on('join')
def on_join(data=None):
    data = payload(data)
    join_room('players')
    reply(game.join(request.sid, data.get('name'), data.get('avatar'), data.get('pid')))


@socketio.on('join_master')
def on_join_master(data=None):
    if not secrets.compare_digest(str(payload(data).get('key', '')), MASTER_KEY):
        socketio.emit('master_denied', {}, to=request.sid)
        return
    master_sids.add(request.sid)
    join_room('masters')
    game.master_join(request.sid)


@socketio.on('join_arena')
def on_join_arena(_data=None):
    join_room('arena')
    game.arena_join(request.sid)


@socketio.on('progress')
def on_progress(data=None):
    data = payload(data)
    game.progress(request.sid, data.get('typed', ''), data.get('backspaces', 0))


@socketio.on('submit')
def on_submit(data=None):
    data = payload(data)
    reply(game.submit(request.sid, data.get('typed', ''), data.get('stats')))


@socketio.on('wager')
def on_wager(data=None):
    reply(game.place_wager(request.sid, payload(data).get('pct')))


@socketio.on('use_powerup')
def on_use_powerup(data=None):
    reply(game.use_powerup(request.sid, payload(data).get('kind')))


@socketio.on('ghost_attack')
def on_ghost_attack(data=None):
    reply(game.ghost_attack(request.sid, payload(data).get('target')))


@socketio.on('paste_attempt')
def on_paste_attempt(_data=None):
    game.flag_paste(request.sid)


@socketio.on('practice_snippet')
def on_practice_snippet(_data=None):
    return game.practice_snippet()


@socketio.on('update_settings')
@master_only
def on_update_settings(data=None):
    reply(game.update_settings(payload(data)))


@socketio.on('start_game')
@master_only
def on_start_game(_data=None):
    reply(game.start_game())


@socketio.on('next_round')
@master_only
def on_next_round(_data=None):
    reply(game.next_round())


@socketio.on('end_round')
@master_only
def on_end_round(_data=None):
    reply(game.end_round())


@socketio.on('reset_game')
@master_only
def on_reset_game(_data=None):
    reply(game.reset())


@socketio.on('kick')
@master_only
def on_kick(data=None):
    reply(game.kick(payload(data).get('pid')))


if __name__ == '__main__':
    port = int(os.getenv('PORT', '5000'))
    base = configured_public_url() or f'http://{lan_ip()}:{port}'
    print('\n  IRON KEYS - The Code Typing Tournament')
    print('  Snippet packs:  ' + ', '.join(f"{p['name']} ({len(p['snippets'])})" for p in game.packs.values()))
    print(f'  Fighters join:  {base}/')
    print(f'  Big screen:     {base}/arena')
    print(f'  Game master:    {base}/master?key={MASTER_KEY}\n')
    socketio.run(app, host='0.0.0.0', port=port, debug=False, use_reloader=False,
                 allow_unsafe_werkzeug=True)
