// IRON KEYS - big screen for the projector. Read-only spectator of everything.
import { sound } from './sound.js';
import { $, esc, fmt, clamp, serverNow, syncClock, roughSync, prefs, applyPrefs, mountSettingsDock } from './util.js';
import { banner, shake, flash, clearBanners } from './fx.js';
import { Stage } from './stage.js';
import * as scenes from './scenes.js';

prefs.musicDefault = true;
applyPrefs();
const stage = new Stage();
mountSettingsDock(sound);
const socket = io();

const A = {
    phase: 'lobby', round: null, race: [], board: [], teams: [], teamDefs: [], settings: {}, lobby: [], hall: null,
    cancelCountdown: null, fight: false, lastSec: null, nextBeat: 0, sdSeconds: 0, blindHidden: false, revealToken: 0,
    wagerEndsAt: null, bets: new Map(), lastWorthAt: 0,
};
const SCREENS = ['lobby', 'fight', 'wager', 'results', 'over'];

function show(name) {
    for (const s of SCREENS) $(`#a-${s}`).classList.toggle('hidden', s !== name);
    document.body.dataset.screen = name;
    if (name !== 'fight') {
        stage.setPanic(0);
        document.body.classList.remove('glitch', 'panic-max');
        sound.music.stop();
    }
}

$('#sound-gate-btn').addEventListener('click', () => {
    sound.unlock();
    $('#sound-gate').remove();
    sound.kick();
    if (A.phase === 'playing' && prefs.music) sound.music.start();
});

socket.on('connect', () => {
    $('#conn-banner').classList.add('hidden');
    syncClock(socket);
    socket.emit('join_arena');
});
socket.on('disconnect', () => $('#conn-banner').classList.remove('hidden'));

socket.on('arena_state', (snap) => {
    roughSync(snap.server_now);
    Object.assign(A, {
        phase: snap.phase, round: snap.round, race: snap.race || [], board: snap.leaderboard || [], teams: snap.teams || [],
        teamDefs: snap.team_defs || [], settings: snap.settings || {}, lobby: snap.lobby || [], hall: snap.hall,
    });
    $('#a-url').textContent = snap.join_url || location.origin;
    switch (snap.phase) {
        case 'countdown':
        case 'playing':
            enterRound(snap.round, true);
            break;
        case 'wager':
            enterWager({ round: snap.round, ends_at: snap.wager_ends_at }, true);
            break;
        case 'results':
            if (snap.last_results) showResults(snap.last_results, true);
            else enterLobby();
            break;
        case 'gameover':
            if (snap.final) showOver(snap.final, true);
            else enterLobby();
            break;
        default:
            enterLobby();
    }
});

// ---------------------------------------------------------------- lobby
function enterLobby() {
    A.revealToken++;
    show('lobby');
    renderLobby();
}

function renderLobby() {
    $('#a-modes').innerHTML = scenes.modeBadges(A.settings);
    $('#a-hall').innerHTML = scenes.hallHtml(A.hall);
    $('#a-count').textContent = `${A.lobby.filter((p) => p.connected).length} ready`;
    $('#a-fighters').innerHTML = A.lobby.map((p) => `
        <div class="fighter-card ${p.connected ? '' : 'offline'}"><div class="fc-avatar">${esc(p.avatar)}</div><div class="fc-name">${esc(p.name)}</div></div>`).join('');
}

socket.on('lobby', (d) => {
    A.lobby = d.players;
    if (d.teams) A.teams = d.teams;
    if (document.body.dataset.screen === 'lobby') renderLobby();
});

socket.on('challenger', (d) => {
    if (document.body.dataset.screen === 'lobby') {
        banner('HERE COMES A NEW CHALLENGER!', { sub: `${d.avatar} ${d.name}`, variant: 'blood', size: 'small', duration: 1800, queue: true });
        sound.kick();
    } else {
        feed(`${esc(d.avatar)} <b>${esc(d.name)}</b> entered the tournament`);
    }
});

socket.on('settings', (d) => {
    A.settings = d.settings;
    if (document.body.dataset.screen === 'lobby') renderLobby();
});

socket.on('game_started', (d) => {
    A.settings = d.settings;
    A.teams = d.teams || [];
    $('#a-feed').innerHTML = '';
});

