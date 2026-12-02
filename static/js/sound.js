// Retro arcade sound engine. Every sound is synthesized live with the Web Audio API.

const MASTER_VOLUME = 0.45;
const MUSIC_VOLUME = 0.25;
const REVERB_SECONDS = 2.8;
const MIN_GAIN = 0.0001;
const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD = 0.12;
const STORE_MUTED = 'sfx_muted';
const STORE_CLICKY = 'sfx_clicky';
const STORE_ANNOUNCER = 'sfx_announcer';

const hasWindow = typeof window !== 'undefined';
const noop = () => {};

function readFlag(key, fallback) {
  try {
    const value = hasWindow && window.localStorage ? window.localStorage.getItem(key) : null;
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

function writeFlag(key, value) {
  try {
    if (hasWindow && window.localStorage) window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Storage can be unavailable (private mode, sandboxed iframes).
  }
}

let muted = readFlag(STORE_MUTED, false);
let clicky = readFlag(STORE_CLICKY, true);
let announcer = readFlag(STORE_ANNOUNCER, true);

let ctx = null;
let master = null;
let noiseBuf = null;
let reverbIn = null;
let removeGestureListeners = noop;

// Public methods are wrapped so audio problems can never break the game.
const safe = (fn, fallback) => (...args) => {
  try {
    return fn(...args);
  } catch {
    return fallback;
  }
};

const live = () => (ctx && !muted && ctx.state === 'running' ? ctx : null);
const mtof = (midi) => 440 * 2 ** ((midi - 69) / 12);
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, fallback) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);

// ---------------------------------------------------------------------------
// Context and shared resources
// ---------------------------------------------------------------------------

function createContext() {
  const AC = hasWindow ? window.AudioContext || window.webkitAudioContext : null;
  if (!AC) return false;

  const c = new AC();
  const comp = c.createDynamicsCompressor();
  // Limiter-like settings: the compressor's automatic makeup gain otherwise lets stacked hits clip.
  comp.threshold.value = -24;
  comp.knee.value = 0;
  comp.ratio.value = 20;
  comp.attack.value = 0.001;
  comp.release.value = 0.25;
  comp.connect(c.destination);

  const out = c.createGain();
  out.gain.value = muted ? 0 : MASTER_VOLUME;
  out.connect(comp);

  const len = Math.floor(c.sampleRate * 2);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

  // Decaying stereo noise impulse response gives an "arena" reverb tail.
  const irLen = Math.floor(c.sampleRate * REVERB_SECONDS);
  const ir = c.createBuffer(2, irLen, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / irLen) ** 3;
  }
  const conv = c.createConvolver();
  conv.buffer = ir;
  conv.connect(out);

  c.onstatechange = onStateChange;
  ctx = c;
  master = out;
  noiseBuf = buf;
  reverbIn = conv;
  return true;
}

function onStateChange() {
  try {
    if (ctx && ctx.state === 'running') removeGestureListeners();
    syncMusic();
  } catch {
    // Ignore: state changes are best effort.
  }
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

function gainNode(c, value, dest) {
  const g = c.createGain();
  g.gain.value = value;
  if (dest) g.connect(dest);
  return g;
}

// Exponential attack/decay envelope, ideal for percussive sounds.
function perc(c, t, peak, attack, decay, dest) {
  const g = c.createGain();
  g.gain.setValueAtTime(MIN_GAIN, t);
  g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.001), t + attack);
  g.gain.exponentialRampToValueAtTime(MIN_GAIN, t + attack + decay);
  g.connect(dest);
  return g;
}

// Linear attack / sustain / release envelope for held tones.
function hold(c, t, peak, attack, sustain, release, dest) {
  const g = c.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setValueAtTime(peak, t + attack + sustain);
  g.gain.linearRampToValueAtTime(0, t + attack + sustain + release);
  g.connect(dest);
  return g;
}

function osc(c, type, freq, t, end, dest, detune = 0) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (detune) o.detune.setValueAtTime(detune, t);
  o.connect(dest);
  o.start(t);
  o.stop(end);
  return o;
}

function noise(c, t, end, dest) {
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  src.connect(dest);
  src.start(t, Math.random() * noiseBuf.duration);
  src.stop(end);
  return src;
}

