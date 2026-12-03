// IRON KEYS - player client.
import { sound } from './sound.js';
import {
    $, $$, esc, fmt, clamp, normalize, serverNow, syncClock, roughSync, prefs, applyPrefs, mountSettingsDock, teamOf,
} from './util.js';
import { banner, toast, shake, flash, floatText, sparks, shatter, clearBanners } from './fx.js';
import { Stage } from './stage.js';
import { TypingField } from './typing.js';
import * as scenes from './scenes.js';

applyPrefs();
const stage = new Stage();
mountSettingsDock(sound);
const socket = io();

const LANG_ICONS = {
    python: 'PY', c: 'C', typescript: 'TS', javascript: 'JS', sql: 'SQL', bash: 'SH', yaml: 'YML', dockerfile: '🐳',
    go: 'GO', rust: 'RS', csharp: 'C#', json: '{ }', css: 'CSS', html: '</>',
};
const COMBO_WORDS = { 10: 'GOOD!', 25: 'GREAT!', 50: 'EXCELLENT!', 100: 'INCREDIBLE!', 150: 'SAVAGE!', 200: 'UNSTOPPABLE!' };
const ACC_MIN = 50;

const S = {
    phase: null, me: null, round: null, race: [], board: [], teams: [], teamDefs: [], settings: {}, avatars: [],
    powerupDefs: {}, hall: null, lobby: [],
    avatar: localStorage.getItem('ik_avatar') || null,
    fight: false, submitted: false, timeUp: false, blindHidden: false, cancelCountdown: null,
    combo: 0, errStreak: 0, prevOrder: null, lastOvertake: 0, lastSec: null, nextBeat: 0, lastWorthAt: 0,
    sdSeconds: 0, sdBanner: false, lastProgress: '', lastProgressAt: 0, liveWpm: 0, effectTimers: {},
    revealToken: 0, overTimer: null, practiceStart: null,
};

// ---------------------------------------------------------------- screens
const SCREENS = ['join', 'lobby', 'game', 'wager', 'results', 'over'];

function show(name) {
    for (const s of SCREENS) $(`#screen-${s}`).classList.toggle('hidden', s !== name);
    document.body.dataset.screen = name;
    if (name !== 'game') {
        stage.setPanic(0);
        document.body.classList.remove('glitch', 'panic-max');
        sound.music.stop();
    }
}

function current() {
    return document.body.dataset.screen;
}

// ---------------------------------------------------------------- connection
socket.on('connect', () => {
    $('#conn-banner').classList.add('hidden');
    syncClock(socket);
    socket.emit('hello', { pid: localStorage.getItem('ik_pid'), token: localStorage.getItem('ik_token') });
});
socket.on('disconnect', () => $('#conn-banner').classList.remove('hidden'));

socket.on('need_join', (snap) => {
    localStorage.removeItem('ik_pid');
    localStorage.removeItem('ik_token');
    applySnapshot(snap);
    enterJoin();
});

socket.on('welcome', (snap) => {
    applySnapshot(snap);
    if (snap.me) {
        localStorage.setItem('ik_pid', snap.me.pid);
        localStorage.setItem('ik_token', snap.me.token);
        localStorage.setItem('ik_name', snap.me.name);
        localStorage.setItem('ik_avatar', snap.me.avatar);
    }
    route(snap);
});

socket.on('kicked', () => {
    localStorage.removeItem('ik_pid');
    localStorage.removeItem('ik_token');
    S.me = null;
    enterJoin();
    $('#join-error').textContent = 'You were removed by the game master. Join again with a new name.';
});

socket.on('error_msg', ({ message }) => {
    if (current() === 'join') $('#join-error').textContent = message;
    else toast(esc(message), { variant: 'error', icon: '⛔' });
});

function applySnapshot(snap) {
    roughSync(snap.server_now);
    S.phase = snap.phase;
    S.me = snap.me || null;
    S.round = snap.round;
    S.race = snap.race || [];
    S.board = snap.leaderboard || [];
    S.teams = snap.teams || [];
    S.teamDefs = snap.team_defs || [];
    S.settings = snap.settings || {};
    S.avatars = snap.avatars || [];
    S.powerupDefs = snap.powerup_defs || {};
    S.hall = snap.hall;
    S.lobby = snap.lobby || [];
}

function route(snap) {
    switch (snap.phase) {
        case 'countdown':
        case 'playing':
            enterRound(snap.round, { resume: true, typed: snap.me ? snap.me.typed : '', submitted: snap.me && snap.me.submitted });
            break;
        case 'wager':
            enterWager({ round: snap.round, ends_at: snap.wager_ends_at, options: snap.wager_options }, { resume: true });
            break;
        case 'results':
            if (snap.last_results) showResults(snap.last_results, { instant: true });
            else enterLobby();
            break;
        case 'gameover':
            if (snap.final) showGameOver(snap.final, { instant: true });
            else enterLobby();
            break;
        default:
            enterLobby();
    }
}

// ---------------------------------------------------------------- fighter select
function enterJoin() {
    show('join');
    const grid = $('#fighter-grid');
    if (!S.avatar || !S.avatars.includes(S.avatar)) S.avatar = S.avatars[Math.floor(Math.random() * S.avatars.length)] || '🥷';
    grid.innerHTML = S.avatars.map((a) => `<button type="button" class="fighter ${a === S.avatar ? 'selected' : ''}" data-avatar="${esc(a)}">${esc(a)}</button>`).join('');
    $('#preview-avatar').textContent = S.avatar;
    const name = $('#name-input');
    if (!name.value) name.value = localStorage.getItem('ik_name') || '';
    setTimeout(() => name.focus(), 50);
}

