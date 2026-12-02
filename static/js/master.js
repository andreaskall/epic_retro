// IRON KEYS - game master control panel.
import { $, esc, fmt, serverNow, syncClock, roughSync, applyPrefs, teamOf } from './util.js';
import { toast } from './fx.js';
import { Stage } from './stage.js';

applyPrefs();
new Stage();
const socket = io();

const M = {
    key: new URLSearchParams(location.search).get('key') || localStorage.getItem('ik_master_key') || '',
    snap: null, players: [], alerts: [], phase: 'lobby', roundNo: 0,
};

const PHASES = { lobby: 'LOBBY', countdown: 'COUNTDOWN', playing: 'FIGHT!', wager: 'BETTING', results: 'ROUND RESULTS', gameover: 'GAME OVER' };
const FLAGS = { paste: 'tried to paste', burst: 'burst input (paste/macro?)', speed: '> 200 WPM', rhythm: 'robotic key rhythm' };
const SELECTS = {
    rounds: { label: 'ROUNDS', text: (v) => `${v} rounds` },
    growth: { label: 'POINT GROWTH', text: (v) => ({ 1.5: '×1.5 per round (mild)', 2: '×2 per round (brutal)', 3: '×3 per round (chaos)' })[v] || `×${v}` },
    time_limit: { label: 'TIME LIMIT', text: (v) => (v === 'auto' ? 'Auto (by snippet length)' : Number(v) === 0 ? 'No limit' : `${v} seconds`) },
    sudden_death: { label: 'SUDDEN DEATH', text: (v) => (Number(v) === 0 ? 'Off' : `${v}s left after 1st finisher`) },
    teams: { label: 'TEAMS', text: (v) => (Number(v) === 0 ? 'Free for all' : `Tag team: ${v} teams`) },
};
const TOGGLES = {
    powerups: ['Special moves', 'Round winners earn sabotage moves'],
    elimination: ['Survival mode', 'Last place each round is knocked out'],
    specials: ['Special rounds', 'Blind, Bug hunt and Regex hell rounds'],
    double_or_nothing: ['Double or nothing', 'Bet points before the final round'],
};

function refresh() {
    if (M.key) socket.emit('join_master', { key: M.key });
}

socket.on('connect', () => {
    $('#conn-banner').classList.add('hidden');
    syncClock(socket);
    if (M.key) refresh();
    else showGate();
});
socket.on('disconnect', () => $('#conn-banner').classList.remove('hidden'));

function showGate(error = '') {
    $('#m-gate').classList.remove('hidden');
    $('#m-main').classList.add('hidden');
    $('#m-gate-error').textContent = error;
    $('#m-key').focus();
}

function unlock() {
    M.key = $('#m-key').value.trim();
    refresh();
}
$('#m-key-btn').addEventListener('click', unlock);
$('#m-key').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); });

socket.on('master_denied', () => {
    localStorage.removeItem('ik_master_key');
    M.key = '';
    showGate('Wrong master key.');
});

socket.on('master_state', (snap) => {
    localStorage.setItem('ik_master_key', M.key);
    if (new URLSearchParams(location.search).has('key')) history.replaceState(null, '', location.pathname);
    roughSync(snap.server_now);
    M.snap = snap;
    M.players = snap.players_detail;
    M.alerts = snap.alerts;
    M.phase = snap.phase;
    M.roundNo = snap.round_no;
    $('#m-gate').classList.add('hidden');
    $('#m-main').classList.remove('hidden');
    $('#m-url').textContent = snap.join_url;
    renderAll();
});

socket.on('master_players', (d) => {
    M.players = d.players;
    M.alerts = d.alerts;
    const phaseChanged = d.phase !== M.phase || d.round_no !== M.roundNo;
    M.phase = d.phase;
    M.roundNo = d.round_no;
    if (phaseChanged) refresh();
    renderPlayers();
    renderStatus();
    renderAlerts();
});

for (const ev of ['round_prepare', 'round_results', 'game_over', 'wager_open', 'settings', 'game_started']) socket.on(ev, refresh);
socket.on('sudden_death', (d) => {
    if (M.snap && M.snap.round) M.snap.round.sd_ends_at = d.ends_at;
});
socket.on('cheat_alert', (a) => {
    toast(`🚩 <b>${esc(a.name)}</b>: ${esc(FLAGS[a.kind] || a.kind)}`, { variant: 'error' });
});
socket.on('error_msg', ({ message }) => toast(esc(message), { variant: 'error', icon: '⛔' }));

