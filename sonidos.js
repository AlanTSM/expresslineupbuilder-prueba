/* ==========================================================================
   Haz tu alineación · sonidos (versión de prueba)
   Todos los sonidos se SINTETIZAN aquí mismo con la Web Audio API: no hay
   archivos de audio de terceros, así que no hay derechos de autor ni hace
   falta atribución (ver LICENCIA-SONIDOS.md).
   - Volumen bajo y sonidos muy cortos.
   - Solo suenan después de que la persona interactúe con la página
     (reglas de reproducción automática del navegador).
   - Botón para silenciar / activar; la elección se recuerda en el navegador.
   ========================================================================== */
(function () {
    'use strict';
    const KEY = 'elbPrueba:v1:sonido';
    const AC = window.AudioContext || window.webkitAudioContext;
    const MASTER = 0.42;                 // volumen general (bajo a propósito)
    let muted = false;
    try { muted = localStorage.getItem(KEY) === 'off'; } catch (e) { /* sin almacenamiento */ }
    let ctx = null, master = null, unlocked = false;
    const last = {};
    const stats = { played: [], suppressed: 0 };

    // ---- piezas básicas -------------------------------------------------
    function tone(c, out, t0, o) {
        const os = c.createOscillator(), g = c.createGain();
        os.type = o.type || 'sine';
        os.frequency.setValueAtTime(o.f, t0);
        if (o.f2) os.frequency.exponentialRampToValueAtTime(o.f2, t0 + o.d);
        const a = o.a || 0.006, v = o.v || 0.3;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(v, t0 + a);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);
        if (o.lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; os.connect(f); f.connect(g); } else os.connect(g);
        g.connect(out);
        os.start(t0);
        os.stop(t0 + o.d + 0.03);
    }
    function swish(c, out, t0, o) {
        const len = Math.max(1, Math.ceil(c.sampleRate * o.d));
        const buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        const s = c.createBufferSource(); s.buffer = buf;
        const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = o.q || 1.1;
        bp.frequency.setValueAtTime(o.f, t0);
        bp.frequency.exponentialRampToValueAtTime(o.f2, t0 + o.d);
        const g = c.createGain(), v = o.v || 0.2;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(v, t0 + o.d * 0.35);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);
        s.connect(bp); bp.connect(g); g.connect(out);
        s.start(t0);
    }
    const N = { C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, B5: 987.77, C6: 1046.5, D6: 1174.66, E6: 1318.51, G6: 1567.98 };

    // ---- catálogo de sonidos --------------------------------------------
    const S = {
        // clic suave (escudos, táctica, penaltis…)
        clic: (c, o, t) => { tone(c, o, t, { f: 620, f2: 880, d: 0.07, type: 'triangle', v: 0.22, lp: 3200 }); },
        // plantilla cargada: arpegio ascendente con destello
        cargada: (c, o, t) => {
            [N.C5, N.E5, N.G5, N.C6].forEach((f, i) => {
                tone(c, o, t + i * 0.075, { f, d: 0.22, type: 'sine', v: 0.2 });
                tone(c, o, t + i * 0.075, { f: f * 2, d: 0.14, type: 'sine', v: 0.05 });
            });
        },
        // coger a un jugador
        coger: (c, o, t) => { tone(c, o, t, { f: 420, f2: 760, d: 0.09, type: 'sine', v: 0.24 }); },
        // soltarlo en su sitio
        soltar: (c, o, t) => {
            tone(c, o, t, { f: 330, f2: 170, d: 0.11, type: 'sine', v: 0.32 });
            swish(c, o, t, { f: 1800, f2: 900, d: 0.04, v: 0.05, q: 0.8 });
        },
        // intercambio: swish + dos notas
        intercambio: (c, o, t) => {
            swish(c, o, t, { f: 500, f2: 2600, d: 0.16, v: 0.13 });
            tone(c, o, t + 0.07, { f: N.E5, d: 0.12, type: 'sine', v: 0.18 });
            tone(c, o, t + 0.14, { f: N.A5, d: 0.16, type: 'sine', v: 0.18 });
        },
        // añadir (condicional, etc.)
        anadir: (c, o, t) => {
            tone(c, o, t, { f: N.E5, d: 0.1, type: 'triangle', v: 0.2, lp: 4000 });
            tone(c, o, t + 0.08, { f: N.B5, d: 0.17, type: 'triangle', v: 0.2, lp: 4000 });
        },
        // quitar
        quitar: (c, o, t) => { tone(c, o, t, { f: 720, f2: 420, d: 0.12, type: 'triangle', v: 0.2, lp: 3000 }); },
        // elegir formación: barrido + acorde luminoso
        formacion: (c, o, t) => {
            swish(c, o, t, { f: 300, f2: 1900, d: 0.2, v: 0.1 });
            [N.G5, N.B5, N.D6].forEach((f, i) => tone(c, o, t + 0.1 + i * 0.03, { f, d: 0.3, type: 'sine', v: 0.13 }));
        },
        // alineación completa y válida
        exito: (c, o, t) => {
            [N.C5, N.E5, N.G5, N.C6].forEach((f, i) => tone(c, o, t + i * 0.06, { f, d: 0.16, type: 'triangle', v: 0.17, lp: 4500 }));
            [N.C6, N.E6, N.G6].forEach((f) => tone(c, o, t + 0.26, { f, d: 0.5, type: 'sine', v: 0.1 }));
        },
        // error o aviso: dos notas graves descendentes, sin estridencias
        error: (c, o, t) => {
            tone(c, o, t, { f: 330, f2: 300, d: 0.13, type: 'triangle', v: 0.22, lp: 1400 });
            tone(c, o, t + 0.12, { f: 247, f2: 220, d: 0.2, type: 'triangle', v: 0.22, lp: 1200 });
        },
        // deshacer: "rebobinado" corto
        deshacer: (c, o, t) => {
            tone(c, o, t, { f: 820, f2: 380, d: 0.15, type: 'sine', v: 0.22 });
            swish(c, o, t, { f: 2200, f2: 500, d: 0.13, v: 0.05 });
        },
        // empezar de nuevo / eliminar todo
        reiniciar: (c, o, t) => {
            swish(c, o, t, { f: 2400, f2: 220, d: 0.3, v: 0.13 });
            tone(c, o, t + 0.12, { f: 160, f2: 90, d: 0.22, type: 'sine', v: 0.3 });
        },
        // al activar el sonido
        activar: (c, o, t) => {
            tone(c, o, t, { f: N.G5, d: 0.09, type: 'sine', v: 0.2 });
            tone(c, o, t + 0.07, { f: N.D6, d: 0.16, type: 'sine', v: 0.2 });
        }
    };
    const SAME_GAP = { coger: 80, clic: 45 };

    function ensure() {
        if (!AC) return false;
        if (!ctx) {
            ctx = new AC();
            master = ctx.createGain();
            master.gain.value = MASTER;
            const comp = ctx.createDynamicsCompressor();
            master.connect(comp);
            comp.connect(ctx.destination);
        }
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        return true;
    }
    function unlock() { unlocked = true; ensure(); }
    ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, unlock, { capture: true, passive: true }));

    function play(name) {
        if (!S[name]) return false;
        if (muted || !unlocked || !AC) { stats.suppressed++; return false; }
        const now = performance.now();
        if (last[name] && now - last[name] < (SAME_GAP[name] || 30)) return false;
        last[name] = now;
        if (!ensure()) return false;
        try { S[name](ctx, master, ctx.currentTime + 0.01); } catch (e) { return false; }
        stats.played.push(name);
        if (stats.played.length > 200) stats.played.shift();
        return true;
    }

    // ---- silenciar / activar --------------------------------------------
    function applyToLegacyAudio() {
        ['selectSound', 'hoverSound', 'confirmationSound'].forEach((n) => {
            try { const a = window.eval(n); if (a && typeof a === 'object') a.muted = muted; } catch (e) { /* no existe */ }
        });
    }
    function paint() {
        const b = document.getElementById('soundToggle');
        if (!b) return;
        b.innerHTML = '<i class="fas ' + (muted ? 'fa-volume-xmark' : 'fa-volume-high') + '"></i>';
        b.title = muted ? 'Sonidos silenciados (clic para activarlos)' : 'Sonidos activados (clic para silenciarlos)';
        b.setAttribute('aria-pressed', muted ? 'true' : 'false');
        b.setAttribute('aria-label', b.title);
        b.classList.toggle('off', muted);
    }
    function setMuted(m) {
        muted = !!m;
        try { localStorage.setItem(KEY, muted ? 'off' : 'on'); } catch (e) { /* sin almacenamiento */ }
        applyToLegacyAudio();
        paint();
        if (!muted) { unlock(); play('activar'); }
    }
    function build() {
        if (document.getElementById('soundToggle')) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.id = 'soundToggle';
        b.addEventListener('click', () => setMuted(!muted));
        const anchor = document.getElementById('darkToggle');
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(b, anchor.nextSibling); else document.body.appendChild(b);
        paint();
        applyToLegacyAudio();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();

    // Para pruebas: renderiza un sonido sin sacarlo por los altavoces y mide su nivel
    function measure(name) {
        const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        const sr = 44100, oc = new OAC(1, sr * 1.5, sr);
        const g = oc.createGain(); g.gain.value = MASTER; g.connect(oc.destination);
        S[name](oc, g, 0.01);
        return oc.startRendering().then((buf) => {
            const d = buf.getChannelData(0); let peak = 0, last = 0;
            for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; if (a > 0.002) last = i; }
            return { name, peak: +peak.toFixed(3), seconds: +(last / sr).toFixed(2) };
        });
    }
    window.elbSound = { play, setMuted, get muted() { return muted; }, get unlocked() { return unlocked; }, stats, names: Object.keys(S), measure };
})();