// ---------------------------------------------------------------- fight
function enterRound(round, resume = false) {
    A.revealToken++;
    if (A.cancelCountdown) A.cancelCountdown();
    clearBanners();
    A.round = round;
    A.fight = false;
    A.lastSec = null;
    A.blindHidden = false;
    A.sdSeconds = round.sd_ends_at ? A.settings.sudden_death || 15 : 0;
    show('fight');
    $('#a-round').textContent = round.is_final ? 'FINAL ROUND' : `ROUND ${round.no} / ${round.total_rounds}`;
    $('#a-lang').textContent = round.language.toUpperCase();
    $('#a-type').textContent = round.title || '';
    $('#a-type').classList.toggle('hidden', !round.title);
    $('#a-hint').textContent = round.hint || '';
    $('#a-author').textContent = round.author ? `✍️ ${round.author}` : '';
    $('#a-author').classList.toggle('hidden', !round.author);
    $('#a-fuse').classList.toggle('off', !round.ends_at);
    $('#a-timer').textContent = round.limit ? Math.ceil(round.limit) : '∞';
    $('#a-timer').classList.remove('warn', 'crit');
    const code = $('#a-code');
    code.textContent = round.code;
    code.classList.add('locked');
    code.classList.remove('blind');
    renderRace();
    renderBoard();
    if (round.boss_intro && !resume) {
        const [a, b] = A.board;
        if (a && b && a.score > 0) setTimeout(() => showVsBanner(a, b), 0);
    }
    A.cancelCountdown = scenes.runCountdown(round, {
        sound, bossIntro: !resume,
        onFight: () => {
            A.fight = true;
            A.phase = 'playing';
            code.classList.remove('locked');
            if (prefs.music && !$('#sound-gate')) sound.music.start();
        },
    });
}

function showVsBanner(a, b) {
    const el = document.createElement('div');
    el.className = 'boss-intro';
    el.style.justifyContent = 'center';
    document.body.appendChild(el);
    scenes.renderVs(el, a, b, { label: 'THE TITLE IS ON THE LINE' });
    setTimeout(() => el.classList.add('out'), 3600);
    setTimeout(() => el.remove(), 4000);
}

socket.on('round_prepare', (d) => {
    A.phase = 'countdown';
    A.race = d.race || [];
    A.board = d.leaderboard || A.board;
    enterRound(d.round);
});

function renderRace() {
    const lanes = Math.max(1, A.race.length);
    const h = Math.max(24, Math.min(58, (innerHeight * 0.5) / lanes));
    $('#a-race').style.setProperty('--lane-h', `${h}px`);
    scenes.renderRace($('#a-race'), A.race, { teamDefs: A.teamDefs });
}

function renderBoard() {
    scenes.renderLeaderboard($('#a-board'), A.board, { teamDefs: A.teamDefs, limit: 10 });
    $('#a-teams').innerHTML = scenes.teamsHtml(A.teams);
}

socket.on('race', (d) => {
    A.race = d.race;
    if (document.body.dataset.screen === 'fight') renderRace();
});

function feed(html, cls = '') {
    const list = $('#a-feed');
    const item = document.createElement('div');
    item.className = `feed-item ${cls}`;
    item.innerHTML = html;
    list.prepend(item);
    while (list.children.length > 12) list.lastChild.remove();
}

socket.on('player_finished', (d) => {
    if (d.order === 1) {
        banner(`${d.name} FINISHED FIRST!`, { sub: d.perfect ? 'PERFECT!' : 'K.O.!', variant: 'blood', size: 'small', duration: 1800 });
        sound.siren();
        shake(1.5, 400);
    } else {
        sound.punch();
    }
    feed(`🏁 #${d.order} ${esc(d.avatar)} <b>${esc(d.name)}</b>${d.perfect ? ' <b>PERFECT!</b>' : ''}`, 'finish');
});

socket.on('sudden_death', (d) => {
    if (!A.round) return;
    A.round.sd_ends_at = d.ends_at;
    A.sdSeconds = d.seconds;
    banner('SUDDEN DEATH', { sub: `${d.seconds} SECONDS LEFT FOR EVERYONE!`, variant: 'blood', size: 'xl', duration: 1800 });
    sound.announce('Sudden death!');
    flash('#ff0000', 0.35);
    shake(2.2, 500);
    feed(`⏱️ <b>SUDDEN DEATH</b> triggered by ${esc(d.avatar)} ${esc(d.by)}`, 'danger');
});

socket.on('powerup_event', (d) => {
    if (d.blocked) {
        feed(`🛡️ <b>${esc(d.to)}</b> blocked ${esc(d.from)}'s ${esc(d.name)}`, 'attack');
        sound.block();
    } else {
        feed(`${d.icon} ${esc(d.from_avatar)} <b>${esc(d.from)}</b> → ${esc(d.to_avatar)} <b>${esc(d.to)}</b>: ${esc(d.name)}`, 'attack');
        sound.powerup();
    }
});