// ---------------------------------------------------------------- controls (confirm dialogs on purpose)
$('#m-start').addEventListener('click', () => {
    const online = M.players.filter((p) => p.connected).length;
    if (confirm(`Start the tournament with ${online} fighter(s)?`)) socket.emit('start_game');
});
$('#m-next').addEventListener('click', () => {
    const total = M.snap.total_rounds;
    const msg = M.roundNo >= total
        ? 'Show the FINAL RESULTS and the podium?'
        : `Start round ${M.roundNo + 1} of ${total}?\n\nMake sure everyone has had time to look at the scoreboard!`;
    if (confirm(msg)) socket.emit('next_round');
});
$('#m-end').addEventListener('click', () => {
    if (confirm('End the current round NOW? Everyone is scored on what they have typed so far.')) socket.emit('end_round');
});
$('#m-reset').addEventListener('click', () => {
    if (confirm('Start a NEW tournament? All scores are cleared (fighters stay connected).')) socket.emit('reset_game');
});

// ---------------------------------------------------------------- rendering
function renderAll() {
    renderStatus();
    renderSettings();
    renderPlayers();
    renderResults();
    renderAlerts();
    renderRounds();
}

function renderStatus() {
    const snap = M.snap;
    if (!snap) return;
    $('#m-phase').textContent = PHASES[M.phase] || M.phase.toUpperCase();
    const round = snap.round;
    $('#m-round').textContent = round && M.phase !== 'lobby'
        ? `ROUND ${round.no}/${round.total_rounds}${round.title ? ` · ${round.title}` : ''} · ${fmt(round.value)} PTS`
        : '';
    const inRound = M.players.filter((p) => p.in_round);
    $('#m-done').textContent = ['countdown', 'playing'].includes(M.phase)
        ? `${inRound.filter((p) => p.submitted).length} / ${inRound.length} finished` : '';
    const total = snap.total_rounds;
    const online = M.players.filter((p) => p.connected).length;
    $('#m-start').disabled = !['lobby', 'gameover'].includes(M.phase) || online === 0;
    $('#m-next').disabled = M.phase !== 'results';
    $('#m-next').querySelector('span').textContent = M.roundNo >= total && M.phase === 'results'
        ? '🏆 SHOW FINAL RESULTS' : `NEXT ROUND ▶ ${Math.min(total, M.roundNo + 1)}/${total}`;
    $('#m-end').disabled = !['countdown', 'playing', 'wager'].includes(M.phase);
}

function renderSettings() {
    const snap = M.snap;
    const s = snap.settings;
    const locked = !['lobby', 'gameover'].includes(M.phase);
    $('#m-settings-lock').textContent = locked ? '🔒 locked during the tournament' : '';
    const wrap = $('#m-settings');
    wrap.classList.toggle('locked', locked);
    const selects = Object.entries(SELECTS).map(([key, def]) => `
        <label class="m-field">${def.label}
            <select data-key="${key}">${snap.choices[key].map((v) => `<option value="${esc(v)}" ${String(v) === String(s[key]) ? 'selected' : ''}>${esc(def.text(v))}</option>`).join('')}</select>
        </label>`).join('');
    const pack = `
        <label class="m-field">SNIPPET PACK
            <select data-key="pack">${snap.packs.map((p) => `<option value="${esc(p.id)}" ${p.id === s.pack ? 'selected' : ''}>${esc(p.name)} (${p.count})</option>`).join('')}</select>
        </label>`;
    const toggles = Object.entries(TOGGLES).map(([key, [label, help]]) => `
        <label class="m-check"><input type="checkbox" data-key="${key}" ${s[key] ? 'checked' : ''}><span>${label}<small>${help}</small></span></label>`).join('');
    wrap.innerHTML = selects + pack + toggles;
    renderPreview();
}

$('#m-settings').addEventListener('change', (e) => {
    const el = e.target;
    const key = el.dataset.key;
    if (!key) return;
    socket.emit('update_settings', { [key]: el.type === 'checkbox' ? el.checked : el.value });
});

function renderPreview() {
    const s = M.snap.settings;
    const n = Number(s.rounds);
    const g = Number(s.growth);
    const values = Array.from({ length: n }, (_, i) => Math.round(s.base * g ** i * (i === n - 1 ? 2 : 1)));
    const before = values.slice(0, -1).reduce((a, b) => a + b, 0);
    const ratio = before ? (values[n - 1] / before).toFixed(1) : '∞';
    $('#m-preview').innerHTML = `${values.map((v, i) => (i === n - 1
        ? `<span class="final">FINAL <b>${fmt(v)}</b> (×2)</span>` : `R${i + 1} <b>${fmt(v)}</b>`)).join(' · ')}
        <br>The final round is worth <b>${ratio}×</b> all earlier rounds combined.`;
}

function playerStatus(p) {
    if (!p.connected) return ['offline', 'OFFLINE'];
    if (p.eliminated) return ['ghost', 'GHOST'];
    if (p.submitted) return ['done', 'FINISHED'];
    if (p.in_round && ['countdown', 'playing'].includes(M.phase)) return ['typing', 'TYPING'];
    if (p.wager && M.phase === 'wager') return ['done', `BET ${p.wager.pct}%`];
    return ['idle', 'READY'];
}