function filter(c, type, freq, q, t, dest) {
  const f = c.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  f.Q.setValueAtTime(q, t);
  f.connect(dest);
  return f;
}

function stopAt(node, when) {
  try {
    node.stop(when);
  } catch {
    // Already stopped.
  }
}

// Output that feeds both the dry mix and the shared reverb.
function withVerb(c, amount) {
  const out = gainNode(c, 1, master);
  out.connect(gainNode(c, amount, reverbIn));
  return out;
}

// Sine with a fast pitch drop: kick drums, body blows, booms.
function thump(c, t, peak, f0, f1, drop, decay, dest) {
  const o = osc(c, 'sine', f0, t, t + decay + 0.05, perc(c, t, peak, 0.002, decay, dest));
  o.frequency.exponentialRampToValueAtTime(f1, t + drop);
}

// Filtered noise hit: cracks, hats, snares, rumbles. Returns the filter for extra automation.
function burst(c, t, peak, type, freq, q, decay, dest) {
  const f = filter(c, type, freq, q, t, perc(c, t, peak, 0.001, decay, dest));
  noise(c, t, t + decay + 0.03, f);
  return f;
}

function ding(c, t, midi, decay) {
  const f = mtof(midi);
  osc(c, 'sine', f, t, t + decay + 0.05, perc(c, t, 0.25, 0.002, decay, master));
  osc(c, 'square', f, t, t + decay * 0.5 + 0.05, perc(c, t, 0.05, 0.002, decay * 0.5, master));
  osc(c, 'sine', f * 2.76, t, t + decay * 0.3 + 0.05, perc(c, t, 0.06, 0.001, decay * 0.3, master));
}

function brass(c, t, midi, len, dest, peak = 0.11) {
  const env = hold(c, t, peak, 0.012, len, 0.12, dest);
  osc(c, 'sawtooth', mtof(midi), t, t + len + 0.15, env, -6);
  osc(c, 'square', mtof(midi), t, t + len + 0.15, env, 6);
}

// ---------------------------------------------------------------------------
// Music: 90s arcade fighting-game techno / breakbeat on a 16th-note lookahead scheduler
// ---------------------------------------------------------------------------

const _ = null;
const ROOTS = [45, 45, 41, 40]; // A2 A2 F2 E2: A minor, ending on the dominant
const RIFF = [0, _, 0, 12, _, 0, 10, 12, 0, _, 0, 12, _, 3, 5, 7];
const RIFF_TURN = [0, _, 0, 12, _, 0, 12, _, 0, _, 1, 13, 1, _, 13, 12];
const STABS = { 0: [57, 60, 64], 2: [53, 57, 60] }; // Am, F
const KICKS = [[0, 4, 8, 12], [0, 4, 8, 10, 12]];
const GHOST_SNARES = [7, 15];
const STEPS = 64;

const beat = { on: false, timer: null, bus: null, step: 0, next: 0, bpm: 110, target: 110 };

function drumKick(c, t, peak, dest) {
  thump(c, t, peak, 150, 45, 0.1, 0.22, dest);
  burst(c, t, peak * 0.25, 'highpass', 3000, 0.7, 0.008, dest);
}

function snare(c, t, peak, dest) {
  burst(c, t, peak, 'bandpass', 1900, 0.8, 0.14, dest);
  const body = osc(c, 'triangle', 220, t, t + 0.1, perc(c, t, peak * 0.6, 0.001, 0.07, dest));
  body.frequency.exponentialRampToValueAtTime(160, t + 0.07);
}

function bassNote(c, t, freq, len, dest) {
  const lp = filter(c, 'lowpass', 2200, 7, t, perc(c, t, 0.09, 0.004, len, dest));
  lp.frequency.exponentialRampToValueAtTime(300, t + len);
  osc(c, 'sawtooth', freq, t, t + len + 0.02, lp);
  osc(c, 'square', freq, t, t + len + 0.02, lp, 7);
}

function stab(c, t, notes, dest) {
  const lp = filter(c, 'lowpass', 3000, 1, t, perc(c, t, 0.04, 0.005, 0.28, dest));
  lp.frequency.exponentialRampToValueAtTime(600, t + 0.28);
  for (const m of notes) osc(c, 'sawtooth', mtof(m), t, t + 0.32, lp, rand(-8, 8));
}

