/* ==========================================================================
   Haz tu alineación · mejoras (versión de prueba)
   - Escudos que cargan la plantilla desde la base de datos de jugadores (h85)
   - «Ver campo» con vista de pájaro desde detrás de la portería
   - Arrastrar y soltar jugadores (ratón y táctil) con transcripción en directo
   - Renumeración automática de condicionales, comprobación en directo,
     guardado automático por equipo y deshacer
   ========================================================================== */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const H85_URL = 'https://www.tusoccermanager.com/h85-playerdb-html';
    const STORE_PREFIX = 'elbPrueba:v1:';
    const POS_COLORS = { GK: '#ef4444', DF: '#3b82f6', DM: '#8b5cf6', MF: '#10b981', AM: '#f59e0b', FW: '#ec4899' };
    const POS_NAMES = { GK: 'Portero', DF: 'Defensa', DM: 'Pivote', MF: 'Centrocampista', AM: 'Mediapunta', FW: 'Delantero' };
    const Y_DEF = { GK: 5, DF: 20, DM: 34, MF: 48.5, AM: 63, FW: 80 };
    const BANDS = [['GK', -3, 11], ['DF', 11, 27], ['DM', 27, 41], ['MF', 41, 56], ['AM', 56, 71], ['FW', 71, 104]];

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const snd = (n) => { if (window.elbSound) window.elbSound.play(n); };
    let validOk = null;          // estado anterior de la comprobación (para los sonidos de éxito/aviso)

    // Códigos de equipo (ajx, juv, pen...) a partir de los enlaces de Dropbox ya existentes
    const TEAM_INFO = {};
    europeTeams.concat(americaTeams).forEach((t) => {
        const m = /preview=([a-z0-9]+)\.txt/i.exec(t.url);
        TEAM_INFO[norm(t.name)] = { name: t.name, code: m ? m[1].toLowerCase() : '' };
    });

    let currentTeam = null;      // { name, code, mundial }
    let pendingTeam = null;      // equipo elegido con un escudo, antes de procesar
    let pendingKeep = null;      // estado a conservar al recargar
    let stateReady = false;      // evita guardar mientras se carga una plantilla
    let customX = {};            // posición lateral (metros) elegida al arrastrar
    let lastLayout = {};         // posición dibujada de cada titular
    let undoStack = [];
    let trackDepth = 0;
    let geo = null;
    let lastBgKey = '';
    let drag = null;

    // ------------------------------------------------------------------
    // Base de datos de jugadores (h85)
    // ------------------------------------------------------------------
    let h85Cache = null, h85Promise = null;
    function parseH85(text) {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        const pre = doc.querySelector('pre');
        if (!pre) throw new Error('La página no contiene la base de datos');
        const dateRe = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
        const all = (doc.body ? doc.body.textContent : text).split('\n').map((s) => s.trim()).filter(Boolean);
        const last = all.length ? all[all.length - 1] : '';
        const lines = pre.textContent.replace(/\r/g, '').split('\n');
        const names = [];
        let i = 0;
        while (i < lines.length && !lines[i].startsWith('Name')) {
            const l = lines[i].trim();
            if (l && !dateRe.test(l)) names.push(l);
            i++;
        }
        const blocks = [];
        let cur = null;
        for (; i < lines.length; i++) {
            const l = lines[i];
            if (l.startsWith('Name')) { cur = [l]; blocks.push(cur); continue; }
            if (cur && l.trim() && !dateRe.test(l.trim())) cur.push(l);
        }
        if (!names.length || names.length !== blocks.length) throw new Error('Formato inesperado (' + names.length + ' equipos / ' + blocks.length + ' plantillas)');
        const teams = names.map((name, k) => ({
            name,
            block: blocks[k].join('\n'),
            names: new Set(blocks[k].slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 27).map((p) => p[0]))
        }));
        const byName = new Map(teams.map((t) => [norm(t.name), t]));
        return { teams, byName, date: dateRe.test(last) ? last : null };
    }
    function getH85(force) {
        if (!force && h85Cache) return Promise.resolve(h85Cache);
        if (!force && h85Promise) return h85Promise;
        h85Promise = fetch(H85_URL, force ? { cache: 'no-store' } : {})
            .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
            .then(parseH85)
            .then((db) => { h85Cache = db; showH85Date(); return db; })
            .finally(() => { h85Promise = null; });
        return h85Promise;
    }

    // ------------------------------------------------------------------
    // Interfaz nueva (estado, cabecera del equipo, avisos, deshacer)
    // ------------------------------------------------------------------
    function buildUI() {
        // Aviso / estado de la base de datos (debajo del título)
        const status = document.createElement('div');
        status.id = 'h85Status';
        status.className = 'h85-status';
        status.hidden = true;
        const anchor = document.getElementById('initialDropdownContainer');
        anchor.parentNode.insertBefore(status, anchor);

        const dateLine = document.createElement('div');
        dateLine.id = 'h85DateLine';
        dateLine.className = 'h85-dateline';
        const badges = $('team-badges-container');
        badges.parentNode.insertBefore(dateLine, badges);

        // Cabecera del equipo en el panel de alineación
        const lineup = document.querySelector('.lineup-section');
        const header = document.createElement('div');
        header.id = 'teamHeader';
        header.className = 'team-header';
        header.hidden = true;
        header.innerHTML = '<img id="teamHeaderBadge" alt="">' +
            '<div class="th-info"><div id="teamHeaderName" class="th-name"></div>' +
            '<div class="th-meta"><span id="teamHeaderDate"></span>' +
            '<span class="th-links">' +
            '<button type="button" class="th-link" id="btnCargar" title="Cargar una alineación guardada (.txt)"><i class="fas fa-folder-open"></i> Cargar</button>' +
            '<button type="button" class="th-link" id="btnEmpezar" title="Borra la alineación guardada de este equipo"><i class="fas fa-eraser"></i> Empezar de nuevo</button>' +
            '<button type="button" class="th-link" id="btnRapida" title="Genera una alineación automática (ajustable después)"><i class="fas fa-magic"></i> Alineación rápida</button></span></div></div>';
        lineup.insertBefore(header, lineup.firstChild);
        const banner = document.createElement('div');
        banner.id = 'restoreBanner';
        banner.className = 'restore-banner';
        banner.hidden = true;
        lineup.insertBefore(banner, header.nextSibling);

        // Campo y transcripción, uno al lado del otro
        const ta = $('lineupOutput');
        const vc = $('visualFieldContainer');
        const dual = document.createElement('div');
        dual.className = 'lineup-dual';
        ta.parentNode.insertBefore(dual, ta);
        const col = document.createElement('div');
        col.className = 'transcripcion-col';
        dual.appendChild(vc);
        dual.appendChild(col);
        col.appendChild(ta);
        const vp = document.createElement('div');
        vp.id = 'validationPanel';
        vp.className = 'validation-panel';
        col.appendChild(vp);

        // Botón deshacer
        const actions = document.querySelector('.lineup-section .action-buttons');
        const undoBtn = document.createElement('button');
        undoBtn.id = 'undoBtn';
        undoBtn.type = 'button';
        undoBtn.title = 'Deshacer el último cambio (Ctrl+Z)';
        undoBtn.innerHTML = '<i class="fas fa-rotate-left"></i> Deshacer';
        undoBtn.disabled = true;
        undoBtn.onclick = undo;
        actions.insertBefore(undoBtn, actions.firstChild);

        const toast = document.createElement('div');
        toast.id = 'elbToast';
        toast.className = 'elb-toast';
        document.body.appendChild(toast);

        $('btnCargar').onclick = () => { snd('clic'); $('loadLineupFile').click(); };
        $('btnSugeridos').onclick = () => toggleSugeridos();
        // Bloque derecho: el contenido va en un contenedor que acompaña al scroll (sin barra interna)
        const inner = document.createElement('div');
        inner.id = 'lineupSticky';
        inner.className = 'lineup-sticky';
        while (lineup.firstChild) inner.appendChild(lineup.firstChild);
        lineup.appendChild(inner);
        window.addEventListener('resize', updateStickyTop);
        if (window.ResizeObserver) new ResizeObserver(updateStickyTop).observe(inner);
        $('btnEmpezar').onclick = empezarDeNuevo;
        $('btnRapida').onclick = () => { snd('clic'); openQuickLineupModal(); };
        $('teamAbbr').addEventListener('input', () => { renderValidation(); saveState(); updateHead(); });
        document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
                const t = e.target;
                if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
                if (!players.length) return;
                e.preventDefault();
                undo();
            }
        });
        document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#team-badges-container')) snd('clic'); }, true);
        $('teamQuickSelect').addEventListener('change', () => snd('clic'));
        toggleVisualMode(false);
        ceBuildDom();
        addFooter();
    }

    function addFooter() {
        const f = document.createElement('footer');
        f.className = 'elb-footer';
        f.innerHTML = '<span><i class="fas fa-futbol"></i> Haz tu alineación</span><span class="sep">·</span><a href="https://www.tusoccermanager.com" target="_blank" rel="noopener">TuSoccerManager</a><span class="sep">·</span><span>Plantillas de la base de datos de jugadores del foro</span>';
        document.querySelector('.container').appendChild(f);
    }

    let toastTimer = null;
    function toast(msg, kind) {
        const t = $('elbToast');
        if (!t) return;
        t.textContent = msg;
        t.className = 'elb-toast show ' + (kind || '');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { t.className = 'elb-toast'; }, 2800);
    }

    function showH85Date() {
        const el = $('h85DateLine');
        if (el && h85Cache && h85Cache.date) el.innerHTML = '<i class="fas fa-database"></i> Plantillas actualizadas el <b>' + esc(h85Cache.date) + '</b>';
    }
    function showH85Error(name) {
        snd('error');
        const st = $('h85Status');
        st.hidden = false;
        st.innerHTML = '<i class="fas fa-triangle-exclamation"></i><div><b>No se ha podido cargar la plantilla' + (name ? ' de ' + esc(name) : '') + '.</b> ' +
            'La base de datos de jugadores del foro no responde ahora mismo. Prueba de nuevo en unos segundos o usa «Importar plantilla» para pegar tu plantilla de Dropbox.</div>' +
            '<div class="h85-actions"><button type="button" id="h85Retry">Reintentar</button><button type="button" class="green" id="h85Import">Importar plantilla</button><button type="button" class="h85-close" title="Cerrar">×</button></div>';
        $('h85Retry').onclick = () => { st.hidden = true; if (name) loadTeamFromH85(name, { force: true }); };
        $('h85Import').onclick = () => { st.hidden = true; openSquadModal(); };
        st.querySelector('.h85-close').onclick = () => { st.hidden = true; };
    }
    function hideH85Error() { const st = $('h85Status'); if (st) st.hidden = true; }

    // ------------------------------------------------------------------
    // Cargar un equipo desde h85
    // ------------------------------------------------------------------
    async function loadTeamFromH85(name, opts) {
        opts = opts || {};
        const info = TEAM_INFO[norm(name)] || { name, code: '' };
        showLoading();
        let db;
        try { db = await getH85(!!opts.force); }
        catch (err) { console.error('Error leyendo h85:', err); hideLoading(); showH85Error(name); return false; }
        const t = db.byName.get(norm(name));
        if (!t) { hideLoading(); showH85Error(name); return false; }
        hideH85Error();
        pendingTeam = { name: info.name || name, code: info.code, mundial: false, fromCrest: true };
        pendingKeep = opts.keep || null;
        $('squadInput').value = t.block;
        await loadSquad();
        return true;
    }
    window.loadTeamFromH85 = loadTeamFromH85;

    // Sustituye a la detección anterior (no funcionaba con el formato actual de h85)
    window.determineTeam = async function (squadPlayers) {
        if (pendingTeam) { currentTeam = pendingTeam; pendingTeam = null; team = currentTeam.name; return; }
        currentTeam = null;
        team = '';
        try {
            const db = await getH85();
            const names = new Set(squadPlayers.map((p) => p.name));
            let best = null, bestScore = 0;
            db.teams.forEach((t) => {
                let m = 0;
                t.names.forEach((n) => { if (names.has(n)) m++; });
                const score = m / Math.max(names.size, 1);
                if (score > bestScore) { best = t; bestScore = score; }
            });
            if (best && bestScore >= 0.6) {
                const info = TEAM_INFO[norm(best.name)] || { code: '' };
                currentTeam = { name: best.name, code: info.code, mundial: false, pegada: true }; // plantilla importada (pegada): abreviación editable
                team = best.name;
            }
        } catch (err) { console.warn('No se pudo identificar el equipo:', err); }
    };

    const prevWorldCup = window.loadWorldCupTeam;
    window.loadWorldCupTeam = async function (name) {
        pendingTeam = { name, code: '', mundial: true };
        try { return await prevWorldCup.apply(this, arguments); }
        finally { pendingTeam = null; }
    };

    const prevLoadSquad = window.loadSquad;
    window.loadSquad = async function () {
        stateReady = false;
        validOk = null;
        const keep = pendingKeep;
        pendingKeep = null;
        try { await prevLoadSquad.apply(this, arguments); }
        finally { hideLoading(); pendingTeam = null; }
        if (!players.length || $('mainContent').style.display === 'none') return;
        customX = {};
        undoStack = [];
        updateUndoBtn();
        hideRestoreBanner();
        if (currentTeam && currentTeam.code) $('teamAbbr').value = currentTeam.code.toUpperCase();
        applyTeamUI();
        stateReady = true;
        const saved = keep || readSaved();
        if (saved && hasContent(saved)) {
            const res = applyState(saved);
            if (!keep) showRestoreBanner(saved, res);
            else if (res.unavailable.length || res.missing.length) showRestoreBanner(null, res);
        } else {
            updateLineup();
        }
        let pref = '1';
        try { pref = localStorage.getItem(STORE_PREFIX + 'campo') || '1'; } catch (e) { /* sin almacenamiento */ }
        toggleVisualMode(pref !== '0');
        snd('cargada');
    };

    const prevResetAll = window.resetAll;
    window.resetAll = function () {
        stateReady = false;
        currentTeam = null;
        customX = {};
        undoStack = [];
        updateUndoBtn();
        hideRestoreBanner();
        const h = $('teamHeader');
        if (h) h.hidden = true;
        document.body.classList.remove('squad-loaded');
        return prevResetAll.apply(this, arguments);
    };

    // Abreviación oficial: solo con plantilla cargada desde el escudo (no con plantilla importada)
    const officialCode = () => (currentTeam && currentTeam.code && !currentTeam.pegada ? currentTeam.code.toUpperCase() : '');
    function applyTeamUI() {
        const h = $('teamHeader');
        if (!h) return;
        h.hidden = false;
        document.body.classList.add('squad-loaded');
        const name = currentTeam ? currentTeam.name : 'Plantilla importada';
        const badge = currentTeam ? teamBadges[currentTeam.name] : '';
        const img = $('teamHeaderBadge');
        if (badge) { img.src = badge; img.style.display = ''; } else { img.removeAttribute('src'); img.style.display = 'none'; }
        $('teamHeaderName').textContent = name;
        let meta = '';
        if (currentTeam && currentTeam.mundial) meta = 'Mundial 2026';
        else if (currentTeam && h85Cache && h85Cache.date) meta = 'Actualizada el ' + h85Cache.date;
        else meta = 'Plantilla pegada a mano';
        $('teamHeaderDate').textContent = meta;
        // Con plantilla de la base de datos solo vale la abreviación oficial; con plantilla importada se puede escribir
        const official = !!officialCode();
        const ab = $('teamAbbr');
        ab.readOnly = official;
        ab.classList.toggle('abbr-oficial', official);
        ab.title = official ? 'Abreviación oficial del equipo (solo se puede cambiar con una plantilla importada)' : 'Abreviación del equipo (3 letras)';
        $('btnEmpezar').style.display = currentTeam ? '' : 'none';
    }

    function empezarDeNuevo() {
        if (!confirm('¿Empezar de nuevo? Se borrará la alineación guardada de este equipo.')) return;
        pushUndo(snapshot());
        applyState({ abbr: currentTeam && currentTeam.code ? currentTeam.code.toUpperCase() : $('teamAbbr').value, tactic: '', pk: '', agg: 0, sel: [], cc: [], ss: [], sc: [], x: {} });
        removeSaved();
        hideRestoreBanner();
        snd('reiniciar');
        toast('Alineación reiniciada');
    }

    // ------------------------------------------------------------------
    // Estado: instantánea, restaurar, guardar, deshacer
    // ------------------------------------------------------------------
    function snapshot() {
        return {
            abbr: $('teamAbbr').value,
            tactic: $('tactics-btn').dataset.value || '',
            pk: $('pkTaker-btn').dataset.value || '',
            agg: parseInt($('aggSlider').value, 10) || 0,
            sel: selectedPlayers.map((s) => ({ n: s.player ? s.player.name : null, p: s.position })),
            cc: customConditionals.slice(),
            ss: suggestedSubs.slice(),
            sc: suggestedConds.slice(),
            x: Object.assign({}, customX)
        };
    }
    const hasContent = (st) => !!(st && ((st.sel || []).some((s) => s.n) || (st.cc || []).length || st.tactic || st.pk));

    function applyState(st) {
        const missing = [], unavailable = [];
        selectedPlayers = (st.sel || []).map((s) => {
            if (!s.n) return { player: null, position: s.p };
            const pl = players.find((p) => p.name === s.n);
            if (!pl) { missing.push(s.n); return { player: null, position: s.p }; }
            pl.customPosition = s.p;
            if (!pl.isAvailable) unavailable.push(pl);
            return { player: pl, position: s.p };
        });
        customConditionals = (st.cc || []).slice();
        suggestedSubs = (st.ss || []).slice();
        suggestedConds = (st.sc || []).slice();
        customX = Object.assign({}, st.x || {});
        $('teamAbbr').value = officialCode() || st.abbr || '';
        const tb = $('tactics-btn');
        if (st.tactic) { tb.textContent = st.tactic; tb.title = getTacticDescription(st.tactic); tb.dataset.value = st.tactic; }
        else { tb.textContent = 'Seleccionar'; tb.dataset.value = ''; }
        $('aggSlider').value = st.agg || 0;
        $('aggValue').textContent = st.agg || 0;
        $('pkTaker-btn').dataset.value = st.pk || '';
        displayPlayers();
        updatePKTakerSelect();
        updateLineup();
        updateConditionalsDeleteSelect();
        return { missing, unavailable };
    }

    const storageKey = () => (currentTeam ? STORE_PREFIX + norm(currentTeam.name) : null);
    function readSaved() {
        const k = storageKey();
        if (!k) return null;
        try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; }
    }
    function removeSaved() { const k = storageKey(); if (k) try { localStorage.removeItem(k); } catch (e) { /* nada */ } }
    function saveState() {
        if (!stateReady || !players.length) return;
        const k = storageKey();
        if (!k) return;
        try {
            const st = snapshot();
            if (!hasContent(st)) localStorage.removeItem(k);
            else localStorage.setItem(k, JSON.stringify(Object.assign(st, { savedAt: Date.now() })));
        } catch (e) { /* almacenamiento no disponible */ }
    }

    function bajaText(p) { return p.inj > 0 ? 'lesión: ' + p.inj : 'sanción: ' + p.sus; }
    function showRestoreBanner(saved, res) {
        const b = $('restoreBanner');
        let html = '';
        if (saved) {
            const when = saved.savedAt ? new Date(saved.savedAt).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            html += '<div class="rb-main"><i class="fas fa-floppy-disk"></i> Hemos recuperado tu alineación guardada' + (when ? ' (' + esc(when) + ')' : '') + '.' +
                ' <button type="button" class="th-link" id="rbReset">Empezar de nuevo</button></div>';
        }
        if (res && res.unavailable.length) {
            html += '<div class="rb-warn"><i class="fas fa-kit-medical"></i> Lesionados o sancionados en tu alineación: ' +
                res.unavailable.map((p) => '<b>' + esc(formatPlayerName(p.name)) + '</b> (' + bajaText(p) + ')').join(', ') + '. Están marcados en rojo: cámbialos antes de enviarla.</div>';
        }
        if (res && res.missing.length) {
            html += '<div class="rb-warn"><i class="fas fa-user-slash"></i> Ya no están en la plantilla: ' + res.missing.map((n) => '<b>' + esc(formatPlayerName(n)) + '</b>').join(', ') + '.</div>';
        }
        if (!html) return;
        b.innerHTML = html + '<button type="button" class="rb-close" title="Cerrar">×</button>';
        b.hidden = false;
        b.querySelector('.rb-close').onclick = hideRestoreBanner;
        const r = $('rbReset');
        if (r) r.onclick = empezarDeNuevo;
    }
    function hideRestoreBanner() { const b = $('restoreBanner'); if (b) { b.hidden = true; b.innerHTML = ''; } }

    function pushUndo(st) {
        undoStack.push(st);
        if (undoStack.length > 80) undoStack.shift();
        updateUndoBtn();
    }
    function updateUndoBtn() { const b = $('undoBtn'); if (b) b.disabled = undoStack.length === 0; }
    function undo() {
        if (!undoStack.length) return;
        applyState(undoStack.pop());
        updateUndoBtn();
        snd('deshacer');
        toast('Cambio deshecho');
    }

    // ------------------------------------------------------------------
    // Numeración 1-16 y condicionales
    // ------------------------------------------------------------------
    function numbersByName() {
        const out = {};
        getOrderedPlayersWithNumbers().forEach((o) => { out[o.player.name] = o.number; });
        return out;
    }
    function playerRefIdx(t) {
        const idx = [];
        if (t[0] === 'SUB') { idx.push(1, 2); }
        else if (t[0] === 'CHANGEPOS') { idx.push(1); }
        for (let i = 0; i < t.length - 1; i++) if (t[i] === 'INJURED' || t[i] === 'YELLOW' || t[i] === 'RED') idx.push(i + 1);
        return idx.filter((i) => /^\d+$/.test(t[i] || ''));
    }
    function remapConditional(line, map) {
        const t = line.trim().split(/\s+/);
        let changed = false;
        playerRefIdx(t).forEach((i) => {
            if (map[t[i]] !== undefined) { t[i] = String(map[t[i]]); changed = true; }
        });
        return changed ? t.join(' ') : line;
    }
    function renumberConditionals(before) {
        const after = numbersByName();
        const map = {};
        let any = false;
        Object.keys(before).forEach((name) => {
            if (after[name] !== undefined && after[name] !== before[name]) { map[before[name]] = after[name]; any = true; }
        });
        if (!any) return false;
        let changed = false;
        const fix = (arr) => arr.map((c) => { const r = remapConditional(c, map); if (r !== c) changed = true; return r; });
        const cc = fix(customConditionals), ss = fix(suggestedSubs), sc = fix(suggestedConds);
        if (!changed) return false;
        customConditionals = cc;
        suggestedSubs = ss;
        suggestedConds = sc;
        updateLineup();
        updateConditionalsDeleteSelect();
        toast('Condicionales ajustados a la nueva numeración ✓', 'ok');
        return true;
    }

    // Envuelve una acción: guarda el estado para deshacer y renumera condicionales
    function track(fn) {
        return function () {
            if (trackDepth > 0 || !stateReady) return fn.apply(this, arguments);
            const before = snapshot();
            const nums = numbersByName();
            trackDepth++;
            let result;
            try { result = fn.apply(this, arguments); }
            finally { trackDepth--; }
            if (JSON.stringify(snapshot()) !== JSON.stringify(before)) {
                pushUndo(before);
                renumberConditionals(nums);
            }
            return result;
        };
    }
    ['selectPlayer', 'removePlayer', 'changePlayerPosition', 'clearSelection', 'generateQuickLineup', 'addConditional',
        'deleteConditional', 'selectTactic', 'selectPKTaker', 'toggleSuggestedSubs', 'toggleSuggestedConds'].forEach((n) => {
        if (typeof window[n] === 'function') window[n] = track(window[n]);
    });
    // Sonidos en acciones de la página original (sin cambiar su funcionamiento)
    (function () {
        const cnt = () => selectedPlayers.filter((x) => x.player).length;
        const cc = () => customConditionals.length;
        const wrap = (n, fn) => { const prev = window[n]; if (typeof prev !== 'function') return; window[n] = function () { const ctxo = fn(); const r = prev.apply(this, arguments); ctxo(); return r; }; };
        wrap('removePlayer', () => { const a = cnt(); return () => { if (cnt() < a) snd('quitar'); }; });
        wrap('clearSelection', () => { const a = cnt(); return () => { if (cnt() < a) snd('reiniciar'); }; });
        wrap('addConditional', () => { const a = cc(); return () => { if (cc() > a) snd('anadir'); }; });
        wrap('deleteConditional', () => { const a = cc() + suggestedSubs.length + suggestedConds.length; return () => { if (cc() + suggestedSubs.length + suggestedConds.length < a) snd('quitar'); }; });
        wrap('selectTactic', () => { const top = trackDepth === 0; return () => { if (top) snd('clic'); }; });
        wrap('selectPKTaker', () => { const top = trackDepth === 0; return () => { if (top) snd('clic'); }; });
    })();
    // ------------------------------------------------------------------
    // Condicionales: comprobación fiel a esms_real (port del parser de esms_plus 3.08)
    //   SUB <1-16|GK|DF|DM|MF|AM|FW> <1-16> <POS> IF …   · TACTIC <A C D E L N P T> IF …
    //   CHANGEPOS <1-16> <POS> IF …                        · CHANGEAGG <1-20> IF …
    //   condiciones (una o más, separadas por espacios, sin AND):
    //   MIN|SCORE|SHOTS <=|>=|<=> n  ·  RED|YELLOW|INJURED <1-16|POS|OGK ODF ODM OMF OAM OFW OPL>
    //   Más estricto que ESMS solo donde ESMS aceptaría algo sin sentido (minuto > 120, valores no numéricos,
    //   condición repetida —ESMS se quedaría con la última—, el mismo jugador sale y entra).
    // ------------------------------------------------------------------
    const K_POS = ['GK', 'DF', 'DM', 'MF', 'AM', 'FW'];
    const K_OPOS = ['OGK', 'ODF', 'ODM', 'OMF', 'OAM', 'OFW', 'OPL'];
    const K_TACT = ['A', 'C', 'D', 'E', 'L', 'N', 'P', 'T'];
    function condCheck(line) {
        const s = String(line == null ? '' : line).trim();
        const bad = (reason) => ({ ok: false, reason });
        if (!s) return bad('Línea vacía.');
        if (/[a-z]/.test(s)) return bad('ESMS distingue mayúsculas: escribe el condicional en MAYÚSCULAS.');
        const t = s.split(/\s+/);
        let i = 0;
        const next = () => t[i++];
        const num = (v, lo, hi) => /^\d+$/.test(v || '') && +v >= lo && +v <= hi;
        const kw = next();
        if (kw === 'SUB') {
            const out = next(), inn = next(), pos = next();
            if (pos === undefined) return bad('Faltan datos: SUB <sale> <entra> <posición> IF <condición>.');
            if (!(K_POS.indexOf(out) >= 0 || num(out, 1, 16))) return bad('Quien sale debe ser un número del 1 al 16 o una posición (GK, DF, DM, MF, AM, FW).');
            if (!num(inn, 1, 16)) return bad('Quien entra debe ser un número del 1 al 16.');
            if (out === inn) return bad('Sale y entra el mismo jugador.');
            if (K_POS.indexOf(pos) < 0) return bad('Posición no válida: «' + pos + '» (usa GK, DF, DM, MF, AM o FW).');
        } else if (kw === 'TACTIC') {
            const tc = next();
            if (tc === undefined) return bad('Falta la táctica: TACTIC <A, C, D, E, L, N, P o T> IF <condición>.');
            if (K_TACT.indexOf(tc) < 0) return bad('Táctica no válida: «' + tc + '» (usa A, C, D, E, L, N, P o T).');
        } else if (kw === 'CHANGEPOS') {
            const n = next(), pos = next();
            if (pos === undefined) return bad('Faltan datos: CHANGEPOS <jugador> <posición> IF <condición>.');
            if (!num(n, 1, 16)) return bad('El jugador debe ser un número del 1 al 16.');
            if (K_POS.indexOf(pos) < 0) return bad('Posición no válida: «' + pos + '» (usa GK, DF, DM, MF, AM o FW).');
        } else if (kw === 'CHANGEAGG') {
            const v = next();
            if (v === undefined) return bad('Falta la agresividad: CHANGEAGG <1-20> IF <condición>.');
            if (!num(v, 1, 20)) return bad('La agresividad debe ser un número del 1 al 20.');
        } else if (kw === 'AGG') {
            return bad('AGG no es un condicional: va en su propia línea, debajo de PK.');
        } else {
            return bad('Orden desconocida «' + kw + '» (usa SUB, TACTIC, CHANGEPOS o CHANGEAGG).');
        }
        const ifTok = next();
        if (ifTok !== 'IF') return bad(ifTok === undefined ? 'Falta IF y la condición.' : 'Se esperaba IF y aparece «' + ifTok + '» (sobra o falta algún dato antes de IF).');
        if (i >= t.length) return bad('Falta la condición después de IF.');
        const seen = {};
        while (i < t.length) {
            const ct = next();
            if (/^(MIN|SCORE|SHOTS)(=|>=|<=|<|>)/.test(ct)) return bad('Separa con espacios la condición y el signo: «' + ct.replace(/^(MIN|SCORE|SHOTS)/, '$1 ') + '…».');
            if (ct === 'MIN' || ct === 'SCORE' || ct === 'SHOTS') {
                const op = next(), v = next();
                if (['=', '>=', '<='].indexOf(op) < 0) return bad('Después de ' + ct + ' va =, >= o <= (separado por espacios).');
                if (v === undefined) return bad('Falta el valor después de ' + ct + ' ' + op + '.');
                if (ct === 'MIN') {
                    if (!/^\d+$/.test(v)) return bad('El minuto debe ser un número entero.');
                    if (+v > 120) return bad('El minuto no puede ser mayor que 120.');
                } else if (!/^[+-]?\d+$/.test(v)) return bad('El valor de ' + ct + ' debe ser un número entero.');
            } else if (ct === 'RED' || ct === 'YELLOW' || ct === 'INJURED') {
                const p = next();
                if (p === undefined) return bad('Falta a quién se refiere ' + ct + ' (número 1-16, posición o posición rival como OFW).');
                if (!(K_POS.indexOf(p) >= 0 || K_OPOS.indexOf(p) >= 0 || num(p, 1, 16))) return bad('Después de ' + ct + ' va un número del 1 al 16, una posición (DF…) o una posición rival (ODF…); «' + p + '» no vale.');
            } else if (ct === 'IF') {
                return bad('IF solo puede aparecer una vez; las condiciones se encadenan sin repetir IF.');
            } else {
                return bad('Condición desconocida «' + ct + '» (usa MIN, SCORE, SHOTS, RED, YELLOW o INJURED).');
            }
            if (seen[ct]) return bad('La condición ' + ct + ' está repetida: ESMS solo tendría en cuenta la última.');
            seen[ct] = true;
        }
        return { ok: true, reason: '' };
    }
    window.validateConditional = (c) => condCheck(c).ok;
    window.elbCondCheck = condCheck;
    // Avisos de cómo los ejecuta ESMS (válidos, pero con efecto distinto al esperado)
    function condIssues(all, errs, warns) {
        all.forEach((c) => { const r = condCheck(c); if (!r.ok) errs.push('Condicional no válido «' + c + '»: ' + r.reason); });
        const kind = (c) => c.trim().split(/\s+/)[0];
        const nAgg = all.filter((c) => kind(c) === 'CHANGEAGG').length;
        if (nAgg > 1) warns.push('Hay ' + nAgg + ' condicionales CHANGEAGG: ESMS solo tiene en cuenta el último.');
        ['SUB', 'TACTIC', 'CHANGEPOS'].forEach((k) => {
            const n = all.filter((c) => kind(c) === k).length;
            if (n > 21) warns.push('Hay ' + n + ' condicionales ' + k + ': ESMS solo revisa los 21 primeros.');
        });
        all.forEach((c) => { if (/^CHANGEPOS\s+\d+\s+GK\b/.test(c.trim())) warns.push('«' + c + '»: ESMS ignora los cambios de posición a portero (GK).'); });
    }
    // Importar condicionales: explica por qué se rechaza cada línea
    const importCondText = track(function (text) {
        const ok = [], bad = [];
        String(text).split(/\r?\n/).forEach((raw, k) => {
            const l = raw.trim();
            if (!l) return;
            const r = condCheck(l);
            if (r.ok) ok.push(l); else bad.push('Línea ' + (k + 1) + ': ' + l + '\n   → ' + r.reason);
        });
        if (ok.length) {
            customConditionals.push.apply(customConditionals, ok);
            updateLineup();
            updateConditionalsDeleteSelect();
            if (typeof updateCurrentConditionals === 'function') updateCurrentConditionals();
            showMessage(ok.length === 1 ? '1 condicional importado' : ok.length + ' condicionales importados', 'success');
        }
        if (bad.length) { snd('error'); alert('Estas líneas no son condicionales válidos para ESMS y no se han importado:\n\n' + bad.join('\n')); }
        else if (ok.length) snd('anadir');
        return { ok: ok.length, bad: bad.length };
    });
    window.elbImportCondText = importCondText;
    window.importConditionals = function () {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.txt';
        input.onchange = (ev) => {
            const f = ev.target.files[0];
            if (!f) return;
            const rd = new FileReader();
            rd.onload = (e) => importCondText(e.target.result);
            rd.readAsText(f);
        };
        input.click();
    };
    // Modo simple: mismas opciones que admite ESMS
    const prevSetupCP = window.setupConditionalsPopup;
    window.setupConditionalsPopup = function () {
        const r = prevSetupCP.apply(this, arguments);
        try { enhanceSimple(); } catch (e) { /* la ventana sigue funcionando como antes */ }
        return r;
    };
    function enhanceSimple() {
        const all = getOrderedPlayersWithNumbers();
        const subs = all.filter((o) => o.type === 'suplente');
        const group = (label, opts) => { const g = document.createElement('optgroup'); g.label = label; opts.forEach((o) => g.appendChild(new Option(o[1], o[0]))); return g; };
        const ag = $('aggression-new');
        if (ag) Array.from(ag.options).forEach((o) => { if (o.value === '0') o.remove(); });
        const off = $('sub-off');
        if (off && !off.querySelector('optgroup[data-extra]')) {
            const g1 = group('Suplentes (si ya han entrado)', subs.map((o) => [String(o.number), o.number + ' ' + formatPlayerName(o.player.name) + ' (' + o.position + ')']));
            const g2 = group('Cualquiera de una línea (el que peor esté jugando)', K_POS.map((p) => [p, 'Cualquier ' + p + ' (' + POS_NAMES[p].toLowerCase() + ')']));
            g1.dataset.extra = g2.dataset.extra = '1';
            if (subs.length) off.appendChild(g1);
            off.appendChild(g2);
        }
        ['tactic', 'sub', 'reposition', 'aggression'].forEach((p) => ['yellow', 'red', 'injured'].forEach((k) => {
            const sel = $(p + '-if-' + k);
            if (!sel || sel.querySelector('optgroup[data-rival]')) return;
            const g = group('Del rival', K_OPOS.slice(0, 6).map((o) => [o, 'Cualquier ' + o.slice(1) + ' rival (' + POS_NAMES[o.slice(1)].toLowerCase() + ')']));
            g.dataset.rival = '1';
            sel.appendChild(g);
        }));
        document.querySelectorAll('#conditionals-popup [id$="-score-value"]').forEach((sel) => {
            if (sel.querySelector('option[value="-5"]')) return;
            sel.innerHTML = '<option value="">Seleccionar</option>';
            for (let n = -5; n <= 5; n++) sel.appendChild(new Option((n > 0 ? '+' : '') + n, String(n)));
        });
        const rp = $('reposition-position');
        if (rp) Array.from(rp.options).forEach((o) => { if (o.value === 'GK') o.remove(); });
    }
    // ------------------------------------------------------------------
    // «Sugeridos» adaptados a la plantilla y a la alineación elegida (con algo de azar en cada pulsación).
    // Todo se comprueba con condCheck (el mismo validador que la importación) y se limita a 4–6 líneas.
    // ------------------------------------------------------------------
    const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
    const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; };
    function wpick(items, weight) {
        if (!items.length) return null;
        const w = items.map((x) => Math.max(0.01, weight(x)));
        let r = Math.random() * w.reduce((a, b) => a + b, 0);
        for (let i = 0; i < items.length; i++) { r -= w[i]; if (r <= 0) return items[i]; }
        return items[items.length - 1];
    }
    const FAMILY = { GK: 'GK', DF: 'DF', DM: 'MF', MF: 'MF', AM: 'MF', FW: 'FW' };
    // Calidad de un jugador en una posición (atributos de la base de datos: portería, entradas, pases, tiros)
    function rateAt(p, pos) {
        const v = { GK: p.st, DF: p.tk, DM: (p.tk + p.ps) / 2, MF: p.ps, AM: (p.ps + p.sh) / 2, FW: p.sh }[pos];
        return isFinite(v) ? v : 0;
    }
    function smartSuggestions() {
        const all = getOrderedPlayersWithNumbers();
        const st = all.filter((o) => o.type === 'titular'), bn = all.filter((o) => o.type === 'suplente');
        if (st.length < 11 || bn.length < 5) return null;
        const tactic = $('tactics-btn').dataset.value || '';
        const aggBase = parseInt($('aggSlider').value, 10) || 10;
        const field = st.filter((o) => o.position !== 'GK');
        const benchOut = bn.filter((o) => o.position !== 'GK');
        const usedOut = new Set(), usedIn = new Set();
        const fitOf = (o) => (isFinite(o.player.fit) ? o.player.fit : 100);
        const hasLine = (pos) => st.some((o) => o.position === pos);
        const cntLine = (pos) => st.filter((o) => o.position === pos).length;
        const bestBench = (pos, famOnly) => {
            const c = benchOut.filter((b) => !usedIn.has(b.number) && (!famOnly || FAMILY[b.position] === FAMILY[pos]));
            if (!c.length) return null;
            const sc = (b) => rateAt(b.player, pos) + 0.15 * fitOf(b);
            c.sort((a, b) => sc(b) - sc(a));
            return Math.random() < 0.25 && c.length > 1 ? c[1] : c[0];
        };
        const subs = [], conds = [];
        const info = [];
        const addSub = (line, why) => { subs.push({ line, why }); };
        // 1) Cansancio: un titular con poco fit sale por el mejor suplente de su línea hacia el 60–76'
        const fatigue = () => {
            const cand = field.filter((o) => !usedOut.has(o.number));
            const worst = cand.slice().sort((a, b) => fitOf(a) - fitOf(b))[0];
            // quien está claramente cansado (fit ≤ 80) sale casi siempre; si no, sorteo ponderado por cansancio
            const s = worst && fitOf(worst) <= 80 && Math.random() < 0.85 ? worst : wpick(cand, (o) => Math.pow(100 - fitOf(o) + 3, 1.6));
            if (!s) return null;
            const b = bestBench(s.position, true) || bestBench(s.position, false);
            if (!b) return null;
            const tired = 100 - fitOf(s);
            const m = Math.min(76, Math.max(58, Math.round(74 - tired * 0.8) + rnd(-3, 3)));
            usedOut.add(s.number); usedIn.add(b.number);
            return { line: 'SUB ' + s.number + ' ' + b.number + ' ' + s.position + ' IF MIN = ' + m, why: 'relevo por cansancio' };
        };
        // 2) Según marcador: pierdes → delantero fresco por el peor de la medular/defensa; ganas → defensa por un atacante
        const situational = () => {
            if (Math.random() < 0.5) {
                const b = benchOut.filter((x) => !usedIn.has(x.number) && (x.position === 'FW' || x.position === 'AM'))
                    .sort((a, c) => rateAt(c.player, 'FW') - rateAt(a.player, 'FW'))[0];
                const lines = ['MF', 'DM'].filter(hasLine).concat(cntLine('DF') >= 4 ? ['DF'] : []);
                if (!b || !lines.length) return null;
                usedIn.add(b.number);
                return { line: 'SUB ' + pickOne(lines) + ' ' + b.number + ' ' + (b.position === 'AM' ? 'AM' : 'FW') + ' IF MIN >= ' + rnd(64, 78) + ' SCORE <= -1', why: 'perdiendo, refuerzo ofensivo' };
            }
            const b = benchOut.filter((x) => !usedIn.has(x.number) && (x.position === 'DF' || x.position === 'DM'))
                .sort((a, c) => rateAt(c.player, 'DF') - rateAt(a.player, 'DF'))[0];
            const lines = ['FW', 'AM'].filter((p) => hasLine(p) && cntLine(p) >= (p === 'FW' ? 2 : 1));
            if (!b || !lines.length) return null;
            usedIn.add(b.number);
            return { line: 'SUB ' + pickOne(lines) + ' ' + b.number + ' ' + (b.position === 'DM' ? 'DM' : 'DF') + ' IF MIN >= ' + rnd(74, 86) + ' SCORE >= 1', why: 'ganando, cierre defensivo' };
        };
        const pickOne = (a) => a[Math.floor(Math.random() * a.length)];
        // 3) Cobertura de lesión: entra el mejor suplente natural de esa línea
        const injury = () => {
            const b = benchOut.filter((x) => !usedIn.has(x.number) && hasLine(x.position)).sort((a, c) => rateAt(c.player, c.position) - rateAt(a.player, a.position))[0];
            if (!b) return null;
            usedIn.add(b.number);
            return { line: 'SUB ' + b.position + ' ' + b.number + ' ' + b.position + ' IF INJURED ' + b.position, why: 'cobertura de lesión' };
        };
        // Tácticas (exclusivas por marcador: ESMS no cambia de táctica si dos reglas se cumplen a la vez)
        const tacticLose = () => {
            if (tactic === 'T') return null;
            const t = tactic === 'A' ? 'T' : 'A';
            if (t === 'A' && Math.random() < 0.3) return [{ line: 'TACTIC A IF MIN >= ' + rnd(58, 70) + ' SCORE = -1', why: 'perdiendo por 1' }, { line: 'TACTIC T IF MIN >= ' + rnd(66, 80) + ' SCORE <= -2', why: 'perdiendo por 2 o más' }];
            return [{ line: 'TACTIC ' + t + ' IF MIN >= ' + rnd(58, 74) + ' SCORE <= -1', why: 'perdiendo, más ataque' }];
        };
        const tacticWin = () => {
            const t = tactic === 'D' ? null : (tactic === 'C' || Math.random() < 0.65 ? 'D' : 'C');
            if (!t) return null;
            return [{ line: 'TACTIC ' + t + ' IF MIN >= ' + rnd(68, 82) + ' SCORE >= 1', why: 'ganando, proteger la ventaja' }];
        };
        const tacticRed = () => {
            if (tactic === 'D') return null;
            const pos = pickOne(['DF', 'MF', 'FW'].filter(hasLine));
            return pos ? [{ line: 'TACTIC D IF RED ' + pos + ' SCORE = 0', why: 'expulsión propia con empate' }] : null;
        };
        const aggLine = () => {
            if (Math.random() < 0.5) return { line: 'CHANGEAGG ' + Math.min(20, aggBase + rnd(3, 6)) + ' IF MIN >= ' + rnd(60, 76) + ' SCORE <= -1', why: 'perdiendo, más intensidad' };
            return { line: 'CHANGEAGG ' + Math.max(1, aggBase - rnd(3, 6)) + ' IF MIN >= ' + rnd(70, 84) + ' SCORE >= 1', why: 'ganando, menos riesgo de tarjetas' };
        };
        const posLine = () => {
            const free = (pos) => field.filter((o) => o.position === pos);
            if (Math.random() < 0.5) {
                const c = free('MF').concat(free('DM')).sort((a, b) => rateAt(b.player, 'AM') - rateAt(a.player, 'AM'))[0];
                if (c) return { line: 'CHANGEPOS ' + c.number + ' AM IF MIN >= ' + rnd(60, 76) + ' SCORE <= -1', why: 'perdiendo, un centrocampista sube a mediapunta' };
            }
            const c = free('MF').concat(free('AM')).sort((a, b) => rateAt(b.player, 'DM') - rateAt(a.player, 'DM'))[0];
            if (c) return { line: 'CHANGEPOS ' + c.number + ' DM IF MIN >= ' + rnd(70, 84) + ' SCORE >= 1', why: 'ganando, un centrocampista baja a pivote' };
            return null;
        };
        // Montaje: imprescindibles + opcionales al azar, hasta 4–6 líneas (máx. 3 sustituciones)
        const cap = rnd(4, 6);
        const out = [];
        const add = (x) => { (Array.isArray(x) ? x : x ? [x] : []).forEach((y) => { if (out.length < cap) out.push(y); }); };
        const nSubs = () => out.filter((x) => x.line.startsWith('SUB')).length;
        add(fatigue());
        add(tacticLose());
        add(tacticWin());
        const opts = shuffle([
            () => (nSubs() < 3 ? situational() : null),
            () => (nSubs() < 3 && Math.random() < 0.8 ? fatigue() : null),
            () => aggLine(),
            () => posLine(),
            () => (nSubs() < 3 && Math.random() < 0.5 ? injury() : null),
            () => (Math.random() < 0.4 ? tacticRed() : null)
        ]);
        opts.forEach((f) => { if (out.length < cap) add(f()); });
        // Validación con el mismo comprobador de ESMS y sin repetidos
        const seen = new Set();
        const valid = out.filter((x) => { if (seen.has(x.line) || !condCheck(x.line).ok) return false; seen.add(x.line); return true; }).slice(0, 6);
        const minOf = (l) => { const m = /MIN (?:=|>=) (\d+)/.exec(l); return m ? +m[1] : 999; };
        const sub = valid.filter((x) => x.line.startsWith('SUB')).sort((a, b) => minOf(a.line) - minOf(b.line));
        const rest = valid.filter((x) => !x.line.startsWith('SUB'));
        return { subs: sub.map((x) => x.line), conds: rest.map((x) => x.line), why: sub.concat(rest) };
    }
    window.elbSmartSuggest = smartSuggestions;
    // Botón «Sugeridos»: añade y quita las sustituciones y condicionales sugeridos (solo los suyos)
    const toggleSugeridos = track(function () {
        const on = suggestedSubs.length + suggestedConds.length > 0;
        if (on) { suggestedSubs = []; suggestedConds = []; }
        else {
            const sm = smartSuggestions();
            if (sm && sm.subs.length + sm.conds.length) { suggestedSubs = sm.subs; suggestedConds = sm.conds; }
            else {
                // Alineación incompleta: sugerencias genéricas (con numeración de una alineación completa)
                suggestedSubs = generateSuggestedSubs();
                let sc = generateSuggestedConds($('tactics-btn').dataset.value || '');
                const firstAgg = sc.findIndex((c) => /^CHANGEAGG/.test(c));
                sc = sc.filter((c, k) => !/^CHANGEAGG/.test(c) || k === firstAgg); // ESMS solo usaría el último CHANGEAGG
                suggestedConds = sc;
            }
        }
        updateLineup();
        updateConditionalsDeleteSelect();
        if (typeof updateCurrentConditionals === 'function') updateCurrentConditionals();
        snd(on ? 'quitar' : 'anadir');
        toast(on ? 'Sugeridos quitados' : 'Sugeridos añadidos (' + (suggestedSubs.length + suggestedConds.length) + ') ✓', on ? '' : 'ok');
    });
    window.elbToggleSugeridos = toggleSugeridos;
    function paintSugeridos() {
        const b = $('btnSugeridos');
        if (!b) return;
        const on = suggestedSubs.length + suggestedConds.length > 0;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    // Bloque derecho: siempre anclado por arriba (top 14). Si es más alto que la pantalla se compacta (menos espacios y
    // campo más pequeño) para que quepa entero y no haya barra interna; solo si ni así cabe, deja de ser fijo y baja con la página.
    let fitRaf = 0;
    const PITCH_RATIO = 106 / 100; // alto / ancho del campo (ver .campo3d en mejoras.css)
    function fitPitch(el, avail, minW) {
        let h = el.offsetHeight;
        const pitch = el.querySelector('.campo3d');
        const wrap = el.querySelector('.campo3d-wrap');
        if (h > avail && pitch && wrap && pitch.offsetParent) {
            const pad = wrap.offsetWidth - pitch.offsetWidth;
            for (let i = 0; i < 5 && h > avail; i++) {
                const ph = pitch.offsetHeight, pw = pitch.offsetWidth;
                const nw = Math.max(Math.round((ph - (h - avail) - 2) / PITCH_RATIO), minW);
                if (nw >= pw) break;
                el.style.setProperty('--elb-pitch-w', (nw + pad) + 'px');
                el.style.setProperty('--elb-tx', 'minmax(170px, 1fr)');
                h = el.offsetHeight;
            }
        }
        return h;
    }
    function doFit() {
        const el = $('lineupSticky');
        if (!el) return;
        el.classList.remove('elb-compact', 'elb-compact2', 'elb-nosticky');
        el.style.removeProperty('--elb-pw');
        el.style.removeProperty('top');
        biOn = false;
        if (!window.matchMedia('(min-width: 1025px)').matches) return;
        const avail = window.innerHeight - 28;
        if (el.offsetHeight <= avail) return;
        // 1) Solo se compactan espacios (cabecera, banquillo, botones)
        el.classList.add('elb-compact');
        if (el.offsetHeight <= avail) return;
        el.classList.add('elb-compact2');
        if (el.offsetHeight <= avail) return;
        // 2) El campo puede encogerse hasta un 12% si con eso el bloque cabe entero (así se ve siempre la parte de arriba)
        const pitch = el.querySelector('.campo3d'), col = el.querySelector('#visualFieldContainer');
        if (pitch && col && pitch.offsetParent) {
            const pw = pitch.offsetWidth, pad = col.offsetWidth - pw;
            const need = (pitch.offsetHeight - (el.offsetHeight - avail) - 2) / PITCH_RATIO;
            if (need >= pw * 0.88) {
                el.style.setProperty('--elb-pw', Math.floor(need + pad) + 'px');
                if (el.offsetHeight <= avail + 1) return;
            }
            el.style.removeProperty('--elb-pw');
        }
        // 3) Si no cabe, el bloque sigue al scroll en los dos sentidos (al bajar se fija por abajo, al subir por arriba)
        biOn = true;
        biTop = 14;
        biLastY = window.scrollY;
        el.style.top = '14px';
    }
    let biOn = false, biTop = 14, biLastY = 0;
    function biScroll() {
        const el = $('lineupSticky');
        if (!biOn || !el) return;
        const y = window.scrollY, dy = y - biLastY;
        biLastY = y;
        if (!dy) return;
        const h = el.offsetHeight, vh = window.innerHeight;
        const minTop = vh - h - 14;
        biTop = Math.min(14, Math.max(minTop, biTop - dy));
        el.style.top = Math.round(biTop) + 'px';
    }
    window.addEventListener('scroll', biScroll, { passive: true });
    function updateStickyTop() {
        cancelAnimationFrame(fitRaf);
        fitRaf = requestAnimationFrame(doFit);
    }
    window.elbUpdateStickyTop = updateStickyTop;
    window.elbFitNow = doFit;

    // Desplegables personalizados (táctica, lanzador de penaltis): al elegir una opción el menú se pliega al instante
    // (aunque el cursor siga encima) y vuelve a abrirse al salir y volver a entrar.
    document.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        const a = t.closest('.custom-dropdown .dropdown-content a');
        if (a) {
            const dd = a.closest('.custom-dropdown');
            dd.classList.remove('active');
            dd.classList.add('elb-closed');
            return;
        }
        const b = t.closest('.custom-dropdown .dropbtn');
        if (b) b.closest('.custom-dropdown').classList.remove('elb-closed');
    }, true);
    document.addEventListener('mouseout', (e) => {
        const dd = e.target && e.target.closest && e.target.closest('.custom-dropdown');
        if (dd && !dd.contains(e.relatedTarget)) dd.classList.remove('elb-closed');
    });

    // Panel «Condicionales actuales» del modo simple: flotante, se arrastra con ratón y táctil sin salirse del popup
    (function () {
        const panel = $('current-conditionals');
        const pop = $('conditionals-popup');
        if (!panel || !pop) return;
        const h4 = panel.querySelector('h4');
        const grip = document.createElement('i');
        grip.className = 'fas fa-grip-vertical cc-grip';
        grip.setAttribute('aria-hidden', 'true');
        h4.insertBefore(grip, h4.firstChild);
        h4.title = 'Arrastra para mover este panel';
        const clampPos = (l, t) => {
            const maxL = Math.max(0, pop.clientWidth - panel.offsetWidth);
            const maxT = Math.max(0, pop.scrollHeight - panel.offsetHeight);
            return [Math.min(Math.max(0, l), maxL), Math.min(Math.max(0, t), maxT)];
        };
        const place = (l, t) => {
            const p = clampPos(l, t);
            panel.style.right = 'auto';
            panel.style.left = p[0] + 'px';
            panel.style.top = p[1] + 'px';
        };
        let st = null, moved = false;
        h4.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            st = { id: e.pointerId, x: e.clientX, y: e.clientY, l: panel.offsetLeft, t: panel.offsetTop, scroll: pop.scrollTop };
            moved = false;
            try { h4.setPointerCapture(e.pointerId); } catch (err) { /* nada */ }
        });
        h4.addEventListener('pointermove', (e) => {
            if (!st || e.pointerId !== st.id) return;
            const dx = e.clientX - st.x, dy = e.clientY - st.y;
            if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
            moved = true;
            panel.classList.add('arrastrando');
            e.preventDefault();
            place(st.l + dx, st.t + dy + (pop.scrollTop - st.scroll));
        });
        const end = (e) => {
            if (!st || (e && e.pointerId !== st.id)) return;
            try { h4.releasePointerCapture(st.id); } catch (err) { /* nada */ }
            st = null;
            panel.classList.remove('arrastrando');
        };
        h4.addEventListener('pointerup', end);
        h4.addEventListener('pointercancel', end);
        // Un arrastre no debe plegar/desplegar la lista (el clic original del título)
        h4.addEventListener('click', (e) => { if (moved) { e.stopImmediatePropagation(); e.preventDefault(); moved = false; } }, true);
        const reclamp = () => { if (panel.style.left) place(panel.offsetLeft, panel.offsetTop); };
        window.addEventListener('resize', reclamp);
        new MutationObserver(reclamp).observe(pop, { attributes: true, attributeFilter: ['style'] });
    })();
    const prevParseLineup = window.parseAndLoadLineup;
    window.parseAndLoadLineup = track(function (content) {
        prevParseLineup(content);
        // Los condicionales del archivo son del usuario (no «sugeridos»): se conservan en su orden
        const inFile = new Set(customConditionals.concat(suggestedSubs, suggestedConds));
        customConditionals = String(content).split('\n').map((l) => l.trim()).filter((l) => inFile.has(l));
        suggestedSubs = [];
        suggestedConds = [];
        if (officialCode()) $('teamAbbr').value = officialCode();
        updateLineup();
        updateConditionalsDeleteSelect();
        snd('cargada');
        const unavailable = selectedPlayers.filter((s) => s.player && !s.player.isAvailable).map((s) => s.player);
        if (unavailable.length) showRestoreBanner(null, { unavailable, missing: [] });
    });
    // La agresividad se guarda al soltar el deslizador (no en cada paso)
    document.addEventListener('DOMContentLoaded', () => {
        const s = $('aggSlider');
        let before = null;
        s.addEventListener('pointerdown', () => { if (stateReady) before = snapshot(); });
        s.addEventListener('change', () => { if (before && JSON.stringify(before) !== JSON.stringify(snapshot())) pushUndo(before); before = null; });
    });

    // ------------------------------------------------------------------
    // Comprobación en directo
    // ------------------------------------------------------------------
    function collectIssues() {
        const errs = [], warns = [];
        const abbr = ($('teamAbbr').value || '').trim();
        if (abbr.length !== 3) errs.push('Escribe la abreviación del equipo (3 letras).');
        if (!$('tactics-btn').dataset.value) errs.push('Elige una táctica.');
        const starters = selectedPlayers.slice(0, 11).filter((s) => s.player);
        const subs = selectedPlayers.slice(11, 16).filter((s) => s.player);
        if (starters.length < 11) errs.push('Faltan titulares: ' + starters.length + '/11.');
        if (subs.length < 5) errs.push('Faltan suplentes: ' + subs.length + '/5.');
        const gkS = starters.filter((s) => s.position === 'GK').length;
        const gkB = subs.filter((s) => s.position === 'GK').length;
        if (starters.length && gkS === 0) errs.push('Falta el portero titular.');
        if (gkS > 1) errs.push('Solo puede haber un portero titular.');
        if (subs.length && gkB === 0) errs.push('Falta el portero suplente.');
        if (gkB > 1) errs.push('Solo puede haber un portero suplente.');
        if (!$('pkTaker-btn').dataset.value) errs.push('Elige el lanzador de penaltis.');
        if (starters.length === 11) validatePositionRules().forEach((e) => errs.push(e));
        selectedPlayers.forEach((s) => {
            if (s.player && !s.player.isAvailable) errs.push(formatPlayerName(s.player.name) + ' no puede jugar (' + bajaText(s.player) + ').');
        });
        const used = new Set(getOrderedPlayersWithNumbers().map((o) => String(o.number)));
        if (used.size) {
            customConditionals.concat(suggestedSubs, suggestedConds).forEach((c) => {
                const t = c.trim().split(/\s+/);
                const bad = playerRefIdx(t).map((i) => t[i]).filter((n) => !used.has(n));
                if (bad.length) warns.push('El condicional «' + c + '» usa el nº ' + bad.join(', ') + ', que no tiene jugador.');
            });
        }
        condIssues(customConditionals.concat(suggestedSubs, suggestedConds), errs, warns);
        return { errs, warns };
    }
    function renderValidation() {
        const vp = $('validationPanel');
        if (!vp) return;
        if (!players.length) { vp.innerHTML = ''; return; }
        const { errs, warns } = collectIssues();
        if (!stateReady) validOk = null;
        else {
            const okNow = !errs.length;
            if (validOk !== null && okNow !== validOk) setTimeout(() => snd(okNow ? 'exito' : 'error'), 220);
            validOk = okNow;
        }
        let html = '';
        if (!errs.length) html += '<div class="vp-ok"><i class="fas fa-circle-check"></i> Alineación completa: lista para copiar o descargar</div>';
        else html += '<div class="vp-title"><i class="fas fa-list-check"></i> Pendiente (' + errs.length + ')</div><ul>' + errs.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul>';
        if (warns.length) html += '<ul class="vp-warns">' + warns.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul>';
        vp.innerHTML = html;
        vp.classList.toggle('ok', !errs.length);
    }
    const prevValidate = window.validateLineup;
    window.validateLineup = function () {
        const nativeAlert = window.alert;
        window.alert = function () { snd('error'); return nativeAlert.apply(this, arguments); };
        let okPrev;
        try { okPrev = prevValidate.apply(this, arguments); } finally { window.alert = nativeAlert; }
        if (!okPrev) return false;
        const { errs } = collectIssues();
        if (errs.length) { snd('error'); alert('Requisitos no cumplidos:\n' + errs.join('\n')); return false; }
        return true;
    };

    // Orden dentro de cada línea = orden izquierda→derecha en el campo, para que la numeración de la
    // transcripción (y los números de las fichas) siga el sitio donde acaba cada jugador.
    function syncLineOrder() {
        ['DF', 'DM', 'MF', 'AM', 'FW'].forEach((pos) => {
            const idx = [];
            for (let i = 0; i < Math.min(11, selectedPlayers.length); i++) {
                const s = selectedPlayers[i];
                if (s.player && s.position === pos) idx.push(i);
            }
            if (idx.length < 2) return;
            const items = idx.map((i, k) => ({ i, k, x: customX[selectedPlayers[i].player.name] != null ? customX[selectedPlayers[i].player.name] : k }));
            const sorted = items.slice().sort((a, b) => (a.x - b.x) || (a.k - b.k));
            if (sorted.every((e, k) => e.k === k)) return;
            const players_ = sorted.map((e) => selectedPlayers[e.i]);
            idx.forEach((slot, k) => { selectedPlayers[slot] = players_[k]; });
        });
    }
    const prevUpdateLineup = window.updateLineup;
    window.updateLineup = function () {
        syncLineOrder();
        const r = prevUpdateLineup.apply(this, arguments);
        renderValidation();
        saveState();
        paintSugeridos();
        updateStickyTop();
        return r;
    };

    // ------------------------------------------------------------------
    // Ver campo: vista de pájaro desde detrás de la portería
    // ------------------------------------------------------------------
    window.toggleVisualMode = function (force) {
        visualModeActive = typeof force === 'boolean' ? force : !visualModeActive;
        document.body.classList.toggle('campo-on', visualModeActive);
        const vc = $('visualFieldContainer'), btn = $('toggleVisualBtn');
        $('lineupOutput').style.display = 'block';
        vc.style.display = visualModeActive ? 'block' : 'none';
        btn.innerHTML = visualModeActive ? '<i class="fas fa-eye-slash"></i> Ocultar campo' : '<i class="fas fa-futbol"></i> Ver campo';
        btn.classList.toggle('green', !visualModeActive);
        btn.classList.toggle('process', visualModeActive);
        if (typeof force !== 'boolean') { try { localStorage.setItem(STORE_PREFIX + 'campo', visualModeActive ? '1' : '0'); } catch (e) { /* nada */ } }
        if (visualModeActive) renderVisualField();
    };

    function makeGeo(W, H) {
        const d = 150, L = 105;
        const y0 = H * 0.885, y1 = H * 0.05;
        const B = (y0 - y1) / (1 / d - 1 / (L + d));
        const yH = y0 - B / d;
        const A = W * d / 68;
        const cx = W / 2;
        return {
            W, H, d, A, B, yH, cx,
            proj(X, Y, Z) { const z = Y + d; return { x: cx + (X - 34) * A / z, y: yH + B / z - A * (Z || 0) / z, k: d / z }; },
            inv(sx, sy) { const z = B / Math.max(sy - yH, 1e-3); return { X: 34 + (sx - cx) * z / A, Y: z - d }; }
        };
    }

    function ensureFieldDom() {
        const container = $('visualFieldContainer');
        let wrap = container.querySelector('.campo3d-wrap');
        if (wrap) return wrap;
        container.innerHTML =
            '<div class="campo3d-wrap">' +
            '<div class="campo3d-head">' +
            '<button type="button" class="c3-chip c3-formchip" aria-haspopup="listbox" aria-expanded="false"><small>Formación</small><strong class="c3-form">—</strong><i class="fas fa-chevron-down c3-caret no-captura"></i></button>' +
            '<div class="c3-chip"><small>Táctica</small><strong class="c3-tac">—</strong></div>' +
            '<button type="button" class="btn-screenshot-vis no-captura c3-captura" title="Capturar pantalla" aria-label="Capturar pantalla"><i class="fas fa-camera"></i></button>' +
            '<div class="c3-formmenu no-captura" hidden>' + formMenuHTML() + '</div></div>' +
            '<div class="campo3d"><canvas class="c3-bg"></canvas><div class="c3-banda" hidden><span></span></div>' +
            '<div class="c3-fichas"></div><canvas class="c3-fg"></canvas>' +
            '<div class="c3-vacio" hidden>Selecciona jugadores para verlos en el campo</div><div class="c3-msg"></div></div>' +
            '<div class="c3-banquillo"><div class="c3-banq-label">Banquillo</div><div class="c3-banq-fichas"></div></div>' +
            '<div class="c3-ayuda no-captura"><i class="fas fa-hand-pointer"></i> Arrastra a un jugador para cambiar su posición. Suéltalo encima de un compañero para intercambiarlos. También puedes arrastrar jugadores de la lista hasta aquí o sobre los círculos del banquillo.</div>' +
            '</div>';
        wrap = container.querySelector('.campo3d-wrap');
        wrap.addEventListener('pointerdown', onPointerDown);
        wrap.addEventListener('pointermove', onPointerMove);
        wrap.addEventListener('pointerup', onPointerUp);
        wrap.addEventListener('pointercancel', onPointerCancel);
        wrap.querySelector('.c3-captura').addEventListener('click', capturar);
        wrap.querySelector('.c3-formchip').addEventListener('click', toggleFormMenu);
        wrap.querySelector('.c3-formmenu').addEventListener('click', (e) => {
            const b = e.target.closest('.fm-op');
            if (b) applyFormation(FORMATIONS[+b.dataset.i]);
        });
        if (window.ResizeObserver) {
            let raf = 0;
            new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (!drag) renderVisualField(); }); })
                .observe(wrap.querySelector('.campo3d'));
        }
        lastBgKey = '';
        return wrap;
    }

    window.renderVisualField = function () {
        if (!visualModeActive) return;
        if (drag && drag.moved) return;
        const wrap = ensureFieldDom();
        const campo = wrap.querySelector('.campo3d');
        const W = campo.clientWidth, H = campo.clientHeight;
        if (!W || !H) return;
        geo = makeGeo(W, H);
        campo.style.setProperty('--f', clamp(W * 0.088, 28, 58).toFixed(1) + 'px');
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const key = W + 'x' + H + '@' + dpr;
        if (key !== lastBgKey) {
            drawBackground(wrap.querySelector('.c3-bg'), W, H, dpr);
            drawGoal(wrap.querySelector('.c3-fg'), W, H, dpr);
            lastBgKey = key;
        }
        drawTokens(wrap);
        updateHead();
    };

    function setupCanvas(c, W, H, dpr) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        return ctx;
    }
    function path(ctx, pts, close) {
        ctx.beginPath();
        pts.forEach((p, i) => { const q = geo.proj(p[0], p[1], p[2] || 0); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
        if (close) ctx.closePath();
    }
    function arcPts(cx, cy, r, a0, a1, n) {
        const pts = [];
        n = n || 64;
        for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
        return pts;
    }

    function drawBackground(c, W, H, dpr) {
        const ctx = setupCanvas(c, W, H, dpr);
        // Estadio
        const sky = ctx.createLinearGradient(0, 0, 0, H);
        sky.addColorStop(0, '#060b16');
        sky.addColorStop(0.35, '#0b1424');
        sky.addColorStop(1, '#07120c');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, W, H);
        // Público (puntos)
        const top = geo.proj(34, 114, 0).y;
        let seed = 7;
        const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        for (let i = 0; i < 420; i++) {
            const x = rnd() * W, y = rnd() * top;
            ctx.fillStyle = 'rgba(' + (120 + rnd() * 120 | 0) + ',' + (130 + rnd() * 100 | 0) + ',' + (160 + rnd() * 90 | 0) + ',' + (0.12 + rnd() * 0.25).toFixed(2) + ')';
            ctx.fillRect(x, y, 1.6, 1.6);
        }
        // Focos
        [[0.06, 0.0], [0.94, 0.0]].forEach(([fx, fy]) => {
            const g = ctx.createRadialGradient(W * fx, H * fy, 0, W * fx, H * fy, W * 0.45);
            g.addColorStop(0, 'rgba(255,255,240,0.55)');
            g.addColorStop(0.15, 'rgba(255,255,230,0.18)');
            g.addColorStop(1, 'rgba(255,255,230,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, W, H);
        });
        // Césped con franjas de corte
        path(ctx, [[-30, -14], [98, -14], [98, 113], [-30, 113]], true);
        ctx.save();
        ctx.clip();
        const step = 105 / 14;
        for (let y = -14, k = 0; y < 113; y += step, k++) {
            path(ctx, [[-30, y], [98, y], [98, y + step], [-30, y + step]], true);
            ctx.fillStyle = k % 2 ? '#1f8a45' : '#1a7a3c';
            ctx.fill();
        }
        // Iluminación y viñeta
        const light = ctx.createRadialGradient(W * 0.5, H * 0.62, 0, W * 0.5, H * 0.62, W * 0.85);
        light.addColorStop(0, 'rgba(255,255,220,0.16)');
        light.addColorStop(1, 'rgba(255,255,220,0)');
        ctx.fillStyle = light;
        ctx.fillRect(0, 0, W, H);
        const vig = ctx.createLinearGradient(0, 0, W, 0);
        vig.addColorStop(0, 'rgba(0,0,0,0.35)');
        vig.addColorStop(0.18, 'rgba(0,0,0,0)');
        vig.addColorStop(0.82, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(0,0,0,0.35)');
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, W, H);
        const far = ctx.createLinearGradient(0, geo.proj(34, 113).y, 0, geo.proj(34, 60).y);
        far.addColorStop(0, 'rgba(0,0,0,0.35)');
        far.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = far;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
        // Valla publicitaria del fondo
        path(ctx, [[-30, 111], [98, 111], [98, 111, 1.5], [-30, 111, 1.5]], true);
        const led = ctx.createLinearGradient(0, geo.proj(34, 111, 1.5).y, 0, geo.proj(34, 111, 0).y);
        led.addColorStop(0, '#1d4ed8');
        led.addColorStop(1, '#0b2a7a');
        ctx.fillStyle = led;
        ctx.fill();
        const bl = geo.proj(34, 111, 0.35);
        const bh = geo.proj(34, 111, 0).y - geo.proj(34, 111, 1.5).y;
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.font = '800 ' + Math.max(7, bh * 0.62).toFixed(1) + 'px Montserrat, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText('TU SOCCER MANAGER  ·  TSM  ·  TU SOCCER MANAGER', bl.x, bl.y);
        // Líneas
        ctx.strokeStyle = 'rgba(255,255,255,0.88)';
        ctx.lineJoin = 'round';
        const lw = (Y) => Math.max(1.1, 0.16 * geo.A / (Y + geo.d));
        const stroke = (pts, close, Y) => { path(ctx, pts, close); ctx.lineWidth = lw(Y); ctx.stroke(); };
        stroke([[0, 0], [68, 0], [68, 105], [0, 105]], true, 40);
        stroke([[0, 52.5], [68, 52.5]], false, 52.5);
        stroke(arcPts(34, 52.5, 9.15, 0, Math.PI * 2, 90), true, 52.5);
        stroke([[13.84, 0], [13.84, 16.5], [54.16, 16.5], [54.16, 0]], false, 8);
        stroke([[13.84, 105], [13.84, 88.5], [54.16, 88.5], [54.16, 105]], false, 97);
        stroke([[24.84, 0], [24.84, 5.5], [43.16, 5.5], [43.16, 0]], false, 3);
        stroke([[24.84, 105], [24.84, 99.5], [43.16, 99.5], [43.16, 105]], false, 102);
        stroke(arcPts(34, 11, 9.15, 0.6435, Math.PI - 0.6435, 40), false, 18);
        stroke(arcPts(34, 94, 9.15, Math.PI + 0.6435, 2 * Math.PI - 0.6435, 40), false, 87);
        stroke(arcPts(0, 0, 1, 0, Math.PI / 2, 10), false, 0);
        stroke(arcPts(68, 0, 1, Math.PI / 2, Math.PI, 10), false, 0);
        stroke(arcPts(0, 105, 1, -Math.PI / 2, 0, 10), false, 105);
        stroke(arcPts(68, 105, 1, Math.PI, 1.5 * Math.PI, 10), false, 105);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        [[34, 11], [34, 94], [34, 52.5]].forEach(([x, y]) => { const p = geo.proj(x, y); ctx.beginPath(); ctx.ellipse(p.x, p.y, 2.6 * p.k, 1.8 * p.k, 0, 0, Math.PI * 2); ctx.fill(); });
        // Portería del fondo
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.2;
        path(ctx, [[30.34, 105], [30.34, 105, 2.44], [37.66, 105, 2.44], [37.66, 105]]); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.25)';
        path(ctx, [[30.34, 105, 2.44], [30.34, 107, 2.2], [37.66, 107, 2.2], [37.66, 105, 2.44]]); ctx.stroke();
    }

    function drawGoal(c, W, H, dpr) {
        const ctx = setupCanvas(c, W, H, dpr);
        const L = 30.34, R = 37.66, T = 2.44, BK = -2.2, BT = 2.0;
        // Sombra en el césped
        path(ctx, [[L - 0.3, 0.6], [R + 0.3, 0.6], [R + 0.6, BK - 0.6], [L - 0.6, BK - 0.6]], true);
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fill();
        // Red: techo, fondo y laterales
        const net = 'rgba(255,255,255,0.07)';
        ctx.fillStyle = net;
        path(ctx, [[L, 0, T], [R, 0, T], [R, BK, BT], [L, BK, BT]], true); ctx.fill();
        path(ctx, [[L, BK, 0], [R, BK, 0], [R, BK, BT], [L, BK, BT]], true); ctx.fill();
        path(ctx, [[L, 0, 0], [L, 0, T], [L, BK, BT], [L, BK, 0]], true); ctx.fill();
        path(ctx, [[R, 0, 0], [R, 0, T], [R, BK, BT], [R, BK, 0]], true); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 0.7;
        for (let i = 0; i <= 14; i++) {
            const x = L + (R - L) * i / 14;
            path(ctx, [[x, 0, T], [x, BK, BT], [x, BK, 0]]); ctx.stroke();
        }
        for (let j = 1; j <= 5; j++) {
            const z = BT * j / 5;
            path(ctx, [[L, BK, z], [R, BK, z]]); ctx.stroke();
            const f = j / 5;
            path(ctx, [[L, BK * f, T + (BT - T) * f], [R, BK * f, T + (BT - T) * f]]); ctx.stroke();
        }
        for (let j = 1; j <= 4; j++) {
            const z = BT * j / 5;
            path(ctx, [[L, 0, z * T / BT], [L, BK, z]]); ctx.stroke();
            path(ctx, [[R, 0, z * T / BT], [R, BK, z]]); ctx.stroke();
        }
        // Postes y larguero
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(0,0,0,0.5)';
        ctx.shadowBlur = 6;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(2.5, 0.14 * geo.A / geo.d);
        path(ctx, [[L, 0, 0], [L, 0, T], [R, 0, T], [R, 0, 0]]);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 1.2;
        path(ctx, [[L, BK, 0], [L, BK, BT], [R, BK, BT], [R, BK, 0]]); ctx.stroke();
    }

    function lineGroups() {
        const ordered = getOrderedPlayersWithNumbers();
        const starters = ordered.filter((o) => o.type === 'titular');
        const subs = ordered.filter((o) => o.type === 'suplente');
        const groups = { GK: [], DF: [], DM: [], MF: [], AM: [], FW: [] };
        starters.forEach((o) => { (groups[o.position] || groups.MF).push(o); });
        return { starters, subs, groups };
    }
    // Reparto uniforme y simétrico de una línea: se conserva el orden izquierda→derecha que marcan las
    // posiciones laterales, y cada jugador ocupa su hueco equiespaciado y centrado.
    const LINE_GAP = { 2: 24, 3: 19, 4: 15.5, 5: 13, 6: 11 };
    function evenLine(items) {
        const n = items.length;
        if (!n) return [];
        const arr = items.map((it, i) => ({ it, i, x: customX[it.player.name] != null ? customX[it.player.name] : i }));
        arr.sort((a, b) => (a.x - b.x) || (a.i - b.i));
        if (n === 1) { arr[0].x = 34; return arr; }
        const gap = LINE_GAP[n] || Math.max(8, 56 / (n - 1));
        arr.forEach((a, k) => { a.x = 34 + (k - (n - 1) / 2) * gap; });
        return arr;
    }
    function layoutLine(items, pos) {
        if (pos === 'GK') return items.map((it) => ({ it, x: 34 })); // el portero siempre va centrado delante de la portería
        if (pos !== 'GK') return evenLine(items);
        const n = items.length;
        if (!n) return [];
        const step = Math.min(18, 60 / n);
        const gap = Math.min(10, step * 0.9);
        const arr = items.map((it, i) => ({ it, x: customX[it.player.name] != null ? customX[it.player.name] : 34 + (i - (n - 1) / 2) * step }));
        arr.sort((a, b) => a.x - b.x);
        for (let i = 1; i < n; i++) arr[i].x = Math.max(arr[i].x, arr[i - 1].x + gap);
        if (arr[n - 1].x > 64) { arr[n - 1].x = 64; for (let i = n - 2; i >= 0; i--) arr[i].x = Math.min(arr[i].x, arr[i + 1].x - gap); }
        if (arr[0].x < 4) { arr[0].x = 4; for (let i = 1; i < n; i++) arr[i].x = Math.max(arr[i].x, arr[i - 1].x + gap); }
        return arr;
    }
    function faceOf(name) {
        const u = playerImages[name];
        return u && !/placeholder/.test(u) ? u : '';
    }
    function fichaHTML(o, where, extraStyle) {
        const p = o.player, pos = o.position;
        const flag = flags[(p.nat || '').toLowerCase()] || '';
        const baja = !p.isAvailable ? (p.inj > 0 ? 'LES ' + p.inj : 'SAN ' + p.sus) : '';
        const short = formatPlayerName(p.name);
        const ini = short.replace(/\./g, '').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
        const face = faceOf(p.name);
        const title = short + ' · ' + (POS_NAMES[pos] || pos) + ' · Fit ' + p.fit + '%' + (baja ? ' · ' + bajaText(p) : '');
        return '<div class="ficha pos-' + pos.toLowerCase() + (where === 'banca' ? ' banca' : '') + (baja ? ' ficha-baja' : '') + '" data-name="' + esc(p.name) + '" data-where="' + where + '" title="' + esc(title) + '" style="--c:' + (POS_COLORS[pos] || '#64748b') + ';' + (extraStyle || '') + '">' +
            '<div class="ficha-sombra"></div><div class="ficha-cuerpo"><div class="ficha-cara"><span class="ficha-ini">' + esc(ini) + '</span>' +
            (face ? '<img src="' + esc(face) + '" alt="" draggable="false" onerror="this.remove()">' : '') + '</div>' +
            '<span class="ficha-num">' + o.number + '</span><span class="ficha-pos">' + pos + '</span>' +
            (baja ? '<span class="ficha-baja-tag">' + baja + '</span>' : '') + '</div>' +
            '<div class="ficha-nombre">' + (flag ? '<img class="ficha-flag" src="' + esc(flag) + '" alt="" draggable="false">' : '') + '<span>' + esc(short) + '</span></div></div>';
    }
    function drawTokens(wrap) {
        const { starters, subs, groups } = lineGroups();
        lastLayout = {};
        let html = '';
        Object.keys(groups).forEach((pos) => {
            layoutLine(groups[pos], pos).forEach(({ it, x }) => {
                const Y = Y_DEF[pos];
                const p = geo.proj(x, Y, 0);
                lastLayout[it.player.name] = { X: x, Y };
                const s = (0.55 + 0.45 * p.k).toFixed(3);
                html += fichaHTML(it, 'campo', 'left:' + p.x.toFixed(1) + 'px;top:' + p.y.toFixed(1) + 'px;--s:' + s + ';z-index:' + Math.round(2000 - Y * 10) + ';');
            });
        });
        const box = wrap.querySelector('.c3-fichas');
        const prevPos = {};
        box.querySelectorAll('.ficha').forEach((f) => { prevPos[f.dataset.name] = [parseFloat(f.style.left), parseFloat(f.style.top)]; });
        box.innerHTML = html;
        const movers = [];
        box.querySelectorAll('.ficha').forEach((f) => {
            const p0 = prevPos[f.dataset.name];
            if (!p0 || !isFinite(p0[0])) return;
            const dx = p0[0] - parseFloat(f.style.left), dy = p0[1] - parseFloat(f.style.top);
            if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
            f.style.transition = 'none';
            f.style.transform = 'translate(calc(-50% + ' + dx.toFixed(1) + 'px), calc(-100% + ' + dy.toFixed(1) + 'px)) scale(var(--s, 1))';
            movers.push(f);
        });
        if (movers.length) {
            void box.offsetWidth;
            requestAnimationFrame(() => movers.forEach((f) => { f.style.transition = ''; f.style.transform = ''; }));
        }
        wrap.querySelector('.c3-vacio').hidden = starters.length > 0;
        let bench = subs.map((o) => fichaHTML(o, 'banca', '')).join('');
        for (let i = subs.length; i < 5; i++) {
            bench += '<div class="ficha banca vacia"><div class="ficha-cuerpo"><div class="ficha-cara"><span class="ficha-ini">' + (12 + i) + '</span></div></div><div class="ficha-nombre"><span>Libre</span></div></div>';
        }
        wrap.querySelector('.c3-banq-fichas').innerHTML = bench;
    }
    function formationText() {
        const st = selectedPlayers.slice(0, 11).filter((s) => s.player);
        const c = { DF: 0, DM: 0, MF: 0, AM: 0, FW: 0 };
        st.forEach((s) => { if (c[s.position] !== undefined) c[s.position]++; });
        const f = ['DF', 'DM', 'MF', 'AM', 'FW'].map((k) => c[k]).filter((n) => n > 0).join('-');
        if (!f) return '—';
        return st.length < 11 ? f + ' (' + st.length + '/11)' : f;
    }
    function updateHead() {
        const wrap = document.querySelector('#visualFieldContainer .campo3d-wrap');
        if (!wrap) return;
        wrap.querySelector('.c3-form').textContent = formationText();
        refreshFormUI();
        const t = $('tactics-btn').dataset.value;
        wrap.querySelector('.c3-tac').textContent = t ? t + ' · ' + getTacticDescription(t) : '—';
    }

    // ------------------------------------------------------------------
    // Arrastrar y soltar (Pointer Events: ratón y táctil)
    // ------------------------------------------------------------------
    const slotOf = (name) => selectedPlayers.findIndex((s) => s.player && s.player.name === name);
    const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    function refreshAll() { displayPlayers(); updatePKTakerSelect(); updateLineup(); updateConditionalsDeleteSelect(); }

    const doMove = track(function (name, pos, X) {
        const i = slotOf(name);
        if (i < 0) return;
        selectedPlayers[i].position = pos;
        selectedPlayers[i].player.customPosition = pos;
        if (pos === 'GK') delete customX[name]; else customX[name] = clamp(X, 3, 65);
        refreshAll();
    });
    const doSwapIn = track(function (s, k) {
        const st = selectedPlayers[s], sb = selectedPlayers[k];
        const pos = st.position;
        const lay = lastLayout[st.player.name];
        selectedPlayers[s] = { player: sb.player, position: pos };
        selectedPlayers[k] = { player: st.player, position: pos };
        sb.player.customPosition = pos;
        st.player.customPosition = pos;
        if (lay) customX[sb.player.name] = lay.X;
        delete customX[st.player.name];
        refreshAll();
    });
    const doSwapStarters = track(function (i, j) {
        const a = selectedPlayers[i], b = selectedPlayers[j];
        const pa = a.player, pb = b.player;
        const la = lastLayout[pa.name], lb = lastLayout[pb.name];
        a.player = pb; b.player = pa;
        pb.customPosition = a.position; pa.customPosition = b.position;
        if (la) customX[pb.name] = la.X;
        if (lb) customX[pa.name] = lb.X;
        refreshAll();
    });
    const doSwapBench = track(function (i, j) {
        const t = selectedPlayers[i];
        selectedPlayers[i] = selectedPlayers[j];
        selectedPlayers[j] = t;
        refreshAll();
    });

    function evaluateSwap(i, j) {
        const a = selectedPlayers[i], b = selectedPlayers[j];
        const other = formatPlayerName(b.player.name);
        if (i < 11 && j < 11) {
            if ((a.position === 'GK') !== (b.position === 'GK')) return { ok: false, msg: 'El portero no puede intercambiarse con un jugador de campo' };
            return { ok: true, label: '⇄ Intercambiar con ' + other, apply: () => doSwapStarters(i, j) };
        }
        if (i >= 11 && j >= 11) return { ok: true, label: '⇄ Reordenar banquillo', apply: () => doSwapBench(i, j) };
        const s = i < 11 ? i : j, k = i < 11 ? j : i;
        if ((selectedPlayers[s].position === 'GK') !== (selectedPlayers[k].position === 'GK')) return { ok: false, msg: 'El portero solo puede cambiarse por el portero suplente' };
        return { ok: true, label: '⇄ Cambio con ' + other, apply: () => doSwapIn(s, k) };
    }
    function evaluateTarget(cx, cy, dx, dy) {
        const d = drag;
        const fromIdx = slotOf(d.name);
        if (fromIdx < 0) return null;
        const from = selectedPlayers[fromIdx];
        const els = document.elementsFromPoint(cx, cy);
        let otherEl = null;
        for (const e of els) {
            const f = e.closest && e.closest('.ficha');
            if (f && f !== d.el && !f.classList.contains('ficha-ghost') && !f.classList.contains('vacia')) { otherEl = f; break; }
        }
        if (otherEl) {
            const j = slotOf(otherEl.dataset.name);
            if (j >= 0 && j !== fromIdx) { const r = evaluateSwap(fromIdx, j); r.el = otherEl; return r; }
        }
        const campo = d.wrap.querySelector('.campo3d');
        const cr = campo.getBoundingClientRect();
        if (inside(cr, cx, cy)) {
            if (fromIdx >= 11) return { ok: false, msg: 'Suelta al suplente encima de un titular para hacer el cambio' };
            const p = geo.inv(d.ax + dx - cr.left, d.ay + dy - cr.top);
            if (p.X < -2 || p.X > 70 || p.Y < -3 || p.Y > 104) return { ok: false, msg: 'Fuera del campo' };
            let band = null;
            BANDS.forEach(([b, a, z]) => { if (p.Y >= a && p.Y < z) band = b; });
            const name = d.name;
            if (from.position === 'GK') {
                if (band !== 'GK') return { ok: false, band, msg: 'El portero tiene que quedarse en la portería' };
                return { ok: true, band, label: 'Centrado en la portería', apply: () => doMove(name, 'GK', 34) };
            }
            if (band === 'GK') return { ok: false, band, msg: 'Solo puede haber un portero titular' };
            const label = band === from.position ? 'Mover en la línea' : '→ ' + band + ' · ' + POS_NAMES[band];
            return { ok: true, band, label, apply: () => doMove(name, band, p.X) };
        }
        const br = d.wrap.querySelector('.c3-banquillo').getBoundingClientRect();
        if (inside(br, cx, cy)) return { ok: false, msg: fromIdx < 11 ? 'Suéltalo encima de un suplente para hacer el cambio' : 'Suéltalo encima de otro jugador' };
        return null;
    }

    function onPointerDown(e) {
        const el = e.target.closest('.ficha');
        if (!el || el.classList.contains('vacia') || (e.button !== undefined && e.button !== 0)) return;
        drag = { el, wrap: e.currentTarget, name: el.dataset.name, x0: e.clientX, y0: e.clientY, moved: false, id: e.pointerId, ghost: null, target: null };
        try { el.setPointerCapture(e.pointerId); } catch (err) { /* nada */ }
        e.preventDefault();
    }
    function startGhost() {
        snd('coger');
        const d = drag;
        const r = d.el.getBoundingClientRect();
        d.s = d.el.classList.contains('banca') ? 1 : (parseFloat(d.el.style.getPropertyValue('--s')) || 1);
        d.ax = r.left + r.width / 2;
        d.ay = r.bottom;
        const g = d.el.cloneNode(true);
        g.classList.add('ficha-ghost');
        g.classList.remove('banca');
        g.style.left = r.left + 'px';
        g.style.top = r.top + 'px';
        g.style.setProperty('--f', getComputedStyle(d.el).getPropertyValue('--f'));
        g.style.zIndex = '';
        const hint = document.createElement('div');
        hint.className = 'ghost-hint';
        g.appendChild(hint);
        document.body.appendChild(g);
        d.ghost = g;
        d.el.classList.add('ficha-origen');
        d.moved = true;
    }
    function onPointerMove(e) {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
        if (!drag.moved) { if (Math.hypot(dx, dy) < 6) return; startGhost(); }
        drag.ghost.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + (drag.s * 1.08).toFixed(3) + ')';
        const t = evaluateTarget(e.clientX, e.clientY, dx, dy);
        drag.target = t;
        const hint = drag.ghost.querySelector('.ghost-hint');
        hint.textContent = t ? (t.ok ? t.label : t.msg) : '';
        hint.className = 'ghost-hint' + (t ? (t.ok ? '' : ' no') : ' oculto');
        drag.wrap.querySelectorAll('.ficha-objetivo').forEach((x) => x.classList.remove('ficha-objetivo'));
        if (t && t.el) t.el.classList.add('ficha-objetivo');
        showBand(t && t.band ? t.band : null, t && t.ok);
    }
    function endDrag() {
        const d = drag;
        drag = null;
        if (!d) return null;
        try { d.el.releasePointerCapture(d.id); } catch (err) { /* nada */ }
        showBand(null);
        d.wrap.querySelectorAll('.ficha-objetivo').forEach((x) => x.classList.remove('ficha-objetivo'));
        return d;
    }
    function snapBack(d) {
        const g = d.ghost;
        if (!g) return;
        g.style.transition = 'transform .22s ease';
        g.style.transform = 'translate(0,0) scale(' + d.s + ')';
        const q = g.querySelector('.ghost-hint');
        if (q) q.remove();
        setTimeout(() => { g.remove(); d.el.classList.remove('ficha-origen'); }, 230);
    }
    function onPointerUp(e) {
        if (!drag || e.pointerId !== drag.id) return;
        const d = endDrag();
        if (!d.moved) { showPlayerStats(d.name); return; }
        const t = d.target;
        if (t && t.ok) {
            d.ghost.remove();
            snd(/^\u21c4/.test(t.label || '') ? 'intercambio' : 'soltar');
            t.apply();
        } else {
            snapBack(d);
            snd('error');
            flashMsg(t && t.msg ? t.msg : 'Suelta al jugador dentro del campo o encima de un compañero');
        }
    }
    function onPointerCancel(e) {
        if (!drag || e.pointerId !== drag.id) return;
        const d = endDrag();
        if (d.moved) snapBack(d);
    }
    function showBand(pos, ok) {
        const wrap = document.querySelector('#visualFieldContainer .campo3d-wrap');
        if (!wrap) return;
        const el = wrap.querySelector('.c3-banda');
        if (!pos || !geo) { el.hidden = true; return; }
        const b = BANDS.find((x) => x[0] === pos);
        const a = Math.max(b[1], -1), z = Math.min(b[2], 105);
        const pts = [[-1, a], [69, a], [69, z], [-1, z]].map(([X, Y]) => geo.proj(X, Y));
        el.style.clipPath = 'polygon(' + pts.map((p) => p.x.toFixed(1) + 'px ' + p.y.toFixed(1) + 'px').join(',') + ')';
        el.classList.toggle('no', !ok);
        const m = geo.proj(34, (a + z) / 2);
        const span = el.querySelector('span');
        span.textContent = pos + ' · ' + POS_NAMES[pos];
        span.style.left = m.x + 'px';
        span.style.top = m.y + 'px';
        el.hidden = false;
    }

    // ------------------------------------------------------------------
    // Arrastrar jugadores de la lista al campo (ratón: arrastrar; táctil: mantener pulsada la tarjeta y arrastrar).
    // Soltar en un hueco del campo = colocarlo como si se hubiera elegido con un clic (misma función selectPlayer);
    // soltar encima de un jugador = lo sustituye y el anterior vuelve a la lista.
    // ------------------------------------------------------------------
    const playerByName = (name) => players.find((p) => p.name === name);
    const dropPlace = track(function (name, band, X) {
        const p = playerByName(name);
        if (!p) return;
        selectPlayer(p);
        const i = slotOf(name);
        if (i < 0 || i >= 11) return;
        selectedPlayers[i].position = band;
        p.customPosition = band;
        if (band === 'GK') delete customX[name]; else customX[name] = clamp(X, 3, 65);
        refreshAll();
    });
    const dropBench = track(function (name) {
        const p = playerByName(name);
        if (!p) return;
        selectPlayer(p);
    });
    const dropReplace = track(function (name, j) {
        const p = playerByName(name), slot = selectedPlayers[j];
        if (!p || !slot || !slot.player) return;
        const prev = slot.player, pos = slot.position, lay = lastLayout[prev.name];
        selectedPlayers[j] = { player: p, position: pos };
        p.customPosition = pos;
        if (lay && pos !== 'GK') customX[p.name] = lay.X;
        delete customX[prev.name];
        refreshAll();
    });
    (function () {
        const HOLD = 260, SLOP = 9;
        let ld = null, swallowUntil = 0, scrollTimer = 0;
        const fieldWrap = () => (document.body.classList.contains('campo-on') && geo ? document.querySelector('#visualFieldContainer .campo3d-wrap') : null);
        function evalDrop(cx, fy) {
            const p = playerByName(ld.name);
            const wrap = fieldWrap();
            if (!p || !wrap) return null;
            const campo = wrap.querySelector('.campo3d');
            const f = parseFloat(campo.style.getPropertyValue('--f')) || 40;
            const els = document.elementsFromPoint(cx, fy - 6);
            let tok = null;
            for (const e of els) {
                const t = e.closest && e.closest('.ficha');
                if (t && !t.classList.contains('ficha-ghost') && !t.classList.contains('vacia') && t.dataset.name) { tok = t; break; }
            }
            if (tok) {
                const j = slotOf(tok.dataset.name);
                if (j >= 0) {
                    const prev = selectedPlayers[j];
                    if ((prev.position === 'GK') !== (p.position === 'GK')) return { ok: false, msg: prev.position === 'GK' ? 'El portero solo puede sustituirse por otro portero' : 'Un portero no puede ocupar un puesto de campo', el: tok };
                    return { ok: true, label: 'Sustituye a ' + formatPlayerName(prev.player.name), el: tok, apply: () => dropReplace(p.name, j) };
                }
            }
            const cr = campo.getBoundingClientRect();
            if (inside(cr, cx, fy)) {
                const q = geo.inv(cx - cr.left, fy - cr.top);
                if (q.X < -2 || q.X > 70 || q.Y < -3 || q.Y > 104) return { ok: false, msg: 'Fuera del campo' };
                let band = null;
                BANDS.forEach(([b, a, z]) => { if (q.Y >= a && q.Y < z) band = b; });
                if (selectedPlayers.filter((s) => s.player).length >= 16) return { ok: false, band, msg: 'Ya hay 16 jugadores: suéltalo encima de uno para sustituirlo' };
                let t = -1;
                for (let k = 0; k < selectedPlayers.length; k++) if (!selectedPlayers[k].player) { t = k; break; }
                const starterFree = t === -1 ? selectedPlayers.length < 11 : t < 11;
                if (!starterFree) return { ok: false, band, msg: 'Ya hay 11 titulares: suéltalo encima de uno para sustituirlo' };
                if (selectedPlayers.length === 0 && p.position !== 'GK') return { ok: false, band, msg: 'El primer jugador debe ser un portero' };
                const gks = selectedPlayers.slice(0, 11).filter((s) => s.player && s.position === 'GK').length;
                if (p.position === 'GK') {
                    if (band !== 'GK') return { ok: false, band, msg: 'El portero tiene que ir en la portería' };
                    if (gks >= 1) return { ok: false, band, msg: 'Solo puede haber un portero en el once titular' };
                } else if (band === 'GK') return { ok: false, band, msg: 'Solo puede haber un portero titular' };
                return { ok: true, band, label: band === 'GK' ? 'Portero (centrado en la portería)' : '→ ' + band + ' · ' + POS_NAMES[band], apply: () => dropPlace(p.name, band, q.X) };
            }
            const br = wrap.querySelector('.c3-banquillo').getBoundingClientRect();
            if (inside(br, cx, fy)) {
                if (selectedPlayers.filter((s) => s.player).length >= 16) return { ok: false, bench: true, msg: 'Ya hay 16 jugadores: suéltalo encima de un suplente para sustituirlo' };
                let t = -1;
                for (let k = 0; k < selectedPlayers.length; k++) if (!selectedPlayers[k].player) { t = k; break; }
                const free = t === -1 ? selectedPlayers.length : t;
                if (free < 11) return { ok: false, bench: true, msg: 'Primero coloca los 11 titulares; después, los suplentes' };
                if (free === 11 && p.position !== 'GK') return { ok: false, bench: true, msg: 'El primer suplente debe ser un portero' };
                if (p.position === 'GK' && selectedPlayers.slice(11).filter((s) => s.player && s.position === 'GK').length >= 1) return { ok: false, bench: true, msg: 'Solo puede haber un portero en los suplentes' };
                return { ok: true, bench: true, label: 'Al banquillo', apply: () => dropBench(p.name) };
            }
            return null;
        }
        function footOf() { return ld.cy + (ld.type === 'mouse' ? 4 : -46); }
        function placeGhost() {
            const g = ld.ghost, r = g.getBoundingClientRect();
            g.style.left = (ld.cx - r.width / 2) + 'px';
            g.style.top = (footOf() - r.height) + 'px';
        }
        function startDrag() {
            const wrap = fieldWrap();
            if (!wrap) { cancel(); return; }
            const p = playerByName(ld.name);
            const campo = wrap.querySelector('.campo3d');
            const tpl = document.createElement('div');
            tpl.innerHTML = fichaHTML({ player: p, position: p.position, number: '' }, 'campo', '');
            const g = tpl.firstChild;
            g.classList.add('ficha-ghost');
            g.style.setProperty('--f', (campo.style.getPropertyValue('--f') || '40px'));
            g.style.setProperty('--s', '1.08');
            g.style.transform = 'scale(1.08)';
            g.style.transformOrigin = '50% 100%';
            const hint = document.createElement('div');
            hint.className = 'ghost-hint oculto';
            g.appendChild(hint);
            document.body.appendChild(g);
            ld.ghost = g;
            ld.active = true;
            ld.card.classList.add('ficha-origen');
            document.body.classList.add('elb-arrastrando');
            snd('coger');
            if (ld.type !== 'mouse' && navigator.vibrate) { try { navigator.vibrate(12); } catch (e) { /* nada */ } }
            placeGhost();
            scrollTimer = setInterval(autoScroll, 30);
            update();
        }
        function update() {
            if (!ld || !ld.active) return;
            placeGhost();
            const t = evalDrop(ld.cx, footOf());
            ld.target = t;
            const hint = ld.ghost.querySelector('.ghost-hint');
            hint.textContent = t ? (t.ok ? t.label : t.msg) : '';
            hint.className = 'ghost-hint' + (t ? (t.ok ? '' : ' no') : ' oculto');
            document.querySelectorAll('.ficha-objetivo').forEach((x) => x.classList.remove('ficha-objetivo'));
            const bq = document.querySelector('.c3-banquillo'); if (bq) bq.classList.remove('objetivo');
            if (t && t.el && t.ok) t.el.classList.add('ficha-objetivo');
            const bq2 = document.querySelector('.c3-banquillo'); if (bq2) bq2.classList.toggle('objetivo', !!(t && t.bench && t.ok));
            showBand(t && t.band ? t.band : null, !!(t && t.ok));
        }
        function autoScroll() {
            if (!ld || !ld.active) return;
            const m = 70;
            if (ld.cy < m) window.scrollBy(0, -Math.ceil((m - ld.cy) / 4));
            else if (ld.cy > window.innerHeight - m) window.scrollBy(0, Math.ceil((ld.cy - (window.innerHeight - m)) / 4));
            else return;
            update();
        }
        function cleanup() {
            if (!ld) return;
            clearTimeout(ld.timer);
            clearInterval(scrollTimer);
            document.body.classList.remove('elb-arrastrando');
            document.querySelectorAll('.ficha-objetivo').forEach((x) => x.classList.remove('ficha-objetivo'));
            const bq = document.querySelector('.c3-banquillo'); if (bq) bq.classList.remove('objetivo');
            showBand(null);
            if (ld.card) ld.card.classList.remove('ficha-origen');
            if (ld.ghost) ld.ghost.remove();
            ld = null;
        }
        function cancel() { cleanup(); }
        document.addEventListener('pointerdown', (e) => {
            if (ld || (e.button !== undefined && e.button !== 0)) return;
            const card = e.target.closest && e.target.closest('.player-card[data-pname]');
            if (!card || e.target.closest('button, select, a, input') || !fieldWrap()) return;
            ld = { card, name: card.dataset.pname, id: e.pointerId, type: e.pointerType || 'mouse', x0: e.clientX, y0: e.clientY, cx: e.clientX, cy: e.clientY, active: false, ghost: null, target: null, timer: 0 };
            if (ld.type !== 'mouse') ld.timer = setTimeout(() => { if (ld && !ld.active) startDrag(); }, HOLD);
        });
        document.addEventListener('pointermove', (e) => {
            if (!ld || e.pointerId !== ld.id) return;
            ld.cx = e.clientX; ld.cy = e.clientY;
            const moved = Math.hypot(ld.cx - ld.x0, ld.cy - ld.y0);
            if (!ld.active) {
                if (ld.type === 'mouse') { if (moved >= 6) startDrag(); }
                else if (moved > SLOP) cancel();
                return;
            }
            e.preventDefault();
            update();
        });
        function finish(e, cancelled) {
            if (!ld || e.pointerId !== ld.id) return;
            if (!ld.active) { cancel(); return; }
            const t = ld.target, g = ld.ghost;
            swallowUntil = Date.now() + 500;
            if (!cancelled && t && t.ok) {
                cleanup();
                snd('soltar');
                t.apply();
            } else {
                const msg = !cancelled ? (t && t.msg ? t.msg : 'Suelta al jugador dentro del campo') : '';
                cleanup();
                if (msg) { snd('error'); flashMsg(msg); }
            }
        }
        document.addEventListener('pointerup', (e) => finish(e, false));
        document.addEventListener('pointercancel', (e) => finish(e, true));
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ld && ld.active) cancel(); });
        document.addEventListener('dragstart', (e) => { if (e.target.closest && e.target.closest('.player-card[data-pname]')) e.preventDefault(); });
        document.addEventListener('contextmenu', (e) => { if (ld) e.preventDefault(); });
        document.addEventListener('touchmove', (e) => { if (ld && ld.active && e.cancelable) e.preventDefault(); }, { passive: false });
        document.addEventListener('click', (e) => { if (Date.now() < swallowUntil && e.target.closest && e.target.closest('.player-card')) { e.stopPropagation(); e.preventDefault(); } }, true);
        window.elbDragState = () => (ld ? { active: ld.active, name: ld.name } : null);
        // Ayuda para pruebas: punto de pantalla del campo (X, Y en metros)
        window.elbFieldPoint = (X, Y) => {
            const c = document.querySelector('#visualFieldContainer .campo3d');
            if (!geo || !c) return null;
            const r = c.getBoundingClientRect(), p = geo.proj(X, Y, 0);
            return { x: r.left + p.x, y: r.top + p.y };
        };
    })();

    let msgTimer = null;
    function flashMsg(text) {
        const el = document.querySelector('#visualFieldContainer .c3-msg');
        if (!el) return;
        el.textContent = text;
        el.classList.add('show');
        clearTimeout(msgTimer);
        msgTimer = setTimeout(() => el.classList.remove('show'), 2000);
    }

    // ------------------------------------------------------------------
    // Selector de formación (clic en el recuadro «Formación» del campo)
    // ------------------------------------------------------------------
    const BAND_KEYS = ['DF', 'DM', 'MF', 'AM', 'FW'];
    // c = [DF, DM, MF, AM, FW]. Todas cumplen los límites de la comprobación (DF 2-6, MF 1-6, AM máx. 4, FW máx. 6)
    const FORMATIONS = [
        { c: [4, 0, 4, 0, 2], n: 'Clásica y equilibrada' },
        { c: [4, 0, 3, 0, 3], n: 'Tres delanteros' },
        { c: [4, 0, 5, 0, 1], n: 'Mediocampo poblado' },
        { c: [4, 0, 2, 3, 1], n: 'Doble pivote y tres mediapuntas' },
        { c: [4, 1, 4, 0, 1], n: 'Un pivote y cuatro de medio' },
        { c: [4, 1, 2, 1, 2], n: 'Rombo' },
        { c: [4, 0, 3, 1, 2], n: 'Tres de medio, mediapunta y dos arriba' },
        { c: [4, 1, 1, 1, 3], n: 'Un hombre por línea y tres arriba' },
        { c: [4, 0, 3, 2, 1], n: 'Árbol de Navidad' },
        { c: [4, 0, 4, 1, 1], n: 'Con segundo punta' },
        { c: [4, 0, 2, 2, 2], n: 'Dos pivotes, dos mediapuntas, dos puntas' },
        { c: [4, 0, 2, 0, 4], n: 'Muy ofensiva' },
        { c: [3, 0, 5, 0, 2], n: 'Línea de tres con carrileros' },
        { c: [3, 0, 4, 0, 3], n: 'Línea de tres y ataque triple' },
        { c: [3, 0, 4, 1, 2], n: 'Línea de tres con mediapunta' },
        { c: [3, 1, 4, 0, 2], n: 'Línea de tres con pivote' },
        { c: [5, 0, 3, 0, 2], n: 'Línea de cinco, dos delanteros' },
        { c: [5, 0, 4, 0, 1], n: 'Muy defensiva' },
        { c: [5, 0, 2, 1, 2], n: 'Línea de cinco con mediapunta' },
        { c: [5, 0, 2, 0, 3], n: 'Línea de cinco y ataque triple' }
    ];
    FORMATIONS.forEach((f) => {
        f.key = f.c.join(',');
        f.label = f.c.filter((x) => x > 0).join('-');
        f.desc = BAND_KEYS.map((k, i) => (f.c[i] ? f.c[i] + ' ' + k : '')).filter(Boolean).join(' · ');
    });

    function formationState() {
        const st = selectedPlayers.slice(0, 11);
        const filled = st.filter((s) => s.player);
        if (filled.length < 11) return { ok: false, why: 'Selecciona primero los 11 titulares para poder elegir la formación.' };
        const gk = st.filter((s) => s.position === 'GK').length;
        if (gk !== 1) return { ok: false, why: 'Necesitas exactamente un portero titular para elegir la formación.' };
        return { ok: true };
    }
    function currentKey() {
        const c = [0, 0, 0, 0, 0];
        selectedPlayers.slice(0, 11).forEach((s) => { if (s.player) { const i = BAND_KEYS.indexOf(s.position); if (i >= 0) c[i]++; } });
        return c.join(',');
    }
    function hungarian(a) {
        const n = a.length, INF = 1e18;
        const u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
        for (let i = 1; i <= n; i++) {
            p[0] = i;
            let j0 = 0;
            const minv = new Array(n + 1).fill(INF), used = new Array(n + 1).fill(false);
            do {
                used[j0] = true;
                const i0 = p[j0];
                let delta = INF, j1 = 0;
                for (let j = 1; j <= n; j++) {
                    if (used[j]) continue;
                    const cur = a[i0 - 1][j - 1] - u[i0] - v[j];
                    if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                    if (minv[j] < delta) { delta = minv[j]; j1 = j; }
                }
                for (let j = 0; j <= n; j++) {
                    if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
                }
                j0 = j1;
            } while (p[j0] !== 0);
            do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
        }
        const ans = new Array(n);
        for (let j = 1; j <= n; j++) ans[p[j] - 1] = j - 1;
        return ans;
    }
    // Idoneidad de un jugador para una línea: Tk para DF, Ps para DM/MF/AM, Sh para FW (con desempates)
    function slotScore(p, band, curPos) {
        const tk = p.tk || 0, ps = p.ps || 0, sh = p.sh || 0;
        let s;
        if (band === 'DF') s = tk;
        else if (band === 'DM') s = ps + 0.02 * tk;
        else if (band === 'MF') s = ps;
        else if (band === 'AM') s = ps + 0.02 * sh;
        else s = sh;
        const nat = p.position;
        if ((band === 'DF' && nat === 'DF') || (band === 'FW' && nat === 'FW') || ((band === 'DM' || band === 'MF' || band === 'AM') && nat === 'MF')) s += 0.5;
        if (band === curPos) s += 0.05;
        return s;
    }
    // Devuelve { slotIndex: banda } para los 10 jugadores de campo, o null si no se puede
    function assignFormation(f) {
        const st = formationState();
        if (!st.ok) return null;
        const idx = [];
        for (let i = 0; i < 11; i++) if (selectedPlayers[i].position !== 'GK') idx.push(i);
        if (idx.length !== 10) return null;
        const slots = [];
        BAND_KEYS.forEach((k, i) => { for (let n = 0; n < f.c[i]; n++) slots.push(k); });
        if (slots.length !== 10) return null;
        const cost = idx.map((si, r) => slots.map((b, j) => -(slotScore(selectedPlayers[si].player, b, selectedPlayers[si].position) - 1e-6 * (r + j))));
        const m = hungarian(cost);
        const out = {};
        idx.forEach((si, r) => { out[si] = slots[m[r]]; });
        return out;
    }
    const doFormation = track(function (f) {
        const asg = assignFormation(f);
        if (!asg) return;
        Object.keys(asg).forEach((k) => {
            const s = selectedPlayers[+k];
            s.position = asg[k];
            s.player.customPosition = asg[k];
            delete customX[s.player.name];
        });
        refreshAll();
    });
    function applyFormation(f) {
        if (f.key === currentKey()) { closeFormMenu(); snd('clic'); toast('Ya estás con la formación ' + f.label); return; }
        const before = JSON.stringify([customConditionals, suggestedSubs, suggestedConds]);
        doFormation(f);
        const after = JSON.stringify([customConditionals, suggestedSubs, suggestedConds]);
        closeFormMenu();
        snd('formacion');
        toast('Formación ' + f.label + ' aplicada' + (before !== after ? ' · condicionales ajustados a la nueva numeración ✓' : ''), 'ok');
    }
    function miniSVG(c) {
        const rows = [];
        BAND_KEYS.forEach((k, i) => { if (c[i] > 0) rows.push([k, c[i]]); });
        let s = '<svg viewBox="0 0 60 64" aria-hidden="true"><rect x="1.5" y="1.5" width="57" height="61" rx="6" class="mf-pitch"/>' +
            '<line x1="1.5" y1="26" x2="58.5" y2="26" class="mf-line"/><circle cx="30" cy="26" r="7" class="mf-line" fill="none"/>' +
            '<rect x="17" y="49" width="26" height="13.5" class="mf-line" fill="none"/>';
        s += '<circle cx="30" cy="57" r="3.4" fill="' + POS_COLORS.GK + '" class="mf-dot"/>';
        const top = 9, bottom = 43;
        rows.forEach((r, i) => {
            const y = rows.length === 1 ? 26 : bottom - i * (bottom - top) / (rows.length - 1);
            for (let j = 0; j < r[1]; j++) {
                const x = 6 + (j + 1) * 48 / (r[1] + 1);
                s += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="3.4" fill="' + POS_COLORS[r[0]] + '" class="mf-dot"/>';
            }
        });
        return s + '</svg>';
    }
    function formMenuHTML() {
        let h = '<div class="fm-head"><strong>Elige una formación</strong><span>Los 10 jugadores de campo se recolocan según sus atributos (Tk, Ps, Sh).</span></div><div class="fm-grid" role="listbox">';
        FORMATIONS.forEach((f, i) => {
            h += '<button type="button" class="fm-op" role="option" data-i="' + i + '" title="' + esc(f.label + ' · ' + f.desc + ' — ' + f.n) + '">' +
                miniSVG(f.c) + '<b>' + f.label + '</b><small>' + f.desc + '</small><i class="fas fa-check fm-ok"></i></button>';
        });
        return h + '</div>';
    }
    function refreshFormUI() {
        const wrap = document.querySelector('#visualFieldContainer .campo3d-wrap');
        if (!wrap) return;
        const chip = wrap.querySelector('.c3-formchip');
        const st = formationState();
        chip.classList.toggle('is-off', !st.ok);
        chip.setAttribute('aria-disabled', st.ok ? 'false' : 'true');
        chip.title = st.ok ? 'Cambiar de formación' : st.why;
        const cur = currentKey();
        wrap.querySelectorAll('.fm-op').forEach((b) => {
            const on = FORMATIONS[+b.dataset.i].key === cur;
            b.classList.toggle('actual', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
    }
    function openFormMenu() {
        const wrap = document.querySelector('#visualFieldContainer .campo3d-wrap');
        if (!wrap) return;
        const st = formationState();
        if (!st.ok) { flashMsg(st.why); return; }
        refreshFormUI();
        const menu = wrap.querySelector('.c3-formmenu');
        menu.hidden = false;
        wrap.querySelector('.c3-formchip').setAttribute('aria-expanded', 'true');
        const act = menu.querySelector('.fm-op.actual');
        if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
    }
    function closeFormMenu() {
        const wrap = document.querySelector('#visualFieldContainer .campo3d-wrap');
        if (!wrap) return;
        wrap.querySelector('.c3-formmenu').hidden = true;
        wrap.querySelector('.c3-formchip').setAttribute('aria-expanded', 'false');
    }
    function toggleFormMenu() {
        const m = document.querySelector('#visualFieldContainer .c3-formmenu');
        if (m && !m.hidden) closeFormMenu(); else openFormMenu();
    }
    document.addEventListener('pointerdown', (e) => {
        const m = document.querySelector('#visualFieldContainer .c3-formmenu');
        if (m && !m.hidden && !e.target.closest('.c3-formmenu') && !e.target.closest('.c3-formchip')) closeFormMenu();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFormMenu(); });

    // ------------------------------------------------------------------
    // Constructor visual de condicionales
    // Genera exactamente la misma sintaxis que valida validateConditional():
    //   acciones: SUB n|POS n POS · CHANGEPOS n POS · TACTIC x · CHANGEAGG 1-20
    //   condiciones (una o varias): MIN op 0-120 · SCORE op n · SHOTS op n · YELLOW|RED|INJURED n|POS|OPOS   (op: =, >=, <=)
    // ------------------------------------------------------------------
    const CE_POS = ['GK', 'DF', 'DM', 'MF', 'AM', 'FW'];
    const CE_TACT = ['A', 'C', 'D', 'E', 'L', 'N', 'P', 'T'];
    const CE_OPOS = ['OGK', 'ODF', 'ODM', 'OMF', 'OAM', 'OFW'];
    const CE_OPS = { '=': 'igual a', '>=': 'al menos', '<=': 'como mucho' };
    const ceState = { action: 'SUB', posTouched: false };
    const ceItems = () => { const all = getOrderedPlayersWithNumbers(); return { all, starters: all.filter((o) => o.type === 'titular'), subs: all.filter((o) => o.type === 'suplente') }; };
    const ceOptLabel = (o) => o.number + ' · ' + formatPlayerName(o.player.name) + ' (' + o.position + ') (' + o.player.fit + '%)';
    const ceOpts = (list) => list.map((o) => '<option value="' + o.number + '">' + esc(ceOptLabel(o)) + '</option>').join('');
    const ceLineOpts = () => CE_POS.map((p) => '<option value="' + p + '">Cualquier ' + p + ' (' + POS_NAMES[p].toLowerCase() + ')</option>').join('');
    function ceName(n) {
        const o = getOrderedPlayersWithNumbers().find((x) => String(x.number) === String(n));
        return o ? formatPlayerName(o.player.name) : 'el nº ' + n;
    }
    function ceWho(v, verbo) {
        if (CE_POS.indexOf(v) >= 0) return 'un ' + POS_NAMES[v].toLowerCase() + ' (' + v + ')';
        if (/^O(GK|DF|DM|MF|AM|FW)$/.test(v)) return 'un ' + POS_NAMES[v.slice(1)].toLowerCase() + ' rival (' + v + ')';
        if (v === 'OPL') return 'un jugador rival (OPL)';
        return ceName(v);
    }
    function ceScoreText(op, n) {
        if (op === '=' && n === 0) return 'estemos empatando';
        if (op === '<=' && n === -1) return 'vayamos perdiendo';
        if (op === '>=' && n === 1) return 'vayamos ganando';
        if (op === '<=' && n < 0) return 'perdamos por ' + (-n) + ' goles o más';
        if (op === '>=' && n > 0) return 'ganemos por ' + n + ' goles o más';
        if (op === '=' && n < 0) return 'perdamos por exactamente ' + (-n);
        if (op === '=' && n > 0) return 'ganemos por exactamente ' + n;
        return 'la diferencia de goles sea ' + CE_OPS[op] + ' ' + (n > 0 ? '+' : '') + n;
    }
    // Frase en español de una línea de condicional válida
    function ceDescribe(line) {
        const norm2 = String(line).trim().replace(/(MIN|SCORE|SHOTS)\s*(>=|<=|=)\s*/g, '$1 $2 ');
        const t = norm2.split(/\s+/);
        const i = t.indexOf('IF');
        if (i < 0) return line;
        const h = t.slice(0, i), c = t.slice(i + 1);
        let act = line;
        if (h[0] === 'SUB') act = 'Sustituir a ' + ceWho(h[1]) + ' por ' + ceName(h[2]) + ' (entra como ' + h[3] + ')';
        else if (h[0] === 'CHANGEPOS') act = 'Pasar a ' + ceName(h[1]) + ' a ' + h[2] + ' (' + (POS_NAMES[h[2]] || h[2]).toLowerCase() + ')';
        else if (h[0] === 'TACTIC') act = 'Cambiar la táctica a ' + h[1] + ' (' + getTacticDescription(h[1]) + ')';
        else if (h[0] === 'CHANGEAGG') act = 'Cambiar la agresividad a ' + h[1];
        const cl = [];
        for (let k = 0; k < c.length;) {
            const key = c[k];
            if (key === 'MIN') { const n = c[k + 2]; cl.push(c[k + 1] === '=' ? 'sea el minuto ' + n : c[k + 1] === '>=' ? 'sea el minuto ' + n + ' o posterior' : 'sea el minuto ' + n + ' o anterior'); k += 3; }
            else if (key === 'SCORE') { cl.push(ceScoreText(c[k + 1], parseInt(c[k + 2], 10))); k += 3; }
            else if (key === 'SHOTS') { cl.push('los disparos sean ' + CE_OPS[c[k + 1]] + ' ' + c[k + 2]); k += 3; }
            else if (key === 'INJURED') { cl.push('se lesione ' + ceWho(c[k + 1])); k += 2; }
            else if (key === 'YELLOW') { cl.push(ceWho(c[k + 1]) + ' vea tarjeta amarilla'); k += 2; }
            else if (key === 'RED') { cl.push(ceWho(c[k + 1]) + ' sea expulsado'); k += 2; }
            else k++;
        }
        const j = cl.length > 1 ? cl.slice(0, -1).join(', ') + ' y ' + cl[cl.length - 1] : cl[0] || '';
        return act + (j ? ' cuando ' + j : '') + '.';
    }

    const ceVal = (id) => { const e = $(id); return e ? e.value : ''; };
    const ceChk = (k) => { const e = $('ce-' + k + '-on'); return !!(e && e.checked); };
    function ceBuild() {
        const errs = [];
        const a = ceState.action;
        let head = '', lineMode = false, off = '';
        if (a === 'SUB') {
            off = ceVal('ce-off');
            const on = ceVal('ce-on'), pos = ceVal('ce-pos');
            lineMode = false; // ESMS admite cualquier condición también cuando sale «cualquiera de una línea»
            if (!off) errs.push('Elige quién sale.');
            if (!on) errs.push('Elige quién entra.');
            if (!pos) errs.push('Elige la posición con la que entra.');
            head = 'SUB ' + off + ' ' + on + ' ' + pos;
        } else if (a === 'CHANGEPOS') {
            const p = ceVal('ce-cp'), pos = ceVal('ce-cppos');
            if (!p) errs.push('Elige el jugador.');
            if (!pos) errs.push('Elige la nueva posición.');
            head = 'CHANGEPOS ' + p + ' ' + pos;
        } else if (a === 'TACTIC') {
            const t = ceVal('ce-tac');
            if (!t) errs.push('Elige la nueva táctica.');
            head = 'TACTIC ' + t;
        } else {
            head = 'CHANGEAGG ' + ceVal('ce-agg');
        }
        let tail;
        if (lineMode) {
            tail = 'IF ' + ceVal('ce-ev') + ' ' + off;
        } else {
            const parts = [];
            if (ceChk('min')) {
                const v = parseInt(ceVal('ce-min-val'), 10);
                if (!(v >= 1 && v <= 120)) errs.push('El minuto debe estar entre 1 y 120.');
                else parts.push('MIN ' + ceVal('ce-min-op') + ' ' + v);
            }
            if (ceChk('score')) parts.push('SCORE ' + ceVal('ce-score-op') + ' ' + parseInt(ceVal('ce-score-val'), 10));
            if (ceChk('shots')) {
                const v = parseInt(ceVal('ce-shots-val'), 10);
                if (!(v >= 0 && v <= 99)) errs.push('Indica el número de disparos.');
                else parts.push('SHOTS ' + ceVal('ce-shots-op') + ' ' + v);
            }
            [['yellow', 'YELLOW', 'la tarjeta amarilla'], ['red', 'RED', 'la tarjeta roja'], ['injured', 'INJURED', 'la lesión']].forEach((x) => {
                if (!ceChk(x[0])) return;
                const v = ceVal('ce-' + x[0] + '-who');
                if (!v) errs.push('Elige a quién afecta ' + x[2] + '.'); else parts.push(x[1] + ' ' + v);
            });
            if (!parts.length && !errs.length) errs.push('Marca al menos una condición: ¿cuándo debe ocurrir?');
            else if (!parts.length) errs.push('Marca al menos una condición: ¿cuándo debe ocurrir?');
            tail = 'IF ' + parts.join(' ');
        }
        const line = head + ' ' + tail;
        if (!errs.length && !validateConditional(line)) errs.push('Esta combinación no es válida para ESMS.');
        return { line, errs, lineMode };
    }

    function ceRenderFields() {
        const it = ceItems();
        const a = ceState.action;
        let h = '';
        if (a === 'SUB') {
            h = '<div class="ce-grid"><label><span>Sale</span><select id="ce-off"><option value="">Elige quién sale…</option>' +
                '<optgroup label="Titulares">' + ceOpts(it.starters) + '</optgroup><optgroup label="Suplentes (si ya han entrado)">' + ceOpts(it.subs) + '</optgroup><optgroup label="O cualquiera de una línea (el que peor esté jugando)">' + ceLineOpts() + '</optgroup></select></label>' +
                '<label><span>Entra</span><select id="ce-on"><option value="">Elige quién entra…</option>' + ceOpts(it.subs) + '</select></label>' +
                '<label><span>Posición al entrar</span><select id="ce-pos"><option value="">Elige posición…</option>' + CE_POS.map((p) => '<option value="' + p + '">' + p + ' · ' + POS_NAMES[p] + '</option>').join('') + '</select></label></div>';
        } else if (a === 'CHANGEPOS') {
            h = '<div class="ce-grid"><label><span>Jugador</span><select id="ce-cp"><option value="">Elige jugador…</option><optgroup label="Titulares">' + ceOpts(it.starters) + '</optgroup><optgroup label="Suplentes">' + ceOpts(it.subs) + '</optgroup></select></label>' +
                '<label><span>Nueva posición</span><select id="ce-cppos"><option value="">Elige posición…</option>' + CE_POS.filter((p) => p !== 'GK').map((p) => '<option value="' + p + '">' + p + ' · ' + POS_NAMES[p] + '</option>').join('') + '</select></label></div>';
        } else if (a === 'TACTIC') {
            h = '<div class="ce-grid"><label><span>Nueva táctica</span><select id="ce-tac"><option value="">Elige táctica…</option>' + CE_TACT.map((t) => '<option value="' + t + '">' + t + ' (' + getTacticDescription(t) + ')</option>').join('') + '</select></label></div>';
        } else {
            h = '<div class="ce-grid"><label class="ce-wide"><span>Nueva agresividad: <b id="ce-agg-out">10</b></span><input type="range" id="ce-agg" min="1" max="20" value="10"></label></div>';
        }
        $('ceFields').innerHTML = h;
        ceState.posTouched = false;
    }
    function ceCondsHTML() {
        const whoOpts = function () {
            const it = ceItems();
            return '<option value="">Elige…</option><optgroup label="Titulares">' + ceOpts(it.starters) + '</optgroup><optgroup label="Suplentes">' + ceOpts(it.subs) + '</optgroup><optgroup label="O cualquiera de una línea">' + ceLineOpts() + '</optgroup>' +
                '<optgroup label="Del rival">' + CE_OPOS.map((p) => '<option value="' + p + '">Cualquier ' + p.slice(1) + ' rival (' + POS_NAMES[p.slice(1)].toLowerCase() + ')</option>').join('') + '</optgroup>';
        };
        const opSel = (id) => '<select id="' + id + '"><option value="=">igual a</option><option value="&gt;=">al menos</option><option value="&lt;=">como mucho</option></select>';
        const row = (k, icon, title, body) => '<div class="ce-cond" data-k="' + k + '"><label class="ce-chk"><input type="checkbox" id="ce-' + k + '-on"><span><i class="fas ' + icon + '"></i> ' + title + '</span></label><div class="ce-cbody">' + body + '</div></div>';
        let scoreVals = '';
        for (let n = -5; n <= 5; n++) scoreVals += '<option value="' + n + '"' + (n === 0 ? ' selected' : '') + '>' + (n > 0 ? '+' + n : n) + '</option>';
        return '<div id="ceNormal">' +
            row('min', 'fa-clock', 'Minuto', '<span>es</span><select id="ce-min-op"><option value="=">exactamente</option><option value="&gt;=" selected>a partir de</option><option value="&lt;=">hasta</option></select><input type="number" id="ce-min-val" min="1" max="120" value="60"><span>min</span>') +
            row('score', 'fa-futbol', 'Marcador',
                '<div class="ce-chips"><button type="button" data-s="&lt;=|-1">Vamos perdiendo</button><button type="button" data-s="=|0">Empate</button><button type="button" data-s="&gt;=|1">Vamos ganando</button></div>' +
                '<div class="ce-row2"><span>o diferencia de goles</span>' + opSel('ce-score-op') + '<select id="ce-score-val">' + scoreVals + '</select></div>') +
            row('shots', 'fa-bullseye', 'Disparos', '<span>nº de disparos</span>' + opSel('ce-shots-op') + '<input type="number" id="ce-shots-val" min="0" max="99" value="5">') +
            row('injured', 'fa-kit-medical', 'Lesión', '<span>se lesiona</span><select id="ce-injured-who">' + whoOpts() + '</select>') +
            row('yellow', 'fa-square', 'Tarjeta amarilla', '<span>la ve</span><select id="ce-yellow-who">' + whoOpts() + '</select>') +
            row('red', 'fa-square', 'Tarjeta roja', '<span>la ve</span><select id="ce-red-who">' + whoOpts() + '</select>') +
            '</div>' +
            '<div id="ceLineMode" hidden><div class="ce-row2"><span>Se aplica cuando un jugador de esa línea</span><select id="ce-ev"><option value="INJURED">se lesione</option><option value="YELLOW">vea tarjeta amarilla</option><option value="RED">sea expulsado</option></select></div></div>';
    }
    function ceUpdate() {
        const b = ceBuild();
        $('ceNormal').hidden = b.lineMode;
        $('ceLineMode').hidden = !b.lineMode;
        document.querySelectorAll('#ceConds .ce-cond').forEach((r) => r.classList.toggle('on', r.querySelector('input[type=checkbox]').checked));
        const out = $('ce-agg-out');
        if (out && $('ce-agg')) out.textContent = $('ce-agg').value;
        const ok = !b.errs.length;
        $('ceSentence').textContent = ok ? ceDescribe(b.line) : 'Completa los pasos para ver aquí el resumen.';
        $('ceCode').textContent = ok ? b.line : '—';
        $('ceErrs').innerHTML = ok ? '' : b.errs.map((e) => '<li>' + esc(e) + '</li>').join('');
        $('ceResult').classList.toggle('ok', ok);
        $('ceAdd').disabled = !ok;
    }
    function ceRenderList() {
        const all = customConditionals.map((c, i) => ({ c, i, custom: true })).concat(suggestedSubs.concat(suggestedConds).map((c) => ({ c, custom: false })));
        $('ceList').innerHTML = all.length ? all.map((x) =>
            '<li><div><span class="cl-txt">' + esc(ceDescribe(x.c)) + '</span><code>' + esc(x.c) + '</code></div>' +
            (x.custom ? '<button type="button" class="ce-del" data-i="' + x.i + '" title="Quitar este condicional"><i class="fas fa-trash-can"></i></button>' : '<em>sugerido</em>') + '</li>').join('')
            : '<li class="vacio">Todavía no hay condicionales.</li>';
    }
    const ceAddLine = track(function (line) {
        customConditionals.push(line);
        updateLineup();
        updateConditionalsDeleteSelect();
        if (typeof updateCurrentConditionals === 'function') updateCurrentConditionals();
    });
    const ceDelLine = track(function (i) {
        if (i < 0 || i >= customConditionals.length) return;
        customConditionals.splice(i, 1);
        updateLineup();
        updateConditionalsDeleteSelect();
        if (typeof updateCurrentConditionals === 'function') updateCurrentConditionals();
    });
    // Tras añadir, el constructor vuelve a sus valores por defecto (como el modo simple); se mantiene el tipo de acción elegido
    function ceReset() {
        $('ceConds').innerHTML = ceCondsHTML();
        ceRenderFields();
        ceUpdate();
        const f = $('ceFields').querySelector('select,input');
        if (f && !('ontouchstart' in window)) f.focus();
    }
    function ceOpen() {
        $('ceConds').innerHTML = ceCondsHTML();
        ceRenderFields();
        ceRenderList();
        ceUpdate();
        $('ceOverlay').hidden = false;
        document.body.classList.add('ce-open');
        const f = $('ceFields').querySelector('select,input');
        if (f) setTimeout(() => f.focus(), 30);
    }
    function ceClose() { $('ceOverlay').hidden = true; document.body.classList.remove('ce-open'); }
    function ceBuildDom() {
        const ov = document.createElement('div');
        ov.id = 'ceOverlay';
        ov.className = 'ce-overlay';
        ov.hidden = true;
        ov.innerHTML =
            '<div class="ce-modal" role="dialog" aria-modal="true" aria-labelledby="ceTitle">' +
            '<button type="button" class="ce-x" id="ceClose" aria-label="Cerrar">×</button>' +
            '<h3 id="ceTitle"><i class="fas fa-wand-magic-sparkles"></i> Constructor de condicionales</h3>' +
            '<p class="ce-intro">Elige qué quieres que pase y cuándo. El código se genera solo, con los números de jugador siempre al día.</p>' +
            '<div class="ce-body">' +
            '<section class="ce-step"><h4><span>1</span> ¿Qué quieres que pase?</h4>' +
            '<div class="ce-seg" id="ceAction" role="tablist">' +
            '<button type="button" data-a="SUB" class="on"><i class="fas fa-right-left"></i> Sustitución</button>' +
            '<button type="button" data-a="CHANGEPOS"><i class="fas fa-arrows-up-down-left-right"></i> Cambio de posición</button>' +
            '<button type="button" data-a="TACTIC"><i class="fas fa-chess"></i> Táctica</button>' +
            '<button type="button" data-a="CHANGEAGG"><i class="fas fa-fire"></i> Agresividad</button></div>' +
            '<div id="ceFields"></div></section>' +
            '<section class="ce-step"><h4><span>2</span> ¿Cuándo?</h4><div id="ceConds"></div></section>' +
            '<section class="ce-result" id="ceResult"><h4><i class="fas fa-circle-check"></i> Resultado</h4><p id="ceSentence"></p><code id="ceCode"></code><ul id="ceErrs"></ul></section></div>' +
            '<div class="ce-foot"><div class="ce-actions"><button type="button" class="green" id="ceAdd"><i class="fas fa-plus"></i> Añadir condicional</button><button type="button" class="ce-ghost" id="ceClose2">Cerrar</button></div>' +
            '<section class="ce-list"><h4><i class="fas fa-list-check"></i> Condicionales actuales</h4><ul id="ceList"></ul></section></div></div>';
        document.body.appendChild(ov);
        ov.addEventListener('pointerdown', (e) => { if (e.target === ov) ceClose(); });
        $('ceClose').onclick = ceClose;
        $('ceClose2').onclick = ceClose;
        $('ceAction').addEventListener('click', (e) => {
            const b = e.target.closest('button[data-a]');
            if (!b) return;
            ceState.action = b.dataset.a;
            document.querySelectorAll('#ceAction button').forEach((x) => x.classList.toggle('on', x === b));
            ceRenderFields();
            ceUpdate();
        });
        ov.addEventListener('input', (e) => {
            const t = e.target;
            if (t.id === 'ce-pos') ceState.posTouched = true;
            const body = t.closest && t.closest('.ce-cbody');
            if (body) { const cb = body.parentNode.querySelector('input[type=checkbox]'); if (cb && !cb.checked) cb.checked = true; }
            if (t.id === 'ce-off' && !ceState.posTouched) {
                const o = ceItems().all.find((x) => String(x.number) === t.value);
                const ps = $('ce-pos');
                if (ps) ps.value = o ? o.position : (CE_POS.indexOf(t.value) >= 0 ? t.value : '');
            }
            ceUpdate();
        });
        ov.addEventListener('click', (e) => {
            const chip = e.target.closest('.ce-chips button');
            if (chip) {
                const p = chip.dataset.s.split('|');
                $('ce-score-op').value = p[0];
                $('ce-score-val').value = p[1];
                $('ce-score-on').checked = true;
                ceUpdate();
                return;
            }
            const del = e.target.closest('.ce-del');
            if (del) { ceDelLine(parseInt(del.dataset.i, 10)); snd('quitar'); ceRenderList(); toast('Condicional eliminado'); }
        });
        $('ceAdd').onclick = () => {
            const b = ceBuild();
            if (b.errs.length) return;
            ceAddLine(b.line);
            snd('anadir');
            ceRenderList();
            ceReset();
            toast('Condicional añadido ✓', 'ok');
        };
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('ceOverlay').hidden) ceClose(); });
        // Botón de acceso junto a «Añadir condicionales»
        const mgmt = document.querySelector('.conditionals-management');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'openCondEditor';
        btn.className = 'ce-open-btn';
        btn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Modo visual';
        btn.title = 'Crea condicionales eligiendo opciones, sin escribir código';
        btn.onclick = ceOpen;
        mgmt.insertBefore(btn, mgmt.children[1] || null);
    }

    // ------------------------------------------------------------------
    // Captura de pantalla
    // ------------------------------------------------------------------
    function capturar() {
        const wrap = document.querySelector('#visualFieldContainer .campo3d-wrap');
        if (!wrap || typeof html2canvas !== 'function') { alert('No se ha podido cargar la herramienta de captura.'); return; }
        wrap.classList.add('capturando');
        html2canvas(wrap, { useCORS: true, scale: 2, backgroundColor: '#0b1220', ignoreElements: (el) => el.classList && el.classList.contains('no-captura') })
            .then((canvas) => {
                const link = document.createElement('a');
                link.download = 'campo-alineacion.png';
                link.href = canvas.toDataURL('image/png');
                link.click();
            })
            .catch((err) => { console.error('Error en captura:', err); alert('Error al tomar la captura. Intenta de nuevo.'); })
            .finally(() => wrap.classList.remove('capturando'));
    }

    // ------------------------------------------------------------------
    // Arranque
    // ------------------------------------------------------------------
    function init() {
        buildUI();
        getH85().catch((err) => console.warn('h85 no disponible todavía:', err));
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    // Para pruebas automáticas
    window.__elb = { ceBuild, ceDescribe, FORMATIONS, assignFormation, getH85, snapshot, applyState, collectIssues, remapConditional, numbersByName, evaluateSwap, makeGeo, get geo() { return geo; }, get undoCount() { return undoStack.length; }, get currentTeam() { return currentTeam; } };
})();