$('#fighter-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('.fighter');
    if (!btn) return;
    sound.unlock();
    S.avatar = btn.dataset.avatar;
    $$('.fighter').forEach((f) => f.classList.toggle('selected', f === btn));
    const preview = $('#preview-avatar');
    preview.textContent = S.avatar;
    preview.style.animation = 'none';
    void preview.offsetWidth;
    preview.style.animation = '';
    sound.punch();
});

function join() {
    sound.unlock();
    $('#join-error').textContent = '';
    const name = $('#name-input').value.trim();
    if (!name) {
        $('#join-error').textContent = 'Enter your fighter name!';
        return;
    }
    localStorage.setItem('ik_avatar', S.avatar);
    socket.emit('join', { name, avatar: S.avatar, pid: localStorage.getItem('ik_pid') || undefined });
}
$('#join-btn').addEventListener('click', join);
$('#name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

// ---------------------------------------------------------------- lobby
const practice = new TypingField($('#practice-field'), {
    onKey: (ok) => { sound.key(); if (!ok) sound.error(); },
    onInput: (s) => {
        if (!S.practiceStart && s.typed) S.practiceStart = performance.now();
        const mins = S.practiceStart ? (performance.now() - S.practiceStart) / 60000 : 0;
        const wpm = mins > 0.02 ? s.pos / 5 / mins : 0;
        $('#practice-stats').textContent = `${Math.round(wpm)} WPM · ${s.accuracy.toFixed(0)}% ACCURACY`;
    },
    onComplete: (s) => {
        const mins = (performance.now() - S.practiceStart) / 60000;
        const wpm = Math.round(s.pos / 5 / mins);
        practice.setEnabled(false);
        $('#practice-stats').textContent = `K.O.! ${wpm} WPM · ${s.accuracy.toFixed(0)}% ACCURACY`;
        sound.ko();
        banner('K.O.!', { variant: 'blood', size: 'small', duration: 900 });
        if (s.accuracy >= 80 && wpm > prefs.pb) {
            prefs.pb = wpm;
            toast(`NEW PERSONAL BEST: <b>${wpm} WPM</b>`, { icon: '🏆', variant: 'good' });
        }
        setTimeout(loadPractice, 1600);
    },
    onPaste: () => toast('No pasting in the dojo!', { variant: 'error', icon: '🥋' }),
});

function loadPractice() {
    socket.emit('practice_snippet', {}, (snip) => {
        if (!snip || current() !== 'lobby') return;
        practice.setSnippet({ code: snip.code, answer: snip.code });
        practice.setEnabled(true);
        S.practiceStart = null;
        $('#practice-stats').textContent = `${snip.language.toUpperCase()} · click the code and start typing`;
    });
}
$('#practice-new').addEventListener('click', loadPractice);

function enterLobby() {
    S.revealToken++;
    clearInterval(S.overTimer);
    show('lobby');
    clearBanners();
    renderLobby();
    loadPractice();
}

function renderLobby() {
    $('#lobby-modes').innerHTML = scenes.modeBadges(S.settings);
    $('#lobby-hall').innerHTML = scenes.hallHtml(S.hall);
    const me = S.me;
    $('#lobby-me').innerHTML = me ? `<span class="big">${esc(me.avatar)}</span>${esc(me.name)}` : '';
    const online = S.lobby.filter((p) => p.connected).length;
    $('#lobby-count').textContent = `${online} ready`;
    $('#lobby-fighters').innerHTML = S.lobby.map((p) => `
        <div class="fighter-card ${me && p.pid === me.pid ? 'me' : ''} ${p.connected ? '' : 'offline'}">
            <div class="fc-avatar">${esc(p.avatar)}</div><div class="fc-name">${esc(p.name)}</div>
        </div>`).join('');
}

socket.on('lobby', (d) => {
    S.lobby = d.players;
    if (d.teams) S.teams = d.teams;
    if (current() === 'lobby') renderLobby();
    if (current() === 'game') renderMiniBoard();
});

socket.on('challenger', (d) => {
    if (S.me && d.name === S.me.name) return;
    if (current() === 'lobby') {
        banner('HERE COMES A NEW CHALLENGER!', { sub: `${d.avatar} ${d.name}`, variant: 'blood', size: 'small', duration: 1800, queue: true });
        sound.kick();
    } else if (current() !== 'join') {
        toast(`${esc(d.avatar)} <b>${esc(d.name)}</b> entered the tournament!`, { icon: '⚔️' });
    }
});

socket.on('settings', (d) => {
    S.settings = d.settings;
    if (current() === 'lobby') renderLobby();
});

socket.on('game_started', (d) => {
    S.settings = d.settings;
    S.teams = d.teams || [];
    const myTeam = S.me && S.teams.find((t) => t.members.some((m) => m.name === S.me.name));
    if (myTeam) toast(`You fight for <b style="color:${myTeam.color}">${myTeam.emoji} ${esc(myTeam.name)}</b>`, { icon: '🤝', duration: 5000 });
});

// ---------------------------------------------------------------- fight: typing field
const field = new TypingField($('#typing-field'), {
    onKey: (ok) => {
        sound.key();
        if (ok) {
            S.combo++;
            S.errStreak = 0;
            comboHit();
        } else {
            sound.error();
            if (S.combo >= 10) comboBreak();
            S.combo = 0;
            S.errStreak++;
            shake(0.25 + Math.min(2, S.errStreak * 0.35), 220);
            renderCombo();
        }
    },
    onWord: (len) => {
        const r = field.caretRect();
        const bonus = len * (1 + Math.floor(S.combo / 10));
        floatText(`+${bonus}`, r.left, r.top - 8, bonus >= 20 ? 'big' : 'dmg');
    },
    onInput: (s) => updateLiveHud(s),
    onComplete: () => submit(false),
    onPaste: () => {
        toast('Pasting is disabled. Fight with your fingers!', { variant: 'error', icon: '🚫' });
        socket.emit('paste_attempt');
    },
});
field.input.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && field.enabled) sound.key(); });

