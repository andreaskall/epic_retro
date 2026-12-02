// Monkeytype-style typing field: you type straight "on top of" the code.
// A hidden textarea captures input; a <pre> renders every character as correct / wrong / todo.
// Indentation is automatic and never scored, Tab inserts spaces, and the caret always stays at the end.
import { esc, normalize } from './util.js';

const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function indentOf(line) {
    return (line.match(/^\s*/) || [''])[0];
}

export class TypingField {
    constructor(root, handlers = {}) {
        this.root = root;
        this.handlers = handlers;
        root.classList.add('tf');
        root.innerHTML = `
            <pre class="tf-view" aria-hidden="true"></pre>
            <textarea class="tf-input" spellcheck="false" autocomplete="off" autocorrect="off"
                      autocapitalize="off" aria-label="Type the code here"></textarea>`;
        this.view = root.querySelector('.tf-view');
        this.input = root.querySelector('.tf-input');
        this.ghostCode = '';
        this.answer = '';
        this.enabled = false;
        this.frozen = false;
        this.blind = false;
        this.marker = null;
        this.backspaces = 0;
        this.keyTimes = [];
        this.last = { correct: 0, errors: 0, typed: '' };
        this.stats = { typed: 0, correct: 0, errors: 0, accuracy: 100, progress: 0, pos: 0, complete: false };

        this.input.addEventListener('keydown', (e) => this.onKeyDown(e));
        this.input.addEventListener('input', () => this.onInput());
        this.input.addEventListener('paste', (e) => { e.preventDefault(); handlers.onPaste && handlers.onPaste(); });
        this.input.addEventListener('drop', (e) => e.preventDefault());
        for (const ev of ['click', 'select', 'focus']) this.input.addEventListener(ev, () => this.caretToEnd());
        root.addEventListener('mousedown', (e) => { e.preventDefault(); this.focus(); });
    }

    setSnippet({ code, answer }) {
        this.ghostCode = code || '';
        this.answer = answer || code || '';
        this.expLines = this.answer.split('\n');
        this.ghostLines = this.ghostCode.split('\n');
        if (this.ghostLines.length !== this.expLines.length) this.ghostLines = this.expLines;
        this.answerNorm = normalize(this.answer);
        this.input.value = '';
        this.backspaces = 0;
        this.keyTimes = [];
        this.marker = null;
        this.blind = false;
        this.last = { correct: 0, errors: 0, typed: '' };
        this.render();
    }

    setValue(text) {
        this.input.value = text || '';
        this.last.typed = this.input.value;
        this.render();
    }

    get value() {
        return this.input.value;
    }

    setEnabled(on) {
        this.enabled = on;
        this.input.readOnly = !on;
        this.root.classList.toggle('tf-disabled', !on);
        if (on) this.focus();
    }

    setFrozen(on) {
        this.frozen = on;
        this.root.classList.toggle('tf-frozen', on);
    }

    setBlind(on) {
        this.blind = on;
        this.render();
    }

    /** Show where another fighter is (position in normalized characters). */
    setMarker(pos, label) {
        this.marker = pos === null || pos === undefined ? null : { pos, label };
        this.render();
    }

    focus() {
        if (this.enabled) this.input.focus({ preventScroll: true });
    }

    caretToEnd() {
        const end = this.input.value.length;
        if (this.input.selectionStart !== end || this.input.selectionEnd !== end) this.input.setSelectionRange(end, end);
    }

    insert(text) {
        this.caretToEnd();
        this.input.setRangeText(text, this.input.selectionStart, this.input.selectionEnd, 'end');
        this.onInput();
    }

    onKeyDown(e) {
        if (e.ctrlKey && e.key === 'Enter') return;
        if (!this.enabled || this.frozen) {
            if (!e.ctrlKey && !e.metaKey) e.preventDefault();
            return;
        }
        if (NAV_KEYS.has(e.key)) {
            e.preventDefault();
            return;
        }
        if (e.key.length === 1 || e.key === 'Enter' || e.key === 'Tab') this.keyTimes.push(performance.now());
        if (e.key === 'Tab') {
            e.preventDefault();
            this.insert('    ');
        } else if (e.key === 'Enter') {
            e.preventDefault();
            // Auto-indent: drop the caret at the next expected line's indentation.
            const lineIdx = this.typedLines().length;
            this.insert('\n' + indentOf(this.ghostLines[lineIdx] || ''));
        } else if (e.key === 'Backspace') {
            this.backspaces++;
        }
    }