function deadlineMs(round) {
    const times = [round.ends_at, round.sd_ends_at].filter(Boolean);
    return times.length ? Math.min(...times) * 1000 : null;
}

function frame() {
    requestAnimationFrame(frame);
    const screen = document.body.dataset.screen;
    if (screen === 'wager' && A.wagerEndsAt) {
        $('#a-wager-fill').style.width = `${clamp((A.wagerEndsAt * 1000 - serverNow()) / 15000) * 100}%`;
    }
    if (screen !== 'fight' || !A.round) return;
    const round = A.round;
    const now = serverNow();
    const start = round.starts_at * 1000;
    const deadline = deadlineMs(round);
    // The round clock only runs from FIGHT (starts_at); during 3-2-1 the full time is left.
    const remaining = deadline ? (deadline - Math.max(now, start)) / 1000 : null;
    const timer = $('#a-timer');
    if (remaining === null) {
        timer.textContent = '∞';
    } else if (!A.fight) {
        timer.textContent = Math.ceil(round.limit);
        timer.classList.remove('warn', 'crit');
        $('#a-fuse-rope').style.width = '100%';
    } else {
        const sec = Math.max(0, Math.ceil(remaining));
        if (sec !== A.lastSec) {
            A.lastSec = sec;
            timer.textContent = sec;
            timer.classList.toggle('warn', sec <= 30 && sec > 10);
            timer.classList.toggle('crit', sec <= 10);
            if (A.fight && sec <= 10 && sec > 0) sound.tick(sec <= 5);
            if (A.fight && sec === 0) {
                banner('TIME UP!', { variant: 'blood', size: 'xl', duration: 1500 });
                sound.explosion();
                flash('#fff', 0.6);
                shake(3, 600);
            }
        }
        const sdActive = round.sd_ends_at && (!round.ends_at || round.sd_ends_at <= round.ends_at);
        const total = sdActive ? A.sdSeconds : round.limit || 1;
        $('#a-fuse-rope').style.width = `${(A.fight ? clamp(remaining / total) : 1) * 100}%`;
    }
    let panic = 0;
    if (A.fight) {
        if (round.limit) panic = clamp(((now - start) / (round.limit * 1000) - 0.3) / 0.7);
        if (round.sd_ends_at && remaining !== null) panic = Math.max(panic, 0.7 + 0.3 * (1 - clamp(remaining / Math.max(1, A.sdSeconds))));
        const done = A.race.filter((l) => l.done).length;
        if (A.race.length) panic = Math.max(panic, 0.55 * (done / A.race.length));
        if (A.race.length && done === A.race.length) panic *= 0.3;
    }
    stage.setPanic(panic);
    document.body.classList.toggle('glitch', A.fight && remaining !== null && remaining <= 10 && remaining > 0);
    document.body.classList.toggle('panic-max', panic > 0.85);
    if (A.fight && panic > 0.35 && now >= A.nextBeat) {
        sound.heartbeat(panic);
        A.nextBeat = now + 60000 / stage.bpm;
    }
    if (A.fight && round.blind_hide_at && now >= round.blind_hide_at * 1000 && !A.blindHidden) {
        A.blindHidden = true;
        $('#a-code').classList.add('blind');
        banner('LIGHTS OUT!', { sub: 'THEY TYPE FROM MEMORY', variant: 'ice', size: 'small', duration: 1400 });
        sound.thunder();
    }
    if (now - A.lastWorthAt > 120) {
        A.lastWorthAt = now;
        const elapsed = A.fight ? (now - start) / 1000 : 0;
        const t = round.limit ? Math.max(0.5, 1 - 0.5 * Math.min(1, elapsed / round.limit)) : 1;
        $('#a-worth').textContent = fmt(round.value * t);
        sound.music.setTempo(110 + panic * 80);
    }
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- double or nothing
socket.on('wager_open', (d) => {
    A.phase = 'wager';
    A.round = d.round;
    enterWager(d);
});

function enterWager(d, resume = false) {
    A.revealToken++;
    A.wagerEndsAt = d.ends_at;
    A.bets = new Map();
    show('wager');
    const [a, b] = A.board;
    scenes.renderVs($('#a-vs'), a, b, { label: 'THE FINAL SHOWDOWN' });
    renderBets();
    if (!resume && d.round) {
        scenes.playBossIntro(d.round, sound);
        setTimeout(() => sound.announce('Double or nothing'), 4200);
    }
}

function renderBets() {
    const bettors = A.board.filter((p) => p.score > 0 && !p.eliminated);
    $('#a-bets').innerHTML = bettors.map((p) => {
        const pct = A.bets.get(p.name);
        return `<div class="bet ${pct === 100 ? 'all-in' : ''} ${pct === undefined ? 'waiting' : ''}">
            <div class="bet-avatar">${esc(p.avatar)}</div><div>${esc(p.name)}</div>
            <b>${pct === undefined ? '…' : pct === 100 ? 'ALL IN!' : `${pct}%`}</b><small>${fmt(p.score)} PTS</small></div>`;
    }).join('');
}

socket.on('wager_placed', (d) => {
    A.bets.set(d.name, d.pct);
    renderBets();
    sound.coin();
    if (d.pct === 100) {
        banner(`${d.name} GOES ALL IN!`, { variant: 'blood', size: 'small', duration: 1300, queue: true });
        shake(1.2, 300);
    }
});

// ---------------------------------------------------------------- results & game over
socket.on('round_results', (d) => {
    A.phase = 'results';
    A.board = d.leaderboard;
    A.teams = d.teams || [];
    if (A.cancelCountdown) A.cancelCountdown();
    setTimeout(() => showResults(d), 900);
});

async function showResults(d, instant = false) {
    const token = ++A.revealToken;
    show('results');
    $('#a-results-title').textContent = d.is_final ? 'FINAL ROUND RESULTS' : `ROUND ${d.round} RESULTS`;
    $('#a-results-value').textContent = `${d.title ? `${d.title} · ` : ''}${fmt(d.value)} PTS ON THE LINE${d.author ? ` · CODE BY ${d.author.toUpperCase()}` : ''}`;
    $('#a-results-board').innerHTML = '';
    $('#a-results-teams').innerHTML = '';
    $('#a-results-footer').innerHTML = '';
    if (!instant) sound.announce(d.is_final ? 'Final results' : `Round ${d.round} results`);
    await scenes.revealResults($('#a-results-list'), d, { teamDefs: A.teamDefs, sound, instant, isCancelled: () => token !== A.revealToken });
    if (token !== A.revealToken) return;
    const winner = d.results.find((r) => r.rank === 1);
    if (winner && !instant) {
        banner(`${winner.name} WINS THE ROUND`, { variant: 'gold', size: 'small', duration: 1800 });
        sound.announce(`${winner.name} wins`);
    }
    scenes.renderLeaderboard($('#a-results-board'), d.leaderboard, { teamDefs: A.teamDefs, flip: !instant });
    $('#a-results-teams').innerHTML = scenes.teamsHtml(d.teams);
    const notes = [];
    if (d.powerup) notes.push(`<div class="note">${esc(d.powerup.avatar)} <b>${esc(d.powerup.to)}</b> earned ${d.powerup.icon} <b>${esc(d.powerup.name)}</b></div>`);
    for (const e of d.eliminated || []) notes.push(`<div class="note">💀 ${esc(e.avatar)} <b>${esc(e.name)}</b> is KNOCKED OUT</div>`);
    const next = d.is_final ? '<div class="next fire-title">AND THE CHAMPION IS…</div>'
        : `<div class="next gold-title">NEXT ROUND WORTH ${fmt(d.next_value)} PTS</div>`;
    $('#a-results-footer').innerHTML = notes.join('') + next;
}

socket.on('game_over', (d) => {
    A.phase = 'gameover';
    showOver(d);
});

function showOver(final, instant = false) {
    ++A.revealToken;
    show('over');
    scenes.renderPodium($('#a-podium'), final.leaderboard);
    $('#a-awards').innerHTML = scenes.awardsHtml(final.awards);
    scenes.renderLeaderboard($('#a-over-board'), final.leaderboard, { teamDefs: A.teamDefs });
    $('#a-over-teams').innerHTML = scenes.teamsHtml(final.teams);
    $('#a-over-hall').innerHTML = scenes.hallHtml(final.hall);
    if (!instant && final.leaderboard.length) {
        banner(`${final.leaderboard[0].name} IS THE CHAMPION`, { variant: 'gold', size: 'small', duration: 3000 });
        scenes.celebrate(sound, final.leaderboard[0].name);
    }
}

document.addEventListener('ik:prefs', () => {
    applyPrefs();
    if (prefs.music && A.fight && document.body.dataset.screen === 'fight') sound.music.start();
});