function playStep(c, dest, step, t, dur) {
  const bar = (step >> 4) & 3;
  const pos = step & 15;

  const offset = (bar === 3 ? RIFF_TURN : RIFF)[pos];
  if (offset !== null) bassNote(c, t, mtof(ROOTS[bar] + offset), dur * 0.9, dest);
  if (pos === 0 && STABS[bar]) stab(c, t, STABS[bar], dest);

  if (KICKS[bar & 1].includes(pos)) drumKick(c, t, 0.45, dest);
  if (pos === 4 || pos === 12) snare(c, t, 0.25, dest);
  else if (bar & 1 && GHOST_SNARES.includes(pos)) snare(c, t, 0.07, dest);

  if (pos % 4 === 2) burst(c, t, 0.16, 'highpass', 7000, 0.8, 0.09, dest);
  else burst(c, t, pos % 2 ? 0.045 : 0.08, 'highpass', 8000, 0.8, 0.03, dest);
}

function scheduleMusic() {
  const c = ctx;
  const dest = beat.bus;
  if (!c || !dest) return;
  const now = c.currentTime;
  // Resync instead of firing a burst of stale notes after a throttled background tab.
  if (beat.next < now - 0.05) beat.next = now + 0.02;
  while (beat.next < now + SCHEDULE_AHEAD) {
    const dur = 60 / beat.bpm / 4;
    playStep(c, dest, beat.step, beat.next, dur);
    beat.next += dur;
    beat.step = (beat.step + 1) % STEPS;
    if (beat.bpm !== beat.target) {
      beat.bpm += (beat.target - beat.bpm) * 0.06;
      if (Math.abs(beat.target - beat.bpm) < 0.3) beat.bpm = beat.target;
    }
  }
}

function startScheduler() {
  if (beat.timer || !live()) return;
  beat.bus = gainNode(ctx, MUSIC_VOLUME, master);
  beat.step = 0;
  beat.next = ctx.currentTime + 0.05;
  beat.timer = setInterval(() => {
    try {
      scheduleMusic();
    } catch {
      // Keep the loop alive.
    }
  }, LOOKAHEAD_MS);
  scheduleMusic();
}

function stopScheduler() {
  if (beat.timer) {
    clearInterval(beat.timer);
    beat.timer = null;
  }
  const bus = beat.bus;
  if (!bus) return;
  beat.bus = null;
  try {
    bus.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    setTimeout(() => {
      try {
        bus.disconnect();
      } catch {
        // Already disconnected.
      }
    }, 300);
  } catch {
    // Context gone.
  }
}

function syncMusic() {
  if (beat.on && live()) startScheduler();
  else stopScheduler();
}

// ---------------------------------------------------------------------------
// Announcer (speech synthesis)
// ---------------------------------------------------------------------------

let voiceCache = null;
let speechTimer = null;
let utterance = null; // Held so Chrome doesn't garbage-collect it mid-sentence.

function speech() {
  return hasWindow && window.speechSynthesis && window.SpeechSynthesisUtterance
    ? window.speechSynthesis
    : null;
}

function pickVoice(synth) {
  if (voiceCache) return voiceCache;
  let best = null;
  let bestScore = 0;
  for (const v of synth.getVoices() || []) {
    if (!/^en/i.test(v.lang || '')) continue;
    let score = 1;
    if (/^en[-_](us|gb)/i.test(v.lang)) score += 1;
    if (/\bmale\b|daniel|alex|fred|david|george|guy|ryan|arthur/i.test(v.name || '')) score += 2;
    if (score > bestScore) {
      best = v;
      bestScore = score;
    }
  }
  voiceCache = best;
  return best;
}