document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter' && current() === 'game') {
        e.preventDefault();
        submit(false);
    }
});
$('#submit-btn').addEventListener('click', () => submit(false));

function canType() {
    return S.phase === 'playing' && S.fight && S.me && S.me.in_round && !S.me.eliminated && !S.submitted && !S.timeUp;
}

function enterRound(round, { resume = false, typed = '', submitted = false } = {}) {
    S.revealToken++;
    clearInterval(S.overTimer);
    if (S.cancelCountdown) S.cancelCountdown();
    clearBanners();
    S.round = round;
    S.phase = S.phase === 'playing' ? 'playing' : 'countdown';
    Object.assign(S, {
        fight: false, submitted: !!submitted, timeUp: false, blindHidden: false, combo: 0, errStreak: 0,
        prevOrder: null, lastSec: null, sdBanner: !!round.sd_ends_at, liveWpm: 0, lastProgress: typed || '',
    });
    S.sdSeconds = round.sd_ends_at ? Math.max(1, S.settings.sudden_death || 15) : 0;
    clearEffects();
    show('game');

    const title = round.is_final ? 'FINAL ROUND' : `ROUND ${round.no} / ${round.total_rounds}`;
    $('#hud-round').textContent = title;
    $('#hud-value').textContent = fmt(round.value);
    $('#hud-code-name').textContent = `${round.language.toUpperCase()} ${round.type === 'bugfix' ? 'BUG' : 'CODE'}`;
    $('#hud-code-icon').textContent = LANG_ICONS[round.language] || '{ }';
    $('#lang-badge').textContent = round.language.toUpperCase();
    const typeBadge = $('#round-type');
    typeBadge.textContent = round.title || '';
    typeBadge.classList.toggle('hidden', !round.title);
    $('#round-hint').textContent = round.hint || '';
    $('#round-author').textContent = round.author ? `✍️ ${round.author}` : '';
    $('#round-author').classList.toggle('hidden', !round.author);
    if (S.me) {
        $('#hud-me-avatar').textContent = S.me.avatar;
        $('#hud-me-name').textContent = S.me.name;
    }
    $('#fuse').classList.toggle('off', !round.ends_at);
    $('#hud-timer').textContent = round.limit ? Math.ceil(round.limit) : '∞';
    $('#hud-timer').classList.remove('warn', 'crit');
    $('#done-panel').classList.add('hidden');
    $('#code-frame').classList.add('locked');

    field.setSnippet({ code: round.code, answer: round.answer });
    if (typed) field.setValue(typed);
    field.setEnabled(false);
    updateLiveHud(field.stats);
    renderCombo();
    renderMoves();
    renderGhostPanel();
    renderRace();
    renderMiniBoard();
    if (submitted) showDone(null);

    S.cancelCountdown = scenes.runCountdown(round, { sound, bossIntro: !resume, onFight: startFight });
}

function startFight() {
    S.fight = true;
    S.phase = 'playing';
    $('#code-frame').classList.remove('locked');
    if (canType()) {
        field.setEnabled(true);
        field.focus();
        if (prefs.music) sound.music.start();
    }
}

socket.on('round_prepare', (d) => {
    S.phase = 'countdown';
    S.race = d.race || [];
    S.board = d.leaderboard || S.board;
    S.round = d.round;
    if (!S.me) return;
    enterRound(d.round);
});

socket.on('me', (me) => {
    const wasEliminated = S.me && S.me.eliminated;
    S.me = me;
    if (current() === 'game') {
        renderMoves();
        renderGhostPanel();
        if (S.fight && canType() && !field.enabled) {
            field.setEnabled(true);
            $('#code-frame').classList.remove('locked');
        }
    }
    if (current() === 'wager') renderWagerOptions();
    if (me.eliminated && !wasEliminated && current() === 'results') {
        toast('You are KNOCKED OUT. Next rounds you haunt the others as a ghost 👻', { icon: '💀', duration: 6000 });
    }
});

function submit(auto) {
    if (S.submitted || !S.me || !S.me.in_round || S.me.eliminated || S.phase !== 'playing' || !S.fight) return;
    const typed = field.value;
    if (!auto && !field.stats.complete) {
        const n = normalize(typed).length;
        const total = normalize(S.round.answer).length;
        if (n === 0 && !confirm('🙄 Really? You didn\'t type a single character and you want to finish? Fine, enjoy your zero points. Continue with this embarrassment?')) return;
        if (n > 0 && n < total * 0.2 && !confirm(`😂 You typed ${n} characters when you needed ${total}. That's like bringing a spoon to a sword fight. Sure you want to humiliate yourself?`)) return;
    }
    S.submitted = true;
    field.setEnabled(false);
    sound.music.stop();
    socket.emit('submit', { typed, stats: { backspaces: field.backspaces, ...field.rhythm() } });
}

