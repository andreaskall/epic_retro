// Visual effects: announcer banners, toasts, shake, flashes, sparks, confetti, count-ups and FLIP lists.
import { prefs, esc } from './util.js';

function layer(id, className) {
    let el = document.getElementById(id);
    if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.className = className;
        document.body.appendChild(el);
    }
    return el;
}

// ---------------------------------------------------------------- banners (announcer text)
let bannerChain = Promise.resolve();

/**
 * Big slamming fighting-game text in the middle of the screen.
 * variant: 'fire' | 'chrome' | 'blood' | 'gold' | 'ice'
 */
export function banner(text, { sub = '', variant = 'fire', duration = 1300, queue = false, size = '' } = {}) {
    const run = () => new Promise((resolve) => {
        const root = layer('fx-banners', 'fx-banners');
        const el = document.createElement('div');
        el.className = `fx-banner ${variant} ${size}`;
        el.innerHTML = `<div class="fx-banner-text" data-text="${esc(text)}">${esc(text)}</div>${sub ? `<div class="fx-banner-sub">${esc(sub)}</div>` : ''}`;
        root.appendChild(el);
        setTimeout(() => el.classList.add('out'), Math.max(200, duration - 250));
        setTimeout(() => { el.remove(); resolve(); }, duration);
    });
    if (queue) {
        bannerChain = bannerChain.then(run);
        return bannerChain;
    }
    return run();
}

export function clearBanners() {
    const root = document.getElementById('fx-banners');
    if (root) root.innerHTML = '';
}

// ---------------------------------------------------------------- toasts
export function toast(html, { variant = '', duration = 3200, icon = '' } = {}) {
    const root = layer('fx-toasts', 'fx-toasts');
    const el = document.createElement('div');
    el.className = `fx-toast ${variant}`;
    el.innerHTML = `${icon ? `<span class="fx-toast-icon">${icon}</span>` : ''}<span>${html}</span>`;
    root.appendChild(el);
    while (root.children.length > 5) root.firstChild.remove();
    setTimeout(() => el.classList.add('out'), duration - 300);
    setTimeout(() => el.remove(), duration);
    return el;
}

// ---------------------------------------------------------------- screen shake / flash
let shakeTimer = null;

export function shake(intensity = 1, ms = 350) {
    if (prefs.chill) return;
    const root = document.getElementById('shake-root') || document.body;
    root.style.setProperty('--shake', String(Math.min(3, intensity)));
    root.classList.remove('shaking');
    void root.offsetWidth;
    root.classList.add('shaking');
    clearTimeout(shakeTimer);
    shakeTimer = setTimeout(() => root.classList.remove('shaking'), ms);
}

let lastFlash = 0;

/** Single flash. Rate-limited to stay well below 3 flashes per second. */
export function flash(color = '#fff', opacity = 0.7) {
    const now = performance.now();
    if (prefs.chill || now - lastFlash < 400) return;
    lastFlash = now;
    const el = document.createElement('div');
    el.className = 'fx-flash';
    el.style.background = color;
    el.style.setProperty('--flash-opacity', String(opacity));
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 450);
}

// ---------------------------------------------------------------- particles
export function floatText(text, x, y, className = '') {
    if (prefs.chill && !className.includes('important')) return;
    const el = document.createElement('div');
    el.className = `fx-float ${className}`;
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1000);
}

export function sparks(x, y, { count = 10, color = '#ffcc00' } = {}) {
    if (prefs.chill) return;
    for (let i = 0; i < count; i++) {
        const el = document.createElement('div');
        el.className = 'fx-spark';
        const angle = Math.random() * Math.PI * 2;
        const dist = 30 + Math.random() * 70;
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.background = color;
        el.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
        el.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 600);
    }
}

export function shatter(x, y) {
    if (prefs.chill) return;
    for (let i = 0; i < 14; i++) {
        const el = document.createElement('div');
        el.className = 'fx-shard';
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.setProperty('--dx', `${(Math.random() - 0.5) * 260}px`);
        el.style.setProperty('--dy', `${Math.random() * 220 - 60}px`);
        el.style.setProperty('--rot', `${(Math.random() - 0.5) * 720}deg`);
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 900);
    }
}

// ---------------------------------------------------------------- confetti
export function confetti(ms = 5000) {
    const canvas = document.createElement('canvas');
    canvas.className = 'fx-confetti';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
    resize();
    const colors = ['#ffcc00', '#ff4d00', '#ffffff', '#3b9dff', '#ff2a6d', '#7dff3b'];
    const amount = prefs.chill ? 60 : 220;
    const bits = Array.from({ length: amount }, () => ({
        x: Math.random() * canvas.width, y: -20 - Math.random() * canvas.height * 0.6,
        w: 6 + Math.random() * 8, h: 4 + Math.random() * 6, vy: 2 + Math.random() * 3.5,
        vx: (Math.random() - 0.5) * 2.5, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
        c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const start = performance.now();
    const frame = (t) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const b of bits) {
            b.x += b.vx; b.y += b.vy; b.rot += b.vr;
            if (b.y > canvas.height + 20 && t - start < ms - 1500) { b.y = -20; b.x = Math.random() * canvas.width; }
            ctx.save();
            ctx.translate(b.x, b.y);
            ctx.rotate(b.rot);
            ctx.fillStyle = b.c;
            ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
            ctx.restore();
        }
        if (t - start < ms) requestAnimationFrame(frame);
        else canvas.remove();
    };
    requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- numbers & lists
export function countUp(el, from, to, ms = 900, onTick = null) {
    const start = performance.now();
    let last = from;
    return new Promise((resolve) => {
        const step = (t) => {
            const k = Math.min(1, (t - start) / ms);
            const eased = 1 - Math.pow(1 - k, 3);
            const v = Math.round(from + (to - from) * eased);
            if (v !== last && onTick) onTick(v);
            last = v;
            el.textContent = v.toLocaleString('en-US');
            if (k < 1) requestAnimationFrame(step);
            else resolve();
        };
        requestAnimationFrame(step);
    });
}

/**
 * Re-render a keyed list and animate rows from their old to their new positions (FLIP).
 * Children must carry data-key.
 */
export function flipRender(container, html) {
    const before = new Map();
    for (const child of container.children) {
        if (child.dataset.key) before.set(child.dataset.key, child.getBoundingClientRect().top);
    }
    container.innerHTML = html;
    if (prefs.chill) return;
    for (const child of container.children) {
        const old = before.get(child.dataset.key);
        if (old === undefined) continue;
        const delta = old - child.getBoundingClientRect().top;
        if (Math.abs(delta) < 2) continue;
        child.style.transform = `translateY(${delta}px)`;
        child.style.transition = 'none';
        requestAnimationFrame(() => {
            child.style.transition = 'transform 900ms cubic-bezier(.2,.8,.2,1)';
            child.style.transform = '';
        });
    }
}

/** Initial FLIP from previous ranks when there is no previous DOM (e.g. results screen). */
export function flipFromRanks(container, rowHeight) {
    if (prefs.chill) return;
    for (const child of container.children) {
        const prev = Number(child.dataset.prev || 0);
        const now = Number(child.dataset.rank || 0);
        if (!prev || !now || prev === now) continue;
        child.style.transform = `translateY(${(prev - now) * rowHeight}px)`;
        child.style.transition = 'none';
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
        for (const child of container.children) {
            child.style.transition = 'transform 1200ms cubic-bezier(.2,.8,.2,1)';
            child.style.transform = '';
        }
    }));
}