function renderPlayers() {
    const teamDefs = M.snap ? M.snap.team_defs : [];
    $('#m-count').textContent = `${M.players.filter((p) => p.connected).length} online / ${M.players.length}`;
    $('#m-players').innerHTML = M.players.length ? M.players.map((p) => {
        const [cls, label] = playerStatus(p);
        const team = teamOf(teamDefs, p.team);
        const powerups = (p.powerups || []).map((k) => (M.snap.powerup_defs[k] || {}).icon || '?').join(' ');
        return `
            <div class="m-player ${p.connected ? '' : 'offline'} ${p.flags.length ? 'flagged' : ''} ${p.submitted ? 'done' : ''}" ${team ? `style="--team:${team.color}"` : ''}>
                <div class="m-player-top">
                    <span class="m-player-avatar">${esc(p.avatar)}</span>
                    <span class="m-player-name">${esc(p.name)}</span>
                    <button class="m-kick" type="button" data-pid="${esc(p.pid)}" data-name="${esc(p.name)}" title="Kick">✕</button>
                </div>
                <div class="m-player-status">
                    <span class="st ${cls}">${label}</span>
                    <span>#${p.rank || '-'} · <b>${fmt(p.score)}</b></span>
                </div>
                <div class="m-bar"><div style="width:${Math.round((p.progress || 0) * 100)}%"></div></div>
                <div class="m-player-status"><span>${Math.round(p.wpm || 0)} WPM${p.accuracy !== null && p.accuracy !== undefined ? ` · ${Number(p.accuracy).toFixed(1)}%` : ''}</span><span>${powerups}${p.streak >= 2 ? ` 🔥${p.streak}` : ''}</span></div>
                ${p.flags.length ? `<div class="m-player-flags">🚩 ${p.flags.map((f) => esc(FLAGS[f] || f)).join(', ')}</div>` : ''}
            </div>`;
    }).join('') : '<div class="m-empty">No fighters yet. Share the QR code!</div>';
}

$('#m-players').addEventListener('click', (e) => {
    const btn = e.target.closest('.m-kick');
    if (btn && confirm(`Kick ${btn.dataset.name} from the tournament?`)) socket.emit('kick', { pid: btn.dataset.pid });
});

function renderResults() {
    const r = M.snap.last_results;
    if (!r) {
        $('#m-results').innerHTML = '<div class="m-empty">No rounds played yet.</div>';
        return;
    }
    $('#m-results').innerHTML = `
        <p>Round ${r.round}${r.title ? ` · ${esc(r.title)}` : ''} · ${fmt(r.value)} pts${r.eliminated.length ? ` · 💀 ${r.eliminated.map((e) => esc(e.name)).join(', ')}` : ''}</p>
        <table class="m-table">
            <tr><th>#</th><th>FIGHTER</th><th>ACC</th><th>WPM</th><th>POINTS</th><th>TOTAL</th></tr>
            ${r.results.map((x) => `<tr>
                <td>${x.rank || '—'}</td><td>${esc(x.avatar)} ${esc(x.name)}${x.wager ? ` (${x.wager.success ? '+' : '−'}${fmt(x.wager.stake)})` : ''}</td>
                <td class="num">${Number(x.accuracy).toFixed(1)}%</td><td class="num">${Math.round(x.wpm)}</td>
                <td class="num">${fmt(x.score)}</td><td class="num">${fmt(x.total)}</td></tr>`).join('')}
        </table>`;
}

function renderAlerts() {
    $('#m-alerts').innerHTML = M.alerts.length ? [...M.alerts].reverse().map((a) => `
        <div class="m-alert">🚩 <b>${esc(a.name)}</b> ${esc(FLAGS[a.kind] || a.kind)} <small>round ${a.round} · ${esc(a.detail)}</small></div>`).join('')
        : '<div class="m-empty">All clean so far.</div>';
}

function renderRounds() {
    const rounds = M.snap.rounds_preview || [];
    $('#m-rounds').innerHTML = rounds.length ? rounds.map((r) => `
        <span class="m-round-chip ${r.no === M.roundNo ? 'current' : ''} ${r.no < M.roundNo ? 'done' : ''} ${r.type !== 'normal' ? 'special' : ''}">
            ${r.no}. ${esc(r.title || r.language.toUpperCase())} · ${fmt(r.value)}</span>`).join('')
        : '<div class="m-empty">Rounds are drawn when the tournament starts.</div>';
}

function tick() {
    requestAnimationFrame(tick);
    const round = M.snap && M.snap.round;
    const el = $('#m-timer');
    if (!round || !['countdown', 'playing'].includes(M.phase)) {
        el.textContent = '';
        return;
    }
    const times = [round.ends_at, round.sd_ends_at].filter(Boolean);
    if (!times.length) {
        el.textContent = '∞';
        return;
    }
    const from = Math.max(serverNow(), round.starts_at * 1000);
    const left = Math.max(0, Math.ceil((Math.min(...times) * 1000 - from) / 1000));
    el.textContent = M.phase === 'countdown' ? `${left}s · 3-2-1…` : `${left}s`;
}
requestAnimationFrame(tick);
