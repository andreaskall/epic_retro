// Scenes shared by the player screen and the big screen (arena).
import { esc, fmt, msUntil, sleep, teamOf } from './util.js';
import { banner, shake, flash, countUp, confetti, flipFromRanks } from './fx.js';

// ---------------------------------------------------------------- round intro
function roundTitle(round) {
    if (round.is_final) return 'FINAL ROUND';
    return round.title ? round.title : `ROUND ${round.no}`;
}

/**
 * "ROUND N" -> 3 -> 2 -> 1 -> FIGHT!, synchronized to round.starts_at (server time).
 * Returns a cancel function. onFight is always called exactly once (immediately if already started).
 */
export function runCountdown(round, { sound, onFight, bossIntro = true } = {}) {
    const timers = [];
    let fought = false;
    const at = (msBeforeStart, fn) => {
        const delay = msUntil(round.starts_at) - msBeforeStart;
        if (delay >= -250) timers.push(setTimeout(fn, Math.max(0, delay)));
    };
    const fight = () => {
        if (fought) return;
        fought = true;
        onFight && onFight();
    };
    if (msUntil(round.starts_at) <= 0) {
        fight();
        return () => {};
    }
    if (round.boss_intro && bossIntro) at(8500, () => playBossIntro(round, sound));
    at(4500, () => {
        const title = roundTitle(round);
        banner(title, { sub: round.hint || '', variant: round.is_final ? 'blood' : 'chrome', duration: 1400, size: 'xl' });
        sound && sound.announce && sound.announce(round.is_final ? 'Final round' : (round.title ? round.title.toLowerCase() : `Round ${round.no}`));
    });
    for (const n of [3, 2, 1]) {
        at(n * 1000, () => {
            banner(String(n), { variant: 'gold', duration: 900, size: 'xxl' });
            sound && sound.beep(n);
            shake(0.6 + (3 - n) * 0.4, 250);
        });
    }
    at(0, () => {
        banner('FIGHT!', { variant: 'fire', duration: 1000, size: 'xxl' });
        sound && sound.go();
        sound && sound.announce && sound.announce('Fight!');
        flash('#fff', 0.35);
        shake(2, 400);
        fight();
    });
    return () => timers.forEach(clearTimeout);
}

/** Final-round intro: hazard tape, lightning, glitchy title and a jackpot counter. */
export function playBossIntro(round, sound, duration = 4000) {
    const el = document.createElement('div');
    el.className = 'boss-intro';
    el.innerHTML = `
        <div class="hazard top"><span>WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING</span></div>
        <div class="boss-core">
            <div class="boss-warning">⚠ A NEW CHALLENGE APPROACHES ⚠</div>
            <div class="boss-title" data-text="FINAL ROUND">FINAL ROUND</div>
            <div class="boss-sub">DOUBLE POINTS</div>
            <div class="boss-jackpot"><span class="boss-value">0</span> PTS</div>
        </div>
        <div class="hazard bottom"><span>WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING ⚠ WARNING</span></div>`;
    document.body.appendChild(el);
    sound && sound.thunder && sound.thunder();
    setTimeout(() => flash('#dff', 0.6), 300);
    setTimeout(() => flash('#dff', 0.45), 1300);
    setTimeout(() => shake(2.5, 600), 300);
    const valueEl = el.querySelector('.boss-value');
    setTimeout(() => countUp(valueEl, 0, round.value || 0, 1600, () => sound && sound.coin && sound.coin())
        .then(() => { sound && sound.jackpot && sound.jackpot(); shake(1.5, 300); }), 900);
    setTimeout(() => el.classList.add('out'), duration - 400);
    setTimeout(() => el.remove(), duration);
}

/** Classic VS screen: two fighters slide in, "VS" slams down. */
export function renderVs(container, a, b, { label = '' } = {}) {
    if (!a || !b) {
        container.innerHTML = '';
        return;
    }
    container.innerHTML = `
        <div class="vs-screen">
            <div class="vs-side left"><div class="vs-avatar">${esc(a.avatar)}</div><div class="vs-name">${esc(a.name)}</div><div class="vs-score">${fmt(a.score)} PTS</div></div>
            <div class="vs-mark">VS</div>
            <div class="vs-side right"><div class="vs-avatar">${esc(b.avatar)}</div><div class="vs-name">${esc(b.name)}</div><div class="vs-score">${fmt(b.score)} PTS</div></div>
            ${label ? `<div class="vs-label">${esc(label)}</div>` : ''}
        </div>`;
}