function cancelSpeech() {
  if (speechTimer) {
    clearTimeout(speechTimer);
    speechTimer = null;
  }
  utterance = null;
  const synth = speech();
  if (synth) synth.cancel();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Synthesized retro arcade sound effects, background music and announcer.
 *
 * Every method is safe to call at any time: it silently does nothing when the
 * Web Audio API is unavailable, the AudioContext is not yet unlocked by a user
 * gesture, or sound is muted.
 *
 * - `unlock()` creates/resumes the AudioContext (also done automatically on the
 *   first pointerdown/keydown/touchend).
 * - `setMuted`/`isMuted` ('sfx_muted'), `setClicky`/`isClicky` ('sfx_clicky') and
 *   `setAnnouncer`/`isAnnouncer` ('sfx_announcer') persist to localStorage.
 * - One-shot effects: `key`, `error`, `tick(urgent)`, `heartbeat(intensity 0..1)`,
 *   `beep(n)`, `go`, `siren`, `whoosh`, `explosion`, `jackpot`, `coin`, `cymbal`,
 *   `fanfare`, `shatter`, `powerup`, `hit`, `thunder`, `punch`, `kick`, `block`, `ko`.
 * - `drumroll(ms = 2000)` returns a `stop()` function that ends the roll early.
 * - `announce(text, { pitch = 0.3, rate = 0.85, volume = 1 })` speaks via
 *   speechSynthesis, cancelling any announcement in progress.
 * - `music.start()/stop()/setTempo(bpm)/isPlaying()` control the looping
 *   background beat; `isPlaying()` reports whether music is switched on, even
 *   while muted or waiting for unlock (it starts as soon as audio is available).
 */
export const sound = {
  unlock: safe(() => {
    if (!ctx && !createContext()) return;
    if (ctx.state !== 'running' && ctx.state !== 'closed') {
      // Playing a silent buffer inside the gesture unlocks audio on iOS.
      const blank = ctx.createBufferSource();
      blank.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      blank.connect(ctx.destination);
      blank.start(0);
      const pending = ctx.resume();
      if (pending && typeof pending.then === 'function') pending.then(onStateChange, noop);
    }
    onStateChange();
  }),

  setMuted: safe((value) => {
    muted = !!value;
    writeFlag(STORE_MUTED, muted);
    if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME, ctx.currentTime, 0.015);
    if (muted) cancelSpeech();
    syncMusic();
  }),
  isMuted: () => muted,

  setClicky: safe((value) => {
    clicky = !!value;
    writeFlag(STORE_CLICKY, clicky);
  }),
  isClicky: () => clicky,

  setAnnouncer: safe((value) => {
    announcer = !!value;
    writeFlag(STORE_ANNOUNCER, announcer);
    if (!announcer) cancelSpeech();
  }),
  isAnnouncer: () => announcer,

  key: safe(() => {
    const c = clicky && live();
    if (!c) return;
    const t = c.currentTime;
    const vol = 0.12 * rand(0.75, 1.2);
    const pitch = rand(0.85, 1.15);
    const src = c.createBufferSource();
    const bp = c.createBiquadFilter();
    const g = c.createGain();
    src.buffer = noiseBuf;
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(3800 * pitch, t); // switch click
    bp.frequency.setValueAtTime(1500 * pitch, t + 0.012); // bottom-out
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(vol * 0.04, t + 0.011);
    g.gain.setValueAtTime(vol * 0.6, t + 0.013);
    g.gain.exponentialRampToValueAtTime(MIN_GAIN, t + 0.045);
    src.connect(bp);
    bp.connect(g);
    g.connect(master);
    src.start(t, Math.random() * 1.9);
    src.stop(t + 0.05);
  }),

  error: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const env = hold(c, t, 0.2, 0.004, 0.05, 0.026, filter(c, 'lowpass', 900, 1, t, master));
    osc(c, 'square', 92, t, t + 0.09, env);
    osc(c, 'sawtooth', 97, t, t + 0.09, env);
  }),

  tick: safe((urgent = false) => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const hot = urgent === true;
    const g = perc(c, t, hot ? 0.16 : 0.06, 0.001, hot ? 0.07 : 0.045, master);
    osc(c, hot ? 'square' : 'triangle', hot ? 2000 : 1250, t, t + 0.1,
      hot ? filter(c, 'lowpass', 4500, 1, t, g) : g);
    burst(c, t, hot ? 0.16 : 0.07, 'highpass', 5000, 0.7, 0.012, master);
  }),

  heartbeat: safe((intensity = 1) => {
    const c = live();
    const k = clamp(num(intensity, 0), 0, 1);
    if (!c || k <= 0) return;
    const t = c.currentTime;
    thump(c, t, 0.32 * k, 95, 42, 0.12, 0.2, master);
    burst(c, t, 0.45 * k, 'lowpass', 220, 1, 0.06, master);
    thump(c, t + 0.19, 0.25 * k, 85, 38, 0.12, 0.22, master);
    burst(c, t + 0.19, 0.35 * k, 'lowpass', 200, 1, 0.07, master);
  }),

  beep: safe((n = 3) => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    // 3 -> C5, 2 -> E5, 1 -> G5
    const f = mtof(72 + clamp(Math.round((3 - num(n, 3)) * 3.5), -24, 24));
    const env = hold(c, t, 0.2, 0.004, 0.13, 0.05, filter(c, 'lowpass', 3500, 0.7, t, master));
    osc(c, 'square', f, t, t + 0.2, env);
    osc(c, 'sine', f / 2, t, t + 0.2, env);
  }),

  go: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const lp = filter(c, 'lowpass', 7000, 2, t, master);
    lp.frequency.exponentialRampToValueAtTime(900, t + 0.6);
    const env = hold(c, t, 0.08, 0.006, 0.18, 0.5, lp);
    for (const m of [60, 67, 72, 76, 79]) {
      osc(c, 'sawtooth', mtof(m), t, t + 0.75, env, -8);
      osc(c, 'square', mtof(m), t, t + 0.75, env, 8);
    }
    thump(c, t, 0.9, 150, 45, 0.11, 0.25, master);
    burst(c, t, 0.3, 'highpass', 4000, 0.7, 0.5, master);
  }),

  siren: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const dur = 1.2;
    const env = hold(c, t, 0.13, 0.04, dur - 0.14, 0.1, filter(c, 'lowpass', 2800, 0.8, t, master));
    for (const [type, ratio] of [['sawtooth', 1], ['square', 1.012]]) {
      const o = osc(c, type, 620 * ratio, t, t + dur + 0.02, env);
      for (let i = 1; i <= 4; i++) o.frequency.linearRampToValueAtTime((i % 2 ? 1250 : 620) * ratio, t + i * 0.3);
    }
  }),

  whoosh: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    let out = master;
    if (typeof c.createStereoPanner === 'function') {
      const pan = c.createStereoPanner();
      pan.pan.setValueAtTime(-0.8, t);
      pan.pan.linearRampToValueAtTime(0.8, t + 0.4);
      pan.connect(master);
      out = pan;
    }
    const bp = filter(c, 'bandpass', 300, 1.8, t, perc(c, t, 0.7, 0.16, 0.26, out));
    bp.frequency.exponentialRampToValueAtTime(5000, t + 0.28);
    bp.frequency.exponentialRampToValueAtTime(1800, t + 0.42);
    noise(c, t, t + 0.45, bp);
  }),

  explosion: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const out = withVerb(c, 0.35);
    thump(c, t, 1, 120, 28, 0.9, 1.1, out);
    const rumble = burst(c, t, 1.4, 'lowpass', 4000, 0.7, 1.6, out);
    rumble.frequency.exponentialRampToValueAtTime(140, t + 1.4);
    burst(c, t, 0.45, 'bandpass', 1200, 0.6, 0.18, out);
  }),

  jackpot: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    ding(c, t, 88, 0.35); // E6
    ding(c, t + 0.13, 93, 0.7); // A6
  }),

  coin: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const o = osc(c, 'square', 987.77, t, t + 0.075, perc(c, t, 0.035, 0.001, 0.07, master));
    o.frequency.setValueAtTime(1318.51, t + 0.03);
  }),

  drumroll: safe((ms = 2000) => {
    const c = live();
    if (!c) return noop;
    const t0 = c.currentTime;
    const dur = clamp(num(ms, 2000) / 1000, 0.05, 30);
    const end = t0 + dur;
    const stroke = 1 / 26;

    const g = c.createGain();
    g.connect(master);
    g.gain.setValueAtTime(MIN_GAIN, t0);
    for (let s = t0, i = 0; s < end; s += stroke, i++) {
      const p = (s - t0) / dur;
      const amp = (0.08 + 0.42 * p * p) * (i % 2 ? 0.8 : 1) * rand(0.9, 1.1);
      g.gain.setValueAtTime(amp, s);
      g.gain.exponentialRampToValueAtTime(amp * 0.12, s + stroke * 0.9);
    }
    g.gain.exponentialRampToValueAtTime(MIN_GAIN, end + 0.08);

    const src = noise(c, t0, end + 0.1, filter(c, 'bandpass', 2400, 0.7, t0, g));
    const body = osc(c, 'triangle', 185, t0, end + 0.1, gainNode(c, 0.35, g));

    let done = false;
    src.onended = () => {
      done = true;
      g.disconnect();
    };
    return () => {
      if (done) return;
      done = true;
      try {
        const now = c.currentTime;
        if (typeof g.gain.cancelAndHoldAtTime === 'function') g.gain.cancelAndHoldAtTime(now);
        else g.gain.cancelScheduledValues(now);
        g.gain.setTargetAtTime(0, now, 0.015);
        stopAt(src, now + 0.1);
        stopAt(body, now + 0.1);
      } catch {
        // Context gone.
      }
    };
  }, noop),

  cymbal: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    burst(c, t, 0.35, 'highpass', 5000, 0.5, 1.8, master);
    const metal = filter(c, 'highpass', 7000, 0.7, t, perc(c, t, 0.12, 0.002, 1.2, master));
    for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) osc(c, 'square', f * rand(0.98, 1.02), t, t + 1.3, metal);
  }),

  fanfare: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const lp = filter(c, 'lowpass', 4200, 0.8, t, master);
    for (const [dt, m, len] of [[0, 67, 0.1], [0.11, 72, 0.1], [0.22, 76, 0.1], [0.33, 79, 0.12], [0.48, 84, 0.7]]) {
      brass(c, t + dt, m, len, lp);
    }
    for (const m of [60, 64, 67]) brass(c, t + 0.48, m, 0.7, lp, 0.05);
  }),

  shatter: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    burst(c, t, 0.4, 'highpass', 3000, 0.8, 0.35, master);
    for (let i = 0; i < 14; i++) {
      const s = t + Math.random() ** 2 * 0.45;
      const d = rand(0.04, 0.16);
      const g = perc(c, s, rand(0.05, 0.12), 0.001, d, master);
      osc(c, Math.random() < 0.5 ? 'sine' : 'triangle', rand(2200, 7700), s, s + d + 0.02, g);
    }
  }),

  powerup: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const env = perc(c, t, 0.18, 0.004, 0.32, filter(c, 'lowpass', 6000, 0.7, t, master));
    const wobble = gainNode(c, 90);
    osc(c, 'sine', 38, t, t + 0.36, wobble);
    for (const ratio of [1, 1.5]) {
      const o = osc(c, 'square', 300 * ratio, t, t + 0.36, env);
      o.frequency.linearRampToValueAtTime(2400 * ratio, t + 0.06);
      o.frequency.exponentialRampToValueAtTime(130 * ratio, t + 0.32);
      wobble.connect(o.frequency);
    }
    burst(c, t, 0.25, 'highpass', 6000, 0.7, 0.05, master);
  }),

  hit: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const dur = 0.65;
    const lp = filter(c, 'lowpass', 2400, 3, t, master);
    lp.frequency.exponentialRampToValueAtTime(260, t + dur);
    const env = hold(c, t, 0.2, 0.005, dur - 0.17, 0.15, lp);
    const wobble = gainNode(c, 50);
    wobble.gain.setValueAtTime(50, t);
    wobble.gain.linearRampToValueAtTime(12, t + dur);
    osc(c, 'sine', 11, t, t + dur + 0.02, wobble);
    for (const [type, f] of [['sawtooth', 560], ['square', 280]]) {
      const o = osc(c, type, f, t, t + dur + 0.02, env);
      o.frequency.exponentialRampToValueAtTime(f / 4, t + dur);
      wobble.connect(o.frequency);
    }
    thump(c, t, 0.7, 180, 50, 0.08, 0.15, master);
  }),

  thunder: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const dur = 2.2;
    burst(c, t, 0.6, 'highpass', 900, 0.6, 0.3, master);

    const g = c.createGain();
    g.connect(withVerb(c, 0.3));
    g.gain.setValueAtTime(MIN_GAIN, t);
    for (const [at, level] of [[0.08, 1], [0.4, 0.45], [0.6, 0.85], [0.95, 0.4], [1.25, 0.6], [1.7, 0.2]]) {
      g.gain.exponentialRampToValueAtTime(3.2 * level * rand(0.8, 1.1), t + at);
    }
    g.gain.exponentialRampToValueAtTime(MIN_GAIN, t + dur);
    const lp = filter(c, 'lowpass', 500, 1.5, t, g);
    for (let s = 0.1; s < dur; s += 0.1) lp.frequency.linearRampToValueAtTime(rand(110, 160 + 450 * (1 - s / dur)), t + s);
    noise(c, t, t + dur + 0.05, lp);
    thump(c, t, 0.7, 70, 30, 1.2, 1.8, master);
  }),

  punch: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const p = rand(0.92, 1.08);
    thump(c, t, 1, 170 * p, 50 * p, 0.07, 0.16, master);
    burst(c, t, 0.9, 'bandpass', 1600 * p, 0.9, 0.05, master);
    burst(c, t, 0.35, 'highpass', 4000, 0.7, 0.02, master);
  }),

  kick: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const p = rand(0.92, 1.08);
    const out = withVerb(c, 0.2);
    thump(c, t, 1, 140 * p, 38 * p, 0.12, 0.32, out);
    burst(c, t, 1, 'lowpass', 2500 * p, 0.8, 0.12, out);
    burst(c, t, 0.45, 'bandpass', 3000 * p, 1, 0.04, out);
  }),

  block: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const p = rand(0.97, 1.03);
    const out = withVerb(c, 0.3);
    for (const [f, decay] of [[540, 0.5], [1247, 0.38], [1870, 0.3], [2753, 0.24], [3412, 0.2], [4520, 0.14]]) {
      const d = decay * rand(0.9, 1.1);
      osc(c, 'triangle', f * p, t, t + d + 0.05, perc(c, t, 0.09, 0.001, d, out));
    }
    burst(c, t, 0.5, 'bandpass', 3200, 1.2, 0.04, out);
  }),

  ko: safe(() => {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const out = withVerb(c, 0.9);
    thump(c, t, 1, 90, 22, 0.9, 1.6, out);
    const rumble = burst(c, t, 1.4, 'lowpass', 3000, 0.7, 1.2, out);
    rumble.frequency.exponentialRampToValueAtTime(90, t + 1.2);
    burst(c, t, 0.7, 'bandpass', 900, 0.6, 0.25, out);
    burst(c, t, 0.4, 'highpass', 3000, 0.7, 0.08, out);
  }),

  announce: safe((text, opts) => {
    const synth = speech();
    const line = text == null ? '' : String(text).trim();
    if (!synth || muted || !announcer || !line) return;
    const o = opts || {};
    const busy = synth.speaking || synth.pending;
    cancelSpeech();

    const u = new window.SpeechSynthesisUtterance(line);
    u.pitch = clamp(num(o.pitch, 0.3), 0, 2);
    u.rate = clamp(num(o.rate, 0.85), 0.1, 10);
    u.volume = clamp(num(o.volume, 1), 0, 1);
    const voice = pickVoice(synth);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    } else {
      u.lang = 'en-US';
    }
    u.onend = u.onerror = () => {
      if (utterance === u) utterance = null;
    };
    utterance = u;

    // Chrome may drop an utterance queued in the same tick as cancel().
    if (!busy) {
      synth.speak(u);
      return;
    }
    speechTimer = setTimeout(() => {
      speechTimer = null;
      try {
        if (utterance === u && !muted && announcer) synth.speak(u);
      } catch {
        // Speech unavailable.
      }
    }, 50);
  }),

  music: {
    start: safe(() => {
      beat.on = true;
      syncMusic();
    }),
    stop: safe(() => {
      beat.on = false;
      stopScheduler();
    }),
    setTempo: safe((bpm) => {
      const value = num(bpm, NaN);
      if (Number.isNaN(value)) return;
      beat.target = clamp(value, 60, 240);
      if (!beat.timer) beat.bpm = beat.target;
    }),
    isPlaying: () => beat.on,
  },
};

if (hasWindow && typeof window.addEventListener === 'function') {
  const events = ['pointerdown', 'keydown', 'touchend'];
  const onGesture = () => sound.unlock();
  for (const type of events) window.addEventListener(type, onGesture, { capture: true, passive: true });
  removeGestureListeners = () => {
    for (const type of events) window.removeEventListener(type, onGesture, { capture: true });
    removeGestureListeners = noop;
  };
}

try {
  const synth = speech();
  if (synth && typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', () => {
      voiceCache = null;
    });
  }
} catch {
  // Speech synthesis unavailable.
}

export default sound;
