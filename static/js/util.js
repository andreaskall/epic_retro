// Shared helpers: escaping, formatting, server clock sync and user preferences.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

export function fmt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function clamp(v, lo = 0, hi = 1) {
    return Math.min(hi, Math.max(lo, v));
}

export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Same normalization as the server: indentation, trailing spaces and blank lines never matter. */
export function normalize(text) {
    return String(text || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
        .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

export const TEAM_FALLBACK = { name: '', color: '#ccc', emoji: '' };

export function teamOf(teamDefs, id) {
    if (id === null || id === undefined) return null;
    return (teamDefs || []).find((t) => t.id === id) || null;
}

// ---------------------------------------------------------------- server clock
const clock = { offset: 0, bestRtt: Infinity };

export function serverNow() {
    return Date.now() + clock.offset;
}

/** Milliseconds until a server timestamp (seconds). */
export function msUntil(serverSeconds) {
    return serverSeconds * 1000 - serverNow();
}

export function roughSync(serverSeconds) {
    if (clock.bestRtt === Infinity && serverSeconds) clock.offset = serverSeconds * 1000 - Date.now();
}

export function syncClock(socket, samples = 4) {
    clock.bestRtt = Infinity;
    let n = 0;
    const once = () => {
        const t0 = Date.now();
        socket.timeout(3000).emit('time_sync', {}, (err, res) => {
            const t1 = Date.now();
            if (!err && res && res.server_now) {
                const rtt = t1 - t0;
                if (rtt < clock.bestRtt) {
                    clock.bestRtt = rtt;
                    clock.offset = res.server_now * 1000 - (t0 + t1) / 2;
                }
            }
            if (++n < samples) setTimeout(once, 150);
        });
    };
    once();
}

// ---------------------------------------------------------------- preferences
const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const prefs = {
    musicDefault: false,
    get chill() {
        const v = localStorage.getItem('ik_chill');
        return v === null ? prefersReducedMotion : v === '1';
    },
    set chill(on) {
        localStorage.setItem('ik_chill', on ? '1' : '0');
        document.body.classList.toggle('chill', on);
    },
    get music() {
        const v = localStorage.getItem('ik_music');
        return v === null ? this.musicDefault : v === '1';
    },
    set music(on) {
        localStorage.setItem('ik_music', on ? '1' : '0');
    },
    get pb() {
        return Number(localStorage.getItem('ik_pb') || 0);
    },
    set pb(v) {
        localStorage.setItem('ik_pb', String(Math.round(v)));
    },
};

export function applyPrefs() {
    document.body.classList.toggle('chill', prefs.chill);
}

/** Small settings dock (sound, music, keyboard clicks, announcer, chill mode). */
export function mountSettingsDock(sound, root = document.body) {
    const dock = document.createElement('div');
    dock.className = 'settings-dock';
    const items = [
        { icon: '🔊', title: 'Sound effects on/off', isOn: () => !sound.isMuted(), toggle: () => sound.setMuted(!sound.isMuted()) },
        { icon: '🎵', title: 'Music on/off', isOn: () => prefs.music,
          toggle: () => { prefs.music = !prefs.music; if (!prefs.music) sound.music.stop(); } },
        { icon: '⌨️', title: 'Mechanical keyboard clicks', isOn: () => sound.isClicky(), toggle: () => sound.setClicky(!sound.isClicky()) },
        { icon: '🗣️', title: 'Announcer voice', isOn: () => sound.isAnnouncer(), toggle: () => sound.setAnnouncer(!sound.isAnnouncer()) },
        { icon: '🧘', title: 'Chill mode: no shaking, flashing or glitching', isOn: () => prefs.chill,
          toggle: () => { prefs.chill = !prefs.chill; }, invert: true },
    ];
    for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dock-btn';
        btn.title = item.title;
        btn.textContent = item.icon;
        const sync = () => btn.classList.toggle(item.invert ? 'on' : 'off', item.invert ? item.isOn() : !item.isOn());
        sync();
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            sound.unlock();
            item.toggle();
            btn.classList.remove('on', 'off');
            sync();
            document.dispatchEvent(new CustomEvent('ik:prefs'));
        });
        dock.appendChild(btn);
    }
    root.appendChild(dock);
    return dock;
}
