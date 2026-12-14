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
            '<button type="button" class="th-link" id="btnRecargar" title="Volver a leer la base de datos de jugadores"><i class="fas fa-rotate-right"></i> Recargar</button>' +
            '<button type="button" class="th-link" id="btnEmpezar" title="Borra la alineación guardada de este equipo"><i class="fas fa-eraser"></i> Empezar de nuevo</button></div></div>';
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

        $('btnRecargar').onclick = recargar;
        $('btnEmpezar').onclick = empezarDeNuevo;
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
        toggleVisualMode(false);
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
                currentTeam = { name: best.name, code: info.code, mundial: false };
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
        return prevResetAll.apply(this, arguments);
    };

    function applyTeamUI() {
        const h = $('teamHeader');
        if (!h) return;
        h.hidden = false;
        const name = currentTeam ? currentTeam.name : 'Plantilla importada';
        const badge = currentTeam ? teamBadges[currentTeam.name] : '';
        const img = $('teamHeaderBadge');
        if (badge) { img.src = badge; img.style.display = ''; } else { img.removeAttribute('src'); img.style.display = 'none'; }
        $('teamHeaderName').textContent = name;
        let meta = '';
        if (currentTeam && currentTeam.mundial) meta = 'Mundial 2026';
        else if (currentTeam && h85Cache && h85Cache.date) meta = 'Plantilla actualizada el ' + h85Cache.date;
        else meta = 'Plantilla pegada a mano';
        $('teamHeaderDate').textContent = meta;
        $('btnRecargar').style.display = currentTeam && !currentTeam.mundial ? '' : 'none';
        $('btnEmpezar').style.display = currentTeam ? '' : 'none';
    }

    async function recargar() {
        if (!currentTeam || currentTeam.mundial) return;
        const keep = snapshot();
        const ok = await loadTeamFromH85(currentTeam.name, { force: true, keep });
        if (ok) toast('Plantilla recargada' + (h85Cache && h85Cache.date ? ' (actualizada el ' + h85Cache.date + ')' : ''), 'ok');
    }

    function empezarDeNuevo() {
        if (!confirm('¿Empezar de nuevo? Se borrará la alineación guardada de este equipo.')) return;
        pushUndo(snapshot());
        applyState({ abbr: currentTeam && currentTeam.code ? currentTeam.code.toUpperCase() : $('teamAbbr').value, tactic: '', pk: '', agg: 0, sel: [], cc: [], ss: [], sc: [], x: {} });
        removeSaved();
        hideRestoreBanner();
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
        $('teamAbbr').value = st.abbr || '';
        const tb = $('tactics-btn');
        if (st.tactic) { tb.textContent = st.tactic + ' (' + getTacticDescription(st.tactic) + ')'; tb.dataset.value = st.tactic; }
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
    const prevParseLineup = window.parseAndLoadLineup;
    window.parseAndLoadLineup = track(function (content) {
        prevParseLineup(content);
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
        return { errs, warns };
    }
    function renderValidation() {
        const vp = $('validationPanel');
        if (!vp) return;
        if (!players.length) { vp.innerHTML = ''; return; }
        const { errs, warns } = collectIssues();
        let html = '';
        if (!errs.length) html += '<div class="vp-ok"><i class="fas fa-circle-check"></i> Alineación completa: lista para copiar o descargar</div>';
        else html += '<div class="vp-title"><i class="fas fa-list-check"></i> Pendiente (' + errs.length + ')</div><ul>' + errs.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul>';
        if (warns.length) html += '<ul class="vp-warns">' + warns.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul>';
        vp.innerHTML = html;
        vp.classList.toggle('ok', !errs.length);
    }
    const prevValidate = window.validateLineup;
    window.validateLineup = function () {
        if (!prevValidate.apply(this, arguments)) return false;
        const { errs } = collectIssues();
        if (errs.length) { alert('Requisitos no cumplidos:\n' + errs.join('\n')); return false; }
        return true;
    };

    const prevUpdateLineup = window.updateLineup;
    window.updateLineup = function () {
        const r = prevUpdateLineup.apply(this, arguments);
        renderValidation();
        saveState();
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
            '<div class="campo3d-head"><div class="c3-team"><img class="c3-badge" alt=""><span class="c3-abbr"></span></div>' +
            '<div class="c3-chip"><small>Formación</small><strong class="c3-form">—</strong></div>' +
            '<div class="c3-chip"><small>Táctica</small><strong class="c3-tac">—</strong></div></div>' +
            '<div class="campo3d"><canvas class="c3-bg"></canvas><div class="c3-banda" hidden><span></span></div>' +
            '<div class="c3-fichas"></div><canvas class="c3-fg"></canvas>' +
            '<div class="c3-vacio" hidden>Selecciona jugadores para verlos en el campo</div><div class="c3-msg"></div></div>' +
            '<div class="c3-banquillo"><div class="c3-banq-label">Banquillo</div><div class="c3-banq-fichas"></div></div>' +
            '<div class="c3-ayuda no-captura"><i class="fas fa-hand-pointer"></i> Arrastra a un jugador para cambiar su posición. Suéltalo encima de un compañero para intercambiarlos.</div>' +
            '<button type="button" class="btn-screenshot-vis no-captura c3-captura"><i class="fas fa-camera"></i> Capturar pantalla</button>' +
            '</div>';
        wrap = container.querySelector('.campo3d-wrap');
        wrap.addEventListener('pointerdown', onPointerDown);
        wrap.addEventListener('pointermove', onPointerMove);
        wrap.addEventListener('pointerup', onPointerUp);
        wrap.addEventListener('pointercancel', onPointerCancel);
        wrap.querySelector('.c3-captura').addEventListener('click', capturar);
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
        campo.style.setProperty('--f', clamp(W * 0.086, 28, 48).toFixed(1) + 'px');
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
    function layoutLine(items) {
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
            layoutLine(groups[pos]).forEach(({ it, x }) => {
                const Y = Y_DEF[pos];
                const p = geo.proj(x, Y, 0);
                lastLayout[it.player.name] = { X: x, Y };
                const s = (0.55 + 0.45 * p.k).toFixed(3);
                html += fichaHTML(it, 'campo', 'left:' + p.x.toFixed(1) + 'px;top:' + p.y.toFixed(1) + 'px;--s:' + s + ';z-index:' + Math.round(2000 - Y * 10) + ';');
            });
        });
        wrap.querySelector('.c3-fichas').innerHTML = html;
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
        const t = $('tactics-btn').dataset.value;
        wrap.querySelector('.c3-tac').textContent = t ? t + ' · ' + getTacticDescription(t) : '—';
        const badge = currentTeam ? teamBadges[currentTeam.name] : '';
        const img = wrap.querySelector('.c3-badge');
        if (badge) { img.src = badge; img.style.display = ''; } else img.style.display = 'none';
        wrap.querySelector('.c3-abbr').textContent = ($('teamAbbr').value || '').toUpperCase() || (currentTeam ? currentTeam.name : '');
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
        customX[name] = clamp(X, 3, 65);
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
                return { ok: true, band, label: 'Mover', apply: () => doMove(name, 'GK', p.X) };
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
            t.apply();
        } else {
            snapBack(d);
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
    window.__elb = { getH85, snapshot, applyState, collectIssues, remapConditional, numbersByName, evaluateSwap, makeGeo, get geo() { return geo; }, get undoCount() { return undoStack.length; }, get currentTeam() { return currentTeam; } };
})();
