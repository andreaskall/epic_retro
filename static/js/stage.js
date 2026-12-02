// The animated 90s fighting-game stage behind every screen: sky, scrolling floor grid,
// pixelated embers, CRT scanlines, a red heartbeat vignette and rising lava driven by --panic.
import { prefs, clamp } from './util.js';

export class Stage {
    constructor() {
        this.panic = 0;
        this.root = document.createElement('div');
        this.root.className = 'stage';
        this.root.setAttribute('aria-hidden', 'true');
        this.root.innerHTML = `
            <div class="stage-sky"></div>
            <div class="stage-sun"></div>
            <div class="stage-mountains"></div>
            <div class="stage-floor"><div class="stage-grid"></div></div>
            <canvas class="stage-embers"></canvas>`;
        document.body.prepend(this.root);
        for (const cls of ['stage-lava', 'stage-vignette', 'stage-scanlines']) {
            const el = document.createElement('div');
            el.className = cls;
            el.setAttribute('aria-hidden', 'true');
            document.body.appendChild(el);
        }
        this.canvas = this.root.querySelector('canvas');
        this.ctx = this.canvas.getContext('2d');
        this.embers = [];
        this.resize();
        addEventListener('resize', () => this.resize());
        requestAnimationFrame((t) => this.frame(t));
    }

    resize() {
        // Render at low resolution and scale up for a chunky PS1 look.
        this.canvas.width = Math.ceil(innerWidth / 3);
        this.canvas.height = Math.ceil(innerHeight / 3);
    }

    setPanic(value) {
        const p = clamp(value);
        if (Math.abs(p - this.panic) < 0.005) return;
        this.panic = p;
        const doc = document.documentElement.style;
        doc.setProperty('--panic', p.toFixed(3));
        const bpm = Math.min(168, 60 + p * 110);
        doc.setProperty('--beat', `${(60 / bpm).toFixed(3)}s`);
        doc.setProperty('--floor-speed', `${(2.4 - p * 1.8).toFixed(2)}s`);
    }

    get bpm() {
        return Math.min(168, 60 + this.panic * 110);
    }

    frame() {
        const { ctx, canvas } = this;
        const p = this.panic;
        const target = prefs.chill ? 25 : Math.round(60 + p * 90);
        while (this.embers.length < target) this.embers.push(this.spawn(true));
        if (this.embers.length > target) this.embers.length = target;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const speed = 0.25 + p * 1.1;
        for (const e of this.embers) {
            e.y -= e.v * speed;
            e.x += Math.sin((e.y + e.phase) / 14) * 0.25 + e.drift * p;
            e.life -= 0.002 + p * 0.002;
            if (e.y < -4 || e.life <= 0) Object.assign(e, this.spawn(false));
            const g = Math.round(200 - p * 170 - e.heat * 60);
            ctx.fillStyle = `rgba(255,${Math.max(20, g)},${Math.round(40 * (1 - p))},${Math.min(1, e.life).toFixed(2)})`;
            ctx.fillRect(Math.round(e.x), Math.round(e.y), e.size, e.size);
        }
        requestAnimationFrame((t) => this.frame(t));
    }

    spawn(anywhere) {
        const { width, height } = this.canvas;
        return {
            x: Math.random() * width, y: anywhere ? Math.random() * height : height + Math.random() * 10,
            v: 0.3 + Math.random() * 0.9, size: Math.random() < 0.8 ? 1 : 2, life: 0.6 + Math.random() * 0.6,
            phase: Math.random() * 100, drift: (Math.random() - 0.3) * 0.6, heat: Math.random(),
        };
    }
}