socket.on('submitted', (d) => {
    S.submitted = true;
    field.setEnabled(false);
    const perfect = d.accuracy === 100;
    if (perfect) {
        banner('PERFECT!', { variant: 'gold', size: 'xl', duration: 1500 });
        sound.announce('Perfect!');
        sound.jackpot();
    } else {
        banner('K.O.!', { variant: 'blood', size: 'xxl', duration: 1300 });
        sound.announce('K.O.!');
    }
    sound.ko();
    flash('#fff', 0.5);
    shake(2.5, 500);
    if (d.accuracy >= 80 && d.wpm > prefs.pb) {
        prefs.pb = d.wpm;
        setTimeout(() => toast(`NEW PERSONAL BEST: <b>${Math.round(d.wpm)} WPM</b>`, { icon: '🏆', variant: 'good' }), 900);
    }
    showDone(d);
});

function showDone(d) {
    const panel = $('#done-panel');
    panel.classList.remove('hidden');
    panel.innerHTML = d ? `
        <div class="done-title ${d.accuracy === 100 ? 'gold-title' : 'blood-title'}">${d.accuracy === 100 ? 'PERFECT' : 'K.O.'}</div>
        <div class="done-stats">
            <div>#${d.order}<small>FINISHED</small></div>
            <div>${Number(d.accuracy).toFixed(1)}%<small>ACCURACY</small></div>
            <div>${Math.round(d.wpm)}<small>WPM</small></div>
            <div>${d.elapsed}s<small>TIME</small></div>
        </div>
        <div class="done-wait blink">WAITING FOR THE OTHER FIGHTERS…</div>` : '<div class="done-wait blink">SUBMITTED · WAITING FOR THE OTHER FIGHTERS…</div>';
}

// ---------------------------------------------------------------- combo / HUD
function comboHit() {
    renderCombo();
    const word = COMBO_WORDS[S.combo];
    if (word) {
        const w = $('#combo-word');
        w.textContent = word;
        w.classList.remove('pop');
        void w.offsetWidth;
        w.classList.add('pop');
        sound.punch();
        const r = field.caretRect();
        sparks(r.left, r.top + 8, { count: 14 });
        if (S.combo >= 50) sound.announce(word.replace('!', ''));
        if (S.combo >= 100) shake(1, 250);
    }
}

function renderCombo() {
    const el = $('#combo');
    el.classList.toggle('on', S.combo >= 5);
    const count = $('#combo-count');
    count.textContent = S.combo;
    count.classList.remove('pop');
    void count.offsetWidth;
    count.classList.add('pop');
    if (S.combo < 5) $('#combo-word').textContent = '';
}

function comboBreak() {
    const r = $('#combo').getBoundingClientRect();
    shatter(r.left + r.width / 2, r.top + r.height / 3);
    sound.shatter();
    const w = $('#combo-word');
    w.textContent = 'COMBO BROKEN';
    w.classList.remove('pop');
    void w.offsetWidth;
    w.classList.add('pop');
}

function setHp(fillId, damageId, wrapId, pct) {
    const p = `${clamp(pct, 0, 100).toFixed(1)}%`;
    $(fillId).style.width = p;
    $(damageId).style.width = p;
    $(wrapId).classList.toggle('low', pct < 30);
}

function updateLiveHud(s) {
    setHp('#hp-me', '#hp-me-damage', '#hp-me-wrap', s.accuracy);
    $('#hud-acc').textContent = `${Math.round(s.accuracy)}%`;
    setHp('#hp-code', '#hp-code-damage', '#hp-code-wrap', (1 - s.progress) * 100);
    const total = normalize(S.round ? S.round.answer : '').length;
    $('#hud-left').textContent = Math.max(0, total - s.pos);
}

function mountGauge() {
    const ticks = Array.from({ length: 11 }, (_, i) => {
        const a = (-120 + i * 24) * (Math.PI / 180);
        const x1 = 90 + Math.sin(a) * 66;
        const y1 = 90 - Math.cos(a) * 66;
        const x2 = 90 + Math.sin(a) * (i % 2 ? 72 : 76);
        const y2 = 90 - Math.cos(a) * (i % 2 ? 72 : 76);
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#cfe0ff" stroke-width="${i % 2 ? 1 : 2}"/>`;
    }).join('');
    $('#gauge').innerHTML = `
        <svg viewBox="0 0 180 130" aria-label="Words per minute">
            <defs><linearGradient id="gface" x1="0" x2="1"><stop offset="0" stop-color="#2aa7ff"/><stop offset="0.6" stop-color="#ffcc00"/><stop offset="1" stop-color="#ff2a2a"/></linearGradient></defs>
            <path class="gauge-face" d="M 26 127 A 80 80 0 1 1 154 127" fill="none" stroke="url(#gface)" stroke-width="7" stroke-linecap="round" transform="translate(0,-22)"/>
            ${ticks}
            <line id="gauge-pb" x1="90" y1="90" x2="90" y2="14" stroke="#ff2a2a" stroke-width="2" stroke-dasharray="3 3" opacity="0.8"/>
            <g class="needle" id="gauge-needle"><line x1="90" y1="90" x2="90" y2="22" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="90" cy="90" r="7" fill="#ff8a00" stroke="#000"/></g>
            <text x="90" y="118" text-anchor="middle" class="gauge-value" id="gauge-value">0</text>
            <text x="90" y="129" text-anchor="middle" class="gauge-label">WPM</text>
        </svg>`;
}
mountGauge();
const GAUGE_MAX = 150;