    onInput() {
        this.caretToEnd();
        const prev = this.last;
        this.render();
        const s = this.stats;
        const value = this.input.value;
        const grew = value.length > prev.typed.length && value.startsWith(prev.typed);
        if (grew && this.handlers.onKey) {
            const added = value.slice(prev.typed.length);
            if (s.errors > prev.errors) this.handlers.onKey(false, added);
            else if (s.correct > prev.correct) this.handlers.onKey(true, added);
            if (/[\s]/.test(added.slice(-1)) && s.errors === prev.errors && this.handlers.onWord) {
                const words = prev.typed.trimEnd().split(/\s+/);
                this.handlers.onWord((words[words.length - 1] || '').length);
            }
        }
        this.last = { correct: s.correct, errors: s.errors, typed: value };
        this.handlers.onInput && this.handlers.onInput(s);
        if (s.complete && this.handlers.onComplete) this.handlers.onComplete(s);
    }

    /** Typed lines with blank (whitespace-only) lines dropped, except the line being typed. */
    typedLines() {
        const lines = this.input.value.split('\n');
        return lines.filter((l, i) => i === lines.length - 1 || l.trim() !== '');
    }

    rhythm() {
        const gaps = [];
        for (let i = 1; i < this.keyTimes.length; i++) {
            const g = this.keyTimes[i] - this.keyTimes[i - 1];
            if (g < 2000) gaps.push(g);
        }
        if (gaps.length < 10) return { keys: this.keyTimes.length, cv: 1 };
        const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
        const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
        return { keys: this.keyTimes.length, cv: mean ? sd / mean : 1 };
    }

    markerAt() {
        if (!this.marker) return null;
        let p = this.marker.pos;
        for (let i = 0; i < this.expLines.length; i++) {
            const len = this.expLines[i].trim().length;
            if (p <= len) return { line: i, col: p };
            p -= len + 1;
        }
        return { line: this.expLines.length - 1, col: this.expLines[this.expLines.length - 1].trim().length };
    }

    render() {
        const typedLines = this.typedLines();
        const current = typedLines.length - 1;
        const marker = this.markerAt();
        let html = '';
        let typed = 0;
        let correct = 0;
        let errors = 0;
        const span = (cls, ch) => `<span class="${cls}">${ch === '\n' ? '' : esc(ch)}</span>`;
        const markerHtml = () => `<span class="tf-marker" data-label="${esc(this.marker.label)}"></span>`;

        for (let i = 0; i < this.expLines.length; i++) {
            const ghost = this.ghostLines[i];
            const indent = indentOf(ghost);
            const g = ghost.trim();
            const e = this.expLines[i].trim();
            html += `<span class="tf-indent">${esc(indent)}</span>`;
            let t = null;
            if (i < typedLines.length) {
                t = typedLines[i].replace(/^\s+/, '');
                if (i < current) t = t.trimEnd();
            }
            const len = Math.max(g.length, t ? t.length : 0);
            for (let k = 0; k <= len; k++) {
                if (marker && marker.line === i && marker.col === k) html += markerHtml();
                if (t !== null && i === current && k === t.length) html += '<span class="tf-caret"></span>';
                if (k === len) break;
                if (t !== null && k < t.length) {
                    typed++;
                    if (k < e.length && t[k] === e[k]) {
                        correct++;
                        html += span('ok', t[k]);
                    } else if (k < g.length) {
                        errors++;
                        html += span(g[k] === ' ' ? 'bad space' : 'bad', g[k]);
                    } else {
                        errors++;
                        html += span('bad extra', t[k]);
                    }
                } else if (t !== null && i < current) {
                    html += span('missed', g[k]);
                } else {
                    html += span(this.blind ? 'todo blind' : 'todo', g[k]);
                }
            }
            if (i < this.expLines.length - 1) html += '\n';
        }
        for (let i = this.expLines.length; i < typedLines.length; i++) {
            const t = typedLines[i].trim();
            typed += t.length;
            errors += t.length;
            html += '\n' + Array.from(t).map((ch) => span('bad extra', ch)).join('');
            if (i === current) html += '<span class="tf-caret"></span>';
        }
        this.view.innerHTML = html;

        const typedNorm = normalize(this.input.value);
        const expLen = this.answerNorm.length || 1;
        this.stats = {
            typed, correct, errors,
            accuracy: typed ? (correct / typed) * 100 : 100,
            progress: Math.min(1, typedNorm.length / expLen),
            pos: typedNorm.length,
            complete: typedNorm === this.answerNorm && typedNorm.length > 0,
        };
        const caret = this.view.querySelector('.tf-caret');
        if (caret) {
            const box = this.root.getBoundingClientRect();
            const c = caret.getBoundingClientRect();
            if (c.bottom > box.bottom - 24) this.root.scrollTop += c.bottom - box.bottom + 60;
            else if (c.top < box.top + 8) this.root.scrollTop -= box.top - c.top + 40;
        }
    }

    caretRect() {
        const caret = this.view.querySelector('.tf-caret');
        return (caret || this.view).getBoundingClientRect();
    }
}