// ---------------------------------------------------------------- race track
export function raceOrder(race) {
    return [...race].sort((a, b) => {
        if (a.done !== b.done) return a.done ? -1 : 1;
        if (a.done && b.done) return a.order - b.order;
        return b.progress - a.progress;
    });
}

export function renderRace(container, race, { meId = null, teamDefs = [], max = 0, clickable = false } = {}) {
    let lanes = raceOrder(race);
    if (max && lanes.length > max) {
        const top = lanes.slice(0, max - 1);
        const me = lanes.find((l) => l.pid === meId);
        lanes = me && !top.includes(me) ? [...top, me] : lanes.slice(0, max);
    }
    const positions = new Map(raceOrder(race).map((l, i) => [l.pid, i + 1]));
    container.classList.toggle('clickable', clickable);
    container.innerHTML = lanes.map((l) => {
        const team = teamOf(teamDefs, l.team);
        const pct = Math.round(l.progress * 100);
        const cls = ['lane', l.pid === meId ? 'me' : '', l.done ? 'done' : '', l.connected ? '' : 'offline'].join(' ');
        return `
            <div class="${cls}" data-key="${esc(l.pid)}" data-pid="${esc(l.pid)}" ${team ? `style="--team:${team.color}"` : ''}>
                <div class="lane-pos">${positions.get(l.pid)}</div>
                <div class="lane-name">${team ? `<i class="team-dot"></i>` : ''}${esc(l.name)}</div>
                <div class="lane-track">
                    <div class="lane-fill" style="width:${pct}%"></div>
                    <div class="lane-runner" style="left:${pct}%">${esc(l.avatar)}</div>
                    <div class="lane-goal">${l.done ? `🏁<b>#${l.order}</b>` : '🏁'}</div>
                </div>
                <div class="lane-wpm">${l.done ? 'K.O.' : `${Math.round(l.wpm || 0)}<small>WPM</small>`}</div>
            </div>`;
    }).join('');
}

// ---------------------------------------------------------------- leaderboard & teams
function movement(entry) {
    if (!entry.prev_rank || !entry.rank || entry.prev_rank === entry.rank) return '';
    const d = entry.prev_rank - entry.rank;
    return d > 0 ? `<span class="move up">▲${d}</span>` : `<span class="move down">▼${-d}</span>`;
}

export function leaderboardHtml(board, { meId = null, teamDefs = [], limit = 0 } = {}) {
    const rows = limit ? board.slice(0, limit) : board;
    return rows.map((e, i) => {
        const team = teamOf(teamDefs, e.team);
        const cls = ['lb-row', e.pid === meId ? 'me' : '', i === 0 ? 'first' : '', e.eliminated ? 'out' : '', e.connected === false ? 'offline' : ''].join(' ');
        return `
            <div class="${cls}" data-key="${esc(e.pid)}" data-rank="${e.rank || i + 1}" data-prev="${e.prev_rank || ''}" ${team ? `style="--team:${team.color}"` : ''}>
                <span class="lb-rank">${e.rank || i + 1}</span>
                <span class="lb-avatar">${esc(e.avatar)}</span>
                <span class="lb-name">${team ? '<i class="team-dot"></i>' : ''}${esc(e.name)}${e.eliminated ? ' <em>K.O.</em>' : ''}${e.streak >= 2 ? ` <em class="streak">🔥${e.streak}</em>` : ''}</span>
                ${movement(e) || '<span class="move"></span>'}
                <span class="lb-score">${fmt(e.score)}</span>
            </div>`;
    }).join('');
}

export function renderLeaderboard(container, board, opts = {}) {
    container.innerHTML = leaderboardHtml(board, opts);
    if (opts.flip) flipFromRanks(container, container.firstElementChild ? container.firstElementChild.offsetHeight + 6 : 40);
}

export function teamsHtml(teams) {
    if (!teams || !teams.length) return '';
    const top = Math.max(1, ...teams.map((t) => t.score));
    return `<div class="teams-board">${teams.map((t, i) => `
        <div class="team-row ${i === 0 ? 'first' : ''}" style="--team:${t.color}">
            <div class="team-name">${t.emoji} ${esc(t.name)}</div>
            <div class="team-bar"><div style="width:${Math.max(3, (t.score / top) * 100)}%"></div></div>
            <div class="team-score">${fmt(t.score)}</div>
            <div class="team-members">${t.members.map((m) => `${esc(m.avatar)} ${esc(m.name)}`).join(' · ')}</div>
        </div>`).join('')}</div>`;
}

// ---------------------------------------------------------------- round results reveal
function wagerHtml(w) {
    if (!w) return '';
    return w.success
        ? `<span class="wager win">DOUBLE! +${fmt(w.stake)}</span>`
        : `<span class="wager lose">BUSTED −${fmt(w.stake)}</span>`;
}

export function resultRowHtml(r, meId, teamDefs) {
    const team = teamOf(teamDefs, r.team);
    const cls = ['reveal-row', r.pid === meId ? 'me' : '', r.rank === 1 ? 'winner' : '', r.rank ? '' : 'unranked'].join(' ');
    return `
        <div class="${cls}" data-key="${esc(r.pid)}" ${team ? `style="--team:${team.color}"` : ''}>
            <span class="rv-rank">${r.rank ? `#${r.rank}` : '—'}</span>
            <span class="rv-avatar">${esc(r.avatar)}</span>
            <span class="rv-name">${team ? '<i class="team-dot"></i>' : ''}${esc(r.name)}
                ${r.perfect ? '<b class="tag perfect">PERFECT</b>' : ''}
                ${r.streak >= 2 && r.rank === 1 ? `<b class="tag streak">🔥 x${r.mults.S}</b>` : ''}
                ${r.submitted ? '' : '<b class="tag timeout">TIME UP</b>'}</span>
            <span class="rv-stat">${Number(r.accuracy).toFixed(1)}<small>%</small></span>
            <span class="rv-stat">${Math.round(r.wpm)}<small>WPM</small></span>
            <span class="rv-score">+<b class="rv-points">0</b>${wagerHtml(r.wager)}</span>
            ${r.eliminated ? '<span class="stamp">KNOCKED OUT</span>' : ''}
        </div>`;
}

export function breakdownHtml(r) {
    if (!r) return '';
    const m = r.mults;
    const pct = (v) => `${Math.round(v * 100)}%`;
    return `
        <div class="breakdown">
            <div class="bd-item"><span>ROUND</span><b>${fmt(m.R)}</b></div><i>×</i>
            <div class="bd-item"><span>ACCURACY</span><b>${pct(m.A)}</b><small>${Number(r.accuracy).toFixed(1)}%⁴</small></div><i>×</i>
            <div class="bd-item"><span>PLACE</span><b>${pct(m.P)}</b><small>${r.rank ? `#${r.rank}` : 'unranked'}</small></div><i>×</i>
            <div class="bd-item"><span>TIME</span><b>${pct(m.T)}</b><small>${r.elapsed}s</small></div><i>×</i>
            <div class="bd-item"><span>STREAK</span><b>×${m.S}</b></div><i>=</i>
            <div class="bd-item total"><span>POINTS</span><b>${fmt(r.score)}</b></div>
            ${r.wager ? `<div class="bd-wager">${wagerHtml(r.wager)}</div>` : ''}
        </div>`;
}

/** Reveal results from last place to first with a drum roll. Resolves when done. */
export async function revealResults(listEl, data, { meId = null, teamDefs = [], sound = null, instant = false, isCancelled = () => false } = {}) {
    const rows = data.results;
    listEl.innerHTML = rows.map((r) => resultRowHtml(r, meId, teamDefs)).join('');
    const els = Array.from(listEl.children);
    if (instant) {
        els.forEach((el, i) => {
            el.classList.add('in');
            el.querySelector('.rv-points').textContent = fmt(rows[i].score);
        });
        return;
    }
    const step = Math.max(250, Math.min(800, 5000 / Math.max(1, rows.length)));
    for (let i = rows.length - 1; i >= 0; i--) {
        if (isCancelled()) return;
        const el = els[i];
        const r = rows[i];
        if (r.rank === 1) {
            const stop = sound && sound.drumroll ? sound.drumroll(1600) : null;
            await sleep(1600);
            stop && stop();
            if (isCancelled()) return;
            sound && sound.cymbal && sound.cymbal();
            sound && sound.jackpot && sound.jackpot();
            shake(1.6, 400);
        } else {
            sound && sound.punch && sound.punch();
        }
        el.classList.add('in');
        countUp(el.querySelector('.rv-points'), 0, r.score, r.rank === 1 ? 1200 : 600,
            () => sound && sound.coin && Math.random() < 0.25 && sound.coin());
        if (r.eliminated) setTimeout(() => sound && sound.ko && sound.ko(), 300);
        await sleep(r.rank === 1 ? 900 : step);
    }
}

// ---------------------------------------------------------------- game over
export function renderPodium(container, board) {
    const order = [1, 0, 2].filter((i) => board[i]);
    container.innerHTML = `<div class="podium">${order.map((i) => {
        const e = board[i];
        return `
            <div class="podium-col place-${i + 1}">
                ${i === 0 ? '<div class="crown">👑</div>' : ''}
                <div class="podium-avatar">${esc(e.avatar)}</div>
                <div class="podium-name">${esc(e.name)}</div>
                <div class="podium-score">${fmt(e.score)}</div>
                <div class="podium-block"><span>${i + 1}</span></div>
            </div>`;
    }).join('')}</div>`;
}

export function awardsHtml(awards) {
    return `<div class="awards">${(awards || []).map((a) => `
        <div class="award">
            <div class="award-icon">${a.icon}</div>
            <div class="award-title">${esc(a.title)}</div>
            <div class="award-who">${esc(a.avatar)} ${esc(a.name)}</div>
            <div class="award-desc">${esc(a.desc)}</div>
        </div>`).join('')}</div>`;
}

export function hallHtml(hall) {
    if (!hall || (!hall.champions.length && !hall.records.length)) {
        return '<div class="hall-empty">No champions yet. Be the first legend!</div>';
    }
    return `
        <div class="hall">
            <div class="hall-col"><h4>CHAMPIONS</h4>${hall.champions.map((c) => `
                <div class="hall-row"><span>${esc(c.winner.avatar)} ${esc(c.winner.name)}</span><b>${fmt(c.winner.score)}</b><small>${esc(c.date)}</small></div>`).join('')}</div>
            <div class="hall-col"><h4>FASTEST FISTS</h4>${hall.records.map((r) => `
                <div class="hall-row"><span>${esc(r.avatar)} ${esc(r.name)}</span><b>${Math.round(r.wpm)} WPM</b></div>`).join('')}</div>
        </div>`;
}

export function celebrate(sound, winnerName) {
    confetti(7000);
    sound && sound.fanfare && sound.fanfare();
    setTimeout(() => sound && sound.announce && sound.announce(`${winnerName} wins!`), 600);
}

export function modeBadges(settings) {
    if (!settings) return '';
    const badges = [
        `${settings.rounds} ROUNDS`,
        `×${settings.growth} PER ROUND`,
        settings.time_limit === 'auto' ? 'AUTO TIMER' : settings.time_limit ? `${settings.time_limit}s TIMER` : 'NO TIMER',
        settings.sudden_death ? `SUDDEN DEATH ${settings.sudden_death}s` : '',
        settings.powerups ? 'SPECIAL MOVES' : '',
        settings.elimination ? 'SURVIVAL MODE' : '',
        settings.teams ? `TAG TEAM ×${settings.teams}` : '',
        settings.specials ? 'SPECIAL ROUNDS' : '',
        settings.double_or_nothing ? 'DOUBLE OR NOTHING' : '',
        settings.pack_name ? settings.pack_name.toUpperCase() : '',
    ].filter(Boolean);
    return badges.map((b) => `<span class="badge">${esc(b)}</span>`).join('');
}