function updateGauge(wpm) {
    const angle = -120 + clamp(wpm / GAUGE_MAX) * 240;
    $('#gauge-needle').style.transform = `rotate(${angle}deg)`;
    $('#gauge-value').textContent = Math.round(wpm);
    const pb = prefs.pb;
    $('#gauge-pb').setAttribute('transform', `rotate(${-120 + clamp(pb / GAUGE_MAX) * 240} 90 90)`);
    $('#gauge-pb').style.display = pb ? '' : 'none';
    $('#gauge').classList.toggle('redline', pb > 0 && wpm > pb);
}

// ---------------------------------------------------------------- race
function renderRace() {
    const me = S.me ? S.me.pid : null;
    const ghostMode = !!(S.me && S.me.eliminated && S.me.ghost_ready && S.phase === 'playing');
    scenes.renderRace($('#race'), S.race, { meId: me, teamDefs: S.teamDefs, max: ghostMode ? 0 : 6, clickable: ghostMode });
    const order = scenes.raceOrder(S.race);
    const myIdx = order.findIndex((l) => l.pid === me);
    $('#hud-pos').textContent = myIdx >= 0 ? `${myIdx + 1}/${order.length}` : '-';

    if (canType() && myIdx >= 0 && S.prevOrder) {
        const prevMe = S.prevOrder.indexOf(me);
        const passer = order.slice(0, myIdx).find((l) => S.prevOrder.indexOf(l.pid) > prevMe);
        if (passer && performance.now() - S.lastOvertake > 2500) {
            S.lastOvertake = performance.now();
            toast(`${esc(passer.avatar)} <b>${esc(passer.name)}</b> JUST OVERTOOK YOU!`, { icon: '🏎️', variant: 'error', duration: 2200 });
            sound.whoosh();
        }
    }
    S.prevOrder = order.map((l) => l.pid);
    $('#chip-last').classList.toggle('hidden', !(canType() && order.length >= 3 && myIdx === order.length - 1));

    const myPos = field.stats.pos;
    const leader = order.find((l) => l.pid !== me && !l.done && l.pos > myPos);
    field.setMarker(leader && S.fight ? leader.pos : null, leader ? `👻 ${leader.name}` : '');
}

socket.on('race', (d) => {
    S.race = d.race;
    if (current() === 'game') renderRace();
});

$('#race').addEventListener('click', (e) => {
    const lane = e.target.closest('.lane');
    if (!lane || !$('#race').classList.contains('clickable')) return;
    const target = S.race.find((l) => l.pid === lane.dataset.pid);
    if (!target || target.done || (S.me && target.pid === S.me.pid)) return;
    socket.emit('ghost_attack', { target: target.pid });
    sound.powerup();
});

function renderMiniBoard() {
    const me = S.me ? S.me.pid : null;
    scenes.renderLeaderboard($('#mini-board'), S.board, { meId: me, teamDefs: S.teamDefs, limit: 10 });
    $('#mini-teams').innerHTML = scenes.teamsHtml(S.teams);
}

function renderGhostPanel() {
    const panel = $('#ghost-panel');
    const ghost = S.me && S.me.eliminated;
    panel.classList.toggle('hidden', !ghost);
    $('#submit-btn').classList.toggle('hidden', !!ghost);
    if (ghost) {
        panel.innerHTML = S.me.ghost_ready
            ? '<b>👻 YOU ARE A GHOST</b><br>Click a fighter on the race track to HAUNT them (once per round).'
            : '<b>👻 YOU ARE A GHOST</b><br>Haunt used. Wait for the next round to strike again.';
    }
    renderRace();
}

// ---------------------------------------------------------------- special moves (power-ups)
function renderMoves() {
    const wrap = $('#moves');
    if (!S.settings.powerups || !S.me || S.me.eliminated) {
        wrap.innerHTML = '';
        return;
    }
    const slots = [...S.me.powerups];
    while (slots.length < 3) slots.push(null);
    wrap.innerHTML = slots.map((kind) => {
        if (!kind) return '<button type="button" class="move-slot empty" disabled><span class="move-icon">·</span><span class="move-name">EMPTY<small>win a round</small></span></button>';
        const def = S.powerupDefs[kind] || { icon: '?', name: kind };
        const passive = kind === 'guard';
        return `<button type="button" class="move-slot ${passive ? 'passive' : ''}" data-kind="${esc(kind)}" ${passive ? 'disabled' : ''} title="${esc(def.desc || '')}">
            <span class="move-icon">${def.icon}</span><span class="move-name">${esc(def.name)}<small>${passive ? 'passive' : 'click to use'}</small></span></button>`;
    }).join('');
}

$('#moves').addEventListener('click', (e) => {
    const btn = e.target.closest('.move-slot');
    if (!btn || btn.disabled || !btn.dataset.kind) return;
    socket.emit('use_powerup', { kind: btn.dataset.kind });
    sound.powerup();
    field.focus();
});

socket.on('powerup_hit', (d) => {
    sound.hit();
    shake(1.8, 450);
    banner(`${d.icon} ${d.name}!`, { sub: `FROM ${d.from}`, variant: d.kind === 'freeze' ? 'ice' : 'blood', size: 'small', duration: 1200 });
    applyEffect(d.kind, d.duration);
});

function applyEffect(kind, seconds) {
    const frame = $('#code-frame');
    frame.classList.add(`fx-${kind}`);
    if (kind === 'freeze') field.setFrozen(true);
    clearTimeout(S.effectTimers[kind]);
    S.effectTimers[kind] = setTimeout(() => {
        frame.classList.remove(`fx-${kind}`);
        if (kind === 'freeze') field.setFrozen(false);
        field.focus();
    }, seconds * 1000);
}

function clearEffects() {
    for (const kind of Object.keys(S.effectTimers)) clearTimeout(S.effectTimers[kind]);
    S.effectTimers = {};
    $('#code-frame').classList.remove('fx-smoke', 'fx-mirror', 'fx-freeze', 'fx-haunt');
    field.setFrozen(false);
}

socket.on('powerup_event', (d) => {
    const mine = S.me && (d.from === S.me.name || d.to === S.me.name);
    if (d.blocked) {
        toast(`🛡️ <b>${esc(d.to)}</b> BLOCKED ${esc(d.from)}'s ${esc(d.name)}!`, { icon: d.icon, variant: 'attack' });
        if (mine) sound.block();
    } else {
        toast(`${esc(d.from_avatar)} <b>${esc(d.from)}</b> hit ${esc(d.to_avatar)} <b>${esc(d.to)}</b> with ${esc(d.name)}`, { icon: d.icon, variant: 'attack' });
    }
});

// ---------------------------------------------------------------- finishers & sudden death
socket.on('player_finished', (d) => {
    if (S.me && d.pid === S.me.pid) return;
    if (d.order === 1) {
        banner(`${d.name} FINISHED FIRST!`, { sub: d.perfect ? 'PERFECT!' : 'HURRY UP!', variant: 'blood', size: 'small', duration: 1600 });
        sound.siren();
        shake(1.2, 350);
    } else {
        toast(`🏁 #${d.order} ${esc(d.avatar)} <b>${esc(d.name)}</b> finished${d.perfect ? ' <b>PERFECT!</b>' : ''}`, { duration: 2200 });
    }
});

socket.on('sudden_death', (d) => {
    if (!S.round) return;
    S.round.sd_ends_at = d.ends_at;
    S.sdSeconds = d.seconds;
    if (S.me && d.by === S.me.name) return;
    banner('SUDDEN DEATH', { sub: `${d.seconds} SECONDS LEFT FOR EVERYONE!`, variant: 'blood', size: 'xl', duration: 1800 });
    sound.announce('Sudden death!');
    flash('#ff0000', 0.35);
    shake(2.2, 500);
});

function timeUp() {
    S.timeUp = true;
    field.setEnabled(false);
    banner('TIME UP!', { variant: 'blood', size: 'xl', duration: 1500 });
    sound.announce('Time up!');
    sound.explosion();
    flash('#fff', 0.7);
    shake(3, 600);
    S.submitted = false;
    S.timeUp = true;
    const typed = field.value;
    S.submitted = true;
    sound.music.stop();
    socket.emit('submit', { typed, stats: { backspaces: field.backspaces, ...field.rhythm() } });
}

// ---------------------------------------------------------------- the frame loop (timer, panic, heartbeat)
function deadlineMs(round) {
    const times = [round.ends_at, round.sd_ends_at].filter(Boolean);
    return times.length ? Math.min(...times) * 1000 : null;
}

function frame() {
    requestAnimationFrame(frame);
    if (current() === 'wager') return tickWager();
    if (current() !== 'game' || !S.round) return;
    const now = serverNow();
    const round = S.round;
    const start = round.starts_at * 1000;
    const deadline = deadlineMs(round);
    // The round clock only runs from FIGHT (starts_at); during 3-2-1 the full time is left.
    const remaining = deadline ? (deadline - Math.max(now, start)) / 1000 : null;

    const timer = $('#hud-timer');
    if (remaining === null) {
        timer.textContent = '∞';
    } else if (!S.fight) {
        timer.textContent = Math.ceil(round.limit);
        timer.classList.remove('warn', 'crit');
        $('#fuse-rope').style.width = '100%';
    } else {
        const sec = Math.max(0, Math.ceil(remaining));
        if (sec !== S.lastSec) {
            S.lastSec = sec;
            timer.textContent = sec;
            timer.classList.toggle('warn', sec <= 30 && sec > 10);
            timer.classList.toggle('crit', sec <= 10);
            if (S.fight && sec <= 10 && sec > 0 && canType()) sound.tick(sec <= 5);
        }
        const sdActive = round.sd_ends_at && (!round.ends_at || round.sd_ends_at <= round.ends_at);
        const total = sdActive ? S.sdSeconds : (round.limit || 1);
        const frac = clamp(remaining / total);
        $('#fuse-rope').style.width = `${(S.fight ? frac : 1) * 100}%`;
    }

    // Panic: builds over the round, spikes in sudden death, rises as others finish.
    let panic = 0;
    if (S.fight) {
        if (round.limit) panic = clamp(((now - start) / (round.limit * 1000) - 0.3) / 0.7);
        if (round.sd_ends_at && remaining !== null) panic = Math.max(panic, 0.7 + 0.3 * (1 - clamp(remaining / Math.max(1, S.sdSeconds))));
        const done = S.race.filter((l) => l.done).length;
        if (S.race.length) panic = Math.max(panic, 0.55 * (done / S.race.length));
        if (!$('#chip-last').classList.contains('hidden')) panic += 0.12;
        if (S.submitted || !canType()) panic *= 0.35;
    }
    panic = clamp(panic);
    stage.setPanic(panic);
    document.body.classList.toggle('glitch', S.fight && remaining !== null && remaining <= 10 && remaining > 0 && canType());
    document.body.classList.toggle('panic-max', panic > 0.85);
    if (S.fight && panic > 0.35 && now >= S.nextBeat && canType()) {
        sound.heartbeat(panic);
        S.nextBeat = now + 60000 / stage.bpm;
    }

    if (S.fight && round.blind_hide_at && now >= round.blind_hide_at * 1000 && !S.blindHidden) {
        S.blindHidden = true;
        field.setBlind(true);
        banner('LIGHTS OUT!', { sub: 'TYPE FROM MEMORY', variant: 'ice', size: 'small', duration: 1400 });
        sound.thunder();
    }

    if (remaining !== null && remaining <= 0 && canType()) timeUp();

    if (now - S.lastWorthAt > 100) {
        S.lastWorthAt = now;
        const s = field.stats;
        const mins = S.fight ? Math.max(0.01, (now - start) / 60000) : 0;
        const wpm = mins ? s.pos / 5 / mins : 0;
        S.liveWpm = S.liveWpm * 0.7 + wpm * 0.3;
        updateGauge(S.liveWpm);
        sound.music.setTempo(110 + panic * 80);
        if (!S.fight) {
            $('#hud-worth').textContent = fmt(round.value);
        } else if (!S.submitted) {
            const order = scenes.raceOrder(S.race);
            const pos = Math.max(1, order.findIndex((l) => S.me && l.pid === S.me.pid) + 1);
            const accMult = s.accuracy < ACC_MIN ? 0 : (s.accuracy / 100) ** 4;
            const rankMult = Math.max(0.1, 0.7 ** (pos - 1));
            const elapsed = S.fight ? (now - start) / 1000 : 0;
            const timeMult = round.limit ? Math.max(0.5, 1 - 0.5 * Math.min(1, elapsed / round.limit)) : 1;
            $('#hud-worth').textContent = fmt(round.value * accMult * rankMult * timeMult);
        }
        if (canType() && field.value !== S.lastProgress && now - S.lastProgressAt > 250) {
            S.lastProgress = field.value;
            S.lastProgressAt = now;
            socket.emit('progress', { typed: field.value, backspaces: field.backspaces });
        }
    }
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- double or nothing
socket.on('wager_open', (d) => {
    S.phase = 'wager';
    S.round = d.round;
    if (!S.me) return;
    enterWager(d);
});

function enterWager(d, { resume = false } = {}) {
    S.revealToken++;
    S.wagerEndsAt = d.ends_at;
    S.wagerOptions = d.options || [0, 25, 50, 100];
    show('wager');
    $('#wager-feed').innerHTML = '';
    const [a, b] = S.board;
    scenes.renderVs($('#wager-vs'), a, b, { label: 'THE FINAL SHOWDOWN' });
    renderWagerOptions();
    if (!resume && d.round) {
        scenes.playBossIntro(d.round, sound);
        setTimeout(() => sound.announce('Double or nothing'), 4200);
    }
}

function renderWagerOptions() {
    const me = S.me;
    const score = me ? me.score : 0;
    const canBet = me && me.in_round && score > 0;
    const chosen = me && me.wager ? me.wager.pct : null;
    $('#wager-options').innerHTML = S.wagerOptions.map((pct) => `
        <button type="button" class="wager-opt ${pct === 100 ? 'all-in' : ''} ${chosen === pct ? 'selected' : ''}" data-pct="${pct}" ${canBet ? '' : 'disabled'}>
            <b>${pct}%</b><small>${fmt(Math.floor((score * pct) / 100))} PTS</small><em>${pct === 0 ? 'PLAY IT SAFE' : pct === 100 ? 'ALL IN!' : 'RISK IT'}</em>
        </button>`).join('');
    $('#wager-status').textContent = !canBet
        ? 'YOU HAVE NOTHING TO BET · WATCH THE OTHERS SWEAT'
        : chosen === null ? 'PLACE YOUR BET!' : `LOCKED IN: ${chosen}% (${fmt(me.wager.stake)} PTS)`;
}

$('#wager-options').addEventListener('click', (e) => {
    const btn = e.target.closest('.wager-opt');
    if (!btn || btn.disabled) return;
    socket.emit('wager', { pct: Number(btn.dataset.pct) });
    sound.coin();
    if (btn.dataset.pct === '100') {
        banner('ALL IN!', { variant: 'blood', size: 'small', duration: 1000 });
        shake(1.5, 300);
    }
});

socket.on('wager_placed', (d) => {
    const feed = $('#wager-feed');
    const item = document.createElement('div');
    item.className = 'feed-item';
    item.innerHTML = `${esc(d.avatar)} <b>${esc(d.name)}</b> bets ${d.pct === 100 ? '<b style="color:#ff5a5a">EVERYTHING</b>' : `${d.pct}%`}`;
    feed.prepend(item);
    sound.coin();
});

function tickWager() {
    if (!S.wagerEndsAt) return;
    const left = clamp((S.wagerEndsAt * 1000 - serverNow()) / 15000);
    $('#wager-timer-fill').style.width = `${left * 100}%`;
}

// ---------------------------------------------------------------- round results
socket.on('round_results', (d) => {
    S.phase = 'results';
    S.board = d.leaderboard;
    S.teams = d.teams || [];
    if (!S.me) return;
    if (S.cancelCountdown) S.cancelCountdown();
    field.setEnabled(false);
    sound.music.stop();
    setTimeout(() => showResults(d), S.timeUp ? 1400 : 600);
});

async function showResults(d, { instant = false } = {}) {
    const token = ++S.revealToken;
    clearEffects();
    show('results');
    const me = S.me ? S.me.pid : null;
    $('#results-title').textContent = d.is_final ? 'FINAL ROUND RESULTS' : `ROUND ${d.round} RESULTS`;
    $('#results-value').textContent = `${d.title ? `${d.title} · ` : ''}${fmt(d.value)} PTS ON THE LINE${d.author ? ` · CODE BY ${d.author.toUpperCase()}` : ''}`;
    $('#results-breakdown').innerHTML = '';
    $('#results-board').innerHTML = '';
    $('#results-teams').innerHTML = '';
    $('#results-footer').innerHTML = '';

    await scenes.revealResults($('#results-list'), d, { meId: me, teamDefs: S.teamDefs, sound, instant, isCancelled: () => token !== S.revealToken });
    if (token !== S.revealToken) return;

    const mine = d.results.find((r) => r.pid === me);
    $('#results-breakdown').innerHTML = scenes.breakdownHtml(mine);
    scenes.renderLeaderboard($('#results-board'), d.leaderboard, { meId: me, teamDefs: S.teamDefs, flip: !instant });
    $('#results-teams').innerHTML = scenes.teamsHtml(d.teams);

    if (!instant && mine) {
        if (mine.rank === 1) {
            banner('YOU WIN!', { variant: 'gold', size: 'xl', duration: 1600 });
            sound.announce('You win!');
        } else if (mine.eliminated) {
            banner('KNOCKED OUT', { variant: 'blood', size: 'xl', duration: 1600 });
        } else if (mine.wager) {
            banner(mine.wager.success ? 'DOUBLE!' : 'BUSTED!', { variant: mine.wager.success ? 'gold' : 'blood', size: 'xl', duration: 1500 });
        }
    }

    const notes = [];
    if (d.powerup) notes.push(`<div class="note">${esc(d.powerup.avatar)} <b>${esc(d.powerup.to)}</b> earned the special move ${d.powerup.icon} <b>${esc(d.powerup.name)}</b></div>`);
    for (const e of d.eliminated || []) notes.push(`<div class="note">💀 ${esc(e.avatar)} <b>${esc(e.name)}</b> is KNOCKED OUT and becomes a ghost</div>`);
    const next = d.is_final ? '<div class="next fire-title">FINAL RESULTS INCOMING…</div>'
        : `<div class="next gold-title">NEXT ROUND WORTH ${fmt(d.next_value)} PTS</div>`;
    $('#results-footer').innerHTML = `${notes.join('')}${next}<div class="waiting blink">WAITING FOR THE GAME MASTER</div>`;
}

// ---------------------------------------------------------------- game over
socket.on('game_over', (d) => {
    S.phase = 'gameover';
    if (!S.me) return;
    showGameOver(d);
});

function showGameOver(final, { instant = false } = {}) {
    ++S.revealToken;
    show('over');
    clearInterval(S.overTimer);
    const board = final.leaderboard;
    const me = S.me ? S.me.pid : null;
    scenes.renderPodium($('#over-podium'), board);
    $('#over-awards').innerHTML = scenes.awardsHtml(final.awards);
    scenes.renderLeaderboard($('#over-board'), board, { meId: me, teamDefs: S.teamDefs });
    $('#over-teams-top').innerHTML = scenes.teamsHtml(final.teams);
    $('#over-hall').innerHTML = scenes.hallHtml(final.hall);
    const myIdx = board.findIndex((e) => e.pid === me);
    $('#over-title').textContent = myIdx === 0 ? 'CHAMPION!' : 'GAME OVER';
    $('#over-continue').classList.add('hidden');
    $('#over-continue').innerHTML = 'CONTINUE? <b id="over-continue-n">9</b>';
    if (instant || !board.length) return;
    banner(myIdx === 0 ? 'YOU ARE THE CHAMPION' : `${board[0].name} WINS`, { variant: 'gold', size: 'small', duration: 2500 });
    scenes.celebrate(sound, board[0].name);
    if (myIdx > 2) {
        // The classic arcade guilt trip.
        let n = 9;
        $('#over-continue').classList.remove('hidden');
        $('#over-continue-n').textContent = n;
        S.overTimer = setInterval(() => {
            n -= 1;
            $('#over-continue-n').textContent = n;
            sound.tick(n <= 3);
            if (n <= 0) {
                clearInterval(S.overTimer);
                $('#over-continue').innerHTML = 'GAME OVER · INSERT COIN';
            }
        }, 1000);
    }
}

document.addEventListener('ik:prefs', () => {
    applyPrefs();
    if (prefs.music && canType()) sound.music.start();
});
