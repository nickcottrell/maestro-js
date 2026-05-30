// Pipeline UI for the maestro-js.
//
// Lift of tools/pipeline/web/static/pipeline.js with /api/* network calls
// replaced by in-memory substrate mutations. The substrate is fetched once
// from ./data/substrate.json, held in module-local state, and re-rendered
// on every interaction. Demo persistence model: no persistence past reload.
//
// /api/* endpoints stubbed in this file (every fetch in the original file):
//   POST /api/tracks/<tag>/completion        -> mutate substrate.projects[tag].completion
//   POST /api/tracks/<tag>/rename            -> mutate substrate.projects[tag].name
//   POST /api/tracks/reorder                 -> reorder substrate.projects (active subset)
//   POST /api/routines/reorder               -> reorder substrate.routines
//   POST /api/notes                          -> append note to node (project or routine)
//   DELETE /api/notes/<id>                   -> remove note by id
//   PATCH /api/routines/<id>/entries/<date>  -> update routine.days[date].state
//   POST /api/pipeline/snapshot              -> no-op in demo (logs)
//
// Custom event handled (Ninja B fires this from drawer-chat):
//   cue:field-round-trip { name, hex }       -> append new active project tile
//
// No framework. Vanilla DOM. Mirrors the structure of the lifted JS so the
// scale-model contract holds: same primitives, same hooks.

(function () {
    'use strict';

    // Cache-bust against the build version (set by the inline banner) so the
    // pipeline window never serves a stale fixture after a deploy.
    var _ver = (window.MAESTRO_JS && window.MAESTRO_JS.version) || 'dev';
    var SUBSTRATE_URL = './data/substrate.json?v=' + _ver;
    var state = {
        substrate: null
    };

    // Branded logger (lazy-bound — pipeline.js is a classic deferred script;
    // log.js installs window.SpectraLog as a module).
    var _log = null;
    function log() {
        if (_log) return _log;
        if (typeof window !== 'undefined' && window.SpectraLog) {
            _log = window.SpectraLog.make('pipeline');
        } else {
            _log = {
                boot: function (m) { console.log('[pipeline] ▶', m); },
                info: function (m, x) { console.log('[pipeline] ·', m, x !== undefined ? x : ''); },
                beat: function (m, x) { console.log('[pipeline] ◆', m, x !== undefined ? x : ''); },
                warn: function (m, x) { console.warn('[pipeline] ⚠', m, x !== undefined ? x : ''); },
                error: function (m, x) { console.error('[pipeline] ✕', m, x !== undefined ? x : ''); },
                group: function (m) { console.group('[pipeline] ▼', m); },
                groupEnd: function () { console.groupEnd(); },
            };
        }
        return _log;
    }

    // ---- Substrate load -----------------------------------------------------

    function loadSubstrate() {
        return fetch(SUBSTRATE_URL)
            .then(function (r) {
                if (!r.ok) throw new Error('substrate fetch failed: ' + r.status);
                return r.json();
            })
            .then(function (data) {
                // Re-anchor the synthetic week to today so dates never read stale.
                if (window.reanchorSubstrate) data = window.reanchorSubstrate(data);
                state.substrate = data;
                return data;
            });
    }

    // ---- Helpers ------------------------------------------------------------

    function findProject(tag) {
        if (!state.substrate || !state.substrate.projects) return null;
        for (var i = 0; i < state.substrate.projects.length; i++) {
            if (state.substrate.projects[i].tag === tag) return state.substrate.projects[i];
        }
        return null;
    }

    function findRoutine(id) {
        if (!state.substrate || !state.substrate.routines) return null;
        for (var i = 0; i < state.substrate.routines.length; i++) {
            if (state.substrate.routines[i].id === id) return state.substrate.routines[i];
        }
        return null;
    }

    function escapeHTML(s) {
        if (s === null || s === undefined) return '';
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function newHexId(len) {
        var n = len || 16;
        var chars = '0123456789abcdef';
        var out = '';
        for (var i = 0; i < n; i++) {
            out += chars.charAt(Math.floor(Math.random() * 16));
        }
        return out;
    }

    function slugify(s) {
        return String(s || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .substring(0, 32);
    }

    function nowISO() {
        return new Date().toISOString();
    }

    // ---- Renderers ----------------------------------------------------------

    function renderTodayHeader() {
        var s = state.substrate;
        if (!s) return;

        var todayLabel = document.querySelector('[data-today-label]');
        if (todayLabel) todayLabel.textContent = s.today_label || s.today || '';

        var ambient = document.querySelector('[data-ambient-line]');
        if (ambient) ambient.textContent = s.ambient || '';

        var dateNotes = document.querySelector('.pipeline-today__date-notes');
        if (dateNotes) dateNotes.setAttribute('data-node-id', s.today || '');

        var weatherAside = document.querySelector('[data-today-weather]');
        if (weatherAside && s.weather_today) {
            weatherAside.hidden = false;
            var glyph = weatherAside.querySelector('[data-weather-glyph]');
            var temp = weatherAside.querySelector('[data-weather-temp]');
            var desc = weatherAside.querySelector('[data-weather-desc]');
            if (glyph) glyph.textContent = weatherEmoji(s.weather_today.desc);
            if (temp) temp.textContent = s.weather_today.high_f + '°/' + s.weather_today.low_f + '°F';
            if (desc) desc.textContent = s.weather_today.desc || '';
        }

        // Today's date-notes -- nodes attached to (date, today). In the
        // synthetic substrate there are typically none, but we still wire
        // the form so visitors can add one and watch it land locally.
        var dateNotesPanel = document.querySelector('.pipeline-today__date-notes');
        if (dateNotesPanel) {
            var list = dateNotesPanel.querySelector('[data-notes-list]');
            if (list) list.innerHTML = '';
        }
    }

    function renderWhatMoved() {
        var s = state.substrate;
        var section = document.querySelector('[data-what-moved]');
        var list = document.querySelector('[data-what-moved-list]');
        if (!section || !list) return;
        var items = (s && s.what_moved) || [];
        if (items.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        list.innerHTML = '';
        for (var i = 0; i < items.length; i++) {
            var li = document.createElement('li');
            li.className = 'pipeline-moved__item';
            li.textContent = items[i];
            list.appendChild(li);
        }
    }

    function renderActiveTracks() {
        var s = state.substrate;
        var list = document.querySelector('[data-active-tracks-list]');
        var empty = document.querySelector('[data-active-tracks-empty]');
        if (!list) return;
        list.innerHTML = '';

        var active = (s.projects || []).filter(function (p) { return !p.muted; });
        if (active.length === 0) {
            if (empty) empty.hidden = false;
            return;
        }
        if (empty) empty.hidden = true;

        for (var i = 0; i < active.length; i++) {
            list.appendChild(renderTrackLi(active[i]));
        }
    }

    function renderTrackLi(track) {
        var li = document.createElement('li');
        li.className = 'pipeline-track';
        li.style.setProperty('--track-color', track.hex || '#888');
        li.setAttribute('data-track-tag', track.tag);
        li.setAttribute('data-track-name', track.name);

        var row = document.createElement('div');
        row.className = 'pipeline-track__row';
        row.innerHTML = ''
            + '<span class="pipeline-track__dot pipeline-track__drag-handle" title="Drag to reorder" aria-hidden="true"></span>'
            + '<span class="pipeline-track__name" data-track-name-display></span>'
            + '<span class="semantic-only text-tertiary font-sm" data-track-semantic></span>'
            + '<span class="pipeline-track__sparkline-slot" data-sparkline-slot></span>'
            + '<label class="slider pipeline-track__slider">'
            +   '<input class="slider__input pipeline-track__input" type="range" min="0" max="100" step="5">'
            + '</label>'
            + '<span class="pipeline-row__actions">'
            +   '<span class="pipeline-track__notes-count text-tertiary font-sm" data-notes-count>'
            +     '<span aria-hidden="true">&#x1F4DD;</span> 0'
            +   '</span>'
            +   '<button type="button" class="pipeline-track__edit pipeline-icon-btn" data-track-edit><span aria-hidden="true">&#x270F;&#xFE0F;</span></button>'
            +   '<button type="button" class="pipeline-track__mute-link pipeline-icon-btn" data-track-mute><span aria-hidden="true">&#x1F515;</span></button>'
            +   '<button type="button" class="pipeline-track__delete-link pipeline-icon-btn" data-track-delete><span aria-hidden="true">&#x1F5D1;</span></button>'
            + '</span>';

        row.querySelector('[data-track-name-display]').textContent = track.name;
        row.querySelector('[data-track-semantic]').textContent =
            '— tag: ' + track.tag + ', hex: ' + track.hex + ', completion: ' + track.completion + '%';

        var input = row.querySelector('.pipeline-track__input');
        input.value = track.completion;
        input.setAttribute('data-track-tag', track.tag);
        input.setAttribute('aria-label', 'Completion for ' + track.name);

        var sparkSlot = row.querySelector('[data-sparkline-slot]');
        if (track.heat_histogram && track.heat_histogram.length) {
            sparkSlot.appendChild(buildSparkline(track.heat_histogram, track.hex));
        }

        var notesCount = row.querySelector('[data-notes-count]');
        var noteLen = (track.notes && track.notes.length) || 0;
        notesCount.innerHTML = '<span aria-hidden="true">&#x1F4DD;</span> ' + noteLen;

        li.appendChild(row);

        // Notes panel (data-node-type=project, data-node-id=<tag>).
        var notesPanel = document.createElement('div');
        notesPanel.className = 'pipeline-notes pipeline-track__notes';
        notesPanel.setAttribute('data-node-type', 'project');
        notesPanel.setAttribute('data-node-id', track.tag);

        var notesList = document.createElement('ul');
        notesList.className = 'pipeline-notes__list';
        notesList.setAttribute('data-notes-list', '');
        var notes = track.notes || [];
        for (var i = 0; i < notes.length; i++) {
            notesList.appendChild(renderNote(notes[i]));
        }
        notesPanel.appendChild(notesList);

        var notesForm = document.createElement('form');
        notesForm.className = 'pipeline-notes__form';
        notesForm.setAttribute('data-notes-form', '');
        notesForm.innerHTML = ''
            + '<span class="pipeline-notes__bullet" aria-hidden="true">+</span>'
            + '<input type="text" name="body" class="pipeline-notes__input" placeholder="note" aria-label="New note" required>';
        notesPanel.appendChild(notesForm);

        li.appendChild(notesPanel);
        return li;
    }

    function buildSparkline(bars, hex) {
        var svgNS = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('class', 'pipeline-track__sparkline pipeline-track__heatbars');
        svg.setAttribute('viewBox', '0 0 100 24');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('aria-hidden', 'true');

        var baseline = document.createElementNS(svgNS, 'line');
        baseline.setAttribute('x1', '0');
        baseline.setAttribute('y1', '23.5');
        baseline.setAttribute('x2', '100');
        baseline.setAttribute('y2', '23.5');
        baseline.setAttribute('stroke', 'currentColor');
        baseline.setAttribute('stroke-opacity', '0.18');
        baseline.setAttribute('stroke-width', '0.5');
        svg.appendChild(baseline);

        var maxHeat = 1;
        for (var i = 0; i < bars.length; i++) {
            if (bars[i].heat > maxHeat) maxHeat = bars[i].heat;
        }
        var barW = 8;
        var slotW = 100 / bars.length;
        for (var j = 0; j < bars.length; j++) {
            var b = bars[j];
            var ratio = (b.heat > 0 && maxHeat > 0) ? (b.heat / maxHeat) : 0;
            var h = ratio > 0 ? ratio * 21 : 1;
            var x = (j * slotW) + ((slotW - barW) / 2);
            var rect = document.createElementNS(svgNS, 'rect');
            rect.setAttribute('x', String(x));
            rect.setAttribute('y', String(23 - h));
            rect.setAttribute('width', String(barW));
            rect.setAttribute('height', String(h));
            rect.setAttribute('fill', hex || '#888');
            rect.setAttribute('fill-opacity', b.is_today ? '0.95' : '0.65');
            if (b.is_today) {
                rect.setAttribute('stroke', hex || '#888');
                rect.setAttribute('stroke-width', '1');
            }
            var title = document.createElementNS(svgNS, 'title');
            title.textContent = b.weekday + ' ' + b.iso + ' — depth ' + Math.round(b.heat)
                + (b.is_today ? ' (today)' : '');
            rect.appendChild(title);
            svg.appendChild(rect);
        }
        return svg;
    }

    function renderNote(note) {
        var li = document.createElement('li');
        li.className = 'pipeline-notes__item';
        li.setAttribute('data-note-id', note.id);
        li.innerHTML = ''
            + '<span class="pipeline-notes__bullet" aria-hidden="true">&boxur;</span>'
            + '<span class="pipeline-notes__body text-primary"></span>'
            + '<span class="pipeline-notes__author-tag text-tertiary font-sm"></span>'
            + '<button type="button" class="pipeline-notes__delete" data-note-delete title="Delete note" aria-label="Delete note">&times;</button>';
        li.querySelector('.pipeline-notes__body').textContent = note.body;
        li.querySelector('.pipeline-notes__author-tag').textContent = '(' + note.author + ')';
        return li;
    }

    function renderRoutines() {
        var s = state.substrate;
        var list = document.querySelector('[data-routines-list]');
        var empty = document.querySelector('[data-routines-empty]');
        if (!list) return;
        list.innerHTML = '';

        var routines = s.routines || [];
        if (routines.length === 0) {
            if (empty) empty.hidden = false;
            return;
        }
        if (empty) empty.hidden = true;

        // Day-of-week header strip from the first routine's days.
        list.appendChild(renderRoutineHeader(routines[0].days || []));

        for (var i = 0; i < routines.length; i++) {
            list.appendChild(renderRoutineRow(routines[i]));
        }
    }

    function renderRoutineHeader(days) {
        var li = document.createElement('li');
        li.className = 'pipeline-routine pipeline-routine--header';
        li.setAttribute('aria-hidden', 'true');
        var row = document.createElement('div');
        row.className = 'pipeline-routine__row';

        var dot = document.createElement('span');
        dot.className = 'pipeline-routine__color-dot';
        dot.style.visibility = 'hidden';
        row.appendChild(dot);

        row.appendChild(document.createElement('span')); // name slot empty

        var dots = document.createElement('div');
        dots.className = 'pipeline-routine__dots';
        for (var i = 0; i < days.length; i++) {
            var d = days[i];
            var head = document.createElement('span');
            head.className = 'pipeline-routine__dayhead text-tertiary font-sm'
                + (d.is_today ? ' pipeline-routine__dayhead--today' : '');
            head.innerHTML = '<span class="pipeline-routine__weekday">' + escapeHTML(d.weekday) + '</span>'
                + '<span class="pipeline-routine__daynum">' + escapeHTML(dayNum(d.iso)) + '</span>';
            dots.appendChild(head);
        }
        row.appendChild(dots);

        var actions = document.createElement('div');
        actions.className = 'pipeline-routine__actions';
        row.appendChild(actions);

        li.appendChild(row);
        return li;
    }

    function dayNum(iso) {
        if (!iso) return '';
        var parts = iso.split('-');
        return parts.length === 3 ? parts[2] : '';
    }

    function renderRoutineRow(r) {
        var li = document.createElement('li');
        li.className = 'pipeline-routine';
        li.style.setProperty('--routine-color', r.hex || '#888');
        li.setAttribute('data-routine-id', r.id);

        var row = document.createElement('div');
        row.className = 'pipeline-routine__row';

        row.innerHTML = ''
            + '<span class="pipeline-routine__color-dot pipeline-routine__drag-handle" title="Drag to reorder" aria-hidden="true"></span>'
            + '<span class="pipeline-routine__name"></span>'
            + '<div class="pipeline-routine__dots" data-routine-dots></div>'
            + '<div class="pipeline-routine__actions">'
            +   '<span class="pipeline-routine__notes-count text-tertiary font-sm" data-notes-count>'
            +     '<span aria-hidden="true">&#x1F4DD;</span> ' + ((r.notes && r.notes.length) || 0)
            +   '</span>'
            +   '<button type="button" class="pipeline-icon-btn" data-routine-mute><span aria-hidden="true">&#x1F515;</span></button>'
            +   '<button type="button" class="pipeline-icon-btn" data-routine-delete><span aria-hidden="true">&#x1F5D1;</span></button>'
            + '</div>';

        var nameEl = row.querySelector('.pipeline-routine__name');
        nameEl.textContent = r.name;
        var semantic = document.createElement('span');
        semantic.className = 'semantic-only text-tertiary font-sm';
        semantic.textContent = '— id: ' + r.id + ', hex: ' + (r.hex || '')
            + ', today: ' + (r.today_state || '(none)')
            + ', done ' + r.done_count + '/committed ' + r.committed_count
            + '/potential ' + r.potential_count;
        nameEl.appendChild(semantic);

        var dotsContainer = row.querySelector('[data-routine-dots]');
        var days = r.days || [];
        for (var i = 0; i < days.length; i++) {
            dotsContainer.appendChild(renderRoutineDay(r, days[i]));
        }

        li.appendChild(row);

        // Notes panel
        var notesPanel = document.createElement('div');
        notesPanel.className = 'pipeline-notes pipeline-routine__notes';
        notesPanel.setAttribute('data-node-type', 'routine');
        notesPanel.setAttribute('data-node-id', r.id);
        var notesList = document.createElement('ul');
        notesList.className = 'pipeline-notes__list';
        notesList.setAttribute('data-notes-list', '');
        var notes = r.notes || [];
        for (var j = 0; j < notes.length; j++) {
            notesList.appendChild(renderNote(notes[j]));
        }
        notesPanel.appendChild(notesList);

        var notesForm = document.createElement('form');
        notesForm.className = 'pipeline-notes__form';
        notesForm.setAttribute('data-notes-form', '');
        notesForm.innerHTML = ''
            + '<span class="pipeline-notes__bullet" aria-hidden="true">+</span>'
            + '<input type="text" name="body" class="pipeline-notes__input" placeholder="note" aria-label="New note" required>';
        notesPanel.appendChild(notesForm);
        li.appendChild(notesPanel);

        return li;
    }

    function renderRoutineDay(r, day) {
        var cell = document.createElement('span');
        cell.className = 'pipeline-routine__day-cell';

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pipeline-routine__dot' + (day.is_today ? ' pipeline-routine__dot--today' : '');
        btn.setAttribute('data-routine-dot', '');
        btn.setAttribute('data-routine-id', r.id);
        btn.setAttribute('data-date', day.iso);
        btn.setAttribute('data-state', day.state || '');
        btn.setAttribute('aria-label', r.name + ' on ' + day.weekday + ' ' + dayNum(day.iso)
            + (day.state ? ': ' + day.state : ''));
        btn.innerHTML = '<span class="pipeline-routine__dot-inner" aria-hidden="true"></span>';
        cell.appendChild(btn);

        var label = document.createElement('label');
        label.className = 'pipeline-routine__day-select-label';
        label.innerHTML = '<span class="semantic-only">' + escapeHTML(day.weekday + ' ' + dayNum(day.iso)) + '</span>';
        var sel = document.createElement('select');
        sel.className = 'pipeline-routine__day-select';
        sel.setAttribute('data-routine-select', '');
        sel.setAttribute('data-routine-id', r.id);
        sel.setAttribute('data-date', day.iso);
        sel.setAttribute('aria-label', r.name + ' on ' + day.weekday + ' ' + dayNum(day.iso));
        var states = [
            ['', '(none)'],
            ['potential', 'potential'],
            ['committed', 'committed'],
            ['done', 'done']
        ];
        for (var i = 0; i < states.length; i++) {
            var opt = document.createElement('option');
            opt.value = states[i][0];
            opt.textContent = states[i][1];
            if (states[i][0] === (day.state || '')) opt.selected = true;
            sel.appendChild(opt);
        }
        label.appendChild(sel);
        cell.appendChild(label);

        return cell;
    }

    function renderMutedRoutines() {
        var s = state.substrate;
        var section = document.querySelector('[data-muted-routines-section]');
        var list = document.querySelector('[data-muted-routines-list]');
        var count = document.querySelector('[data-muted-routines-count]');
        if (!section || !list) return;
        var muted = s.muted_routines || [];
        if (muted.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        if (count) count.textContent = String(muted.length);
        list.innerHTML = '';
        for (var i = 0; i < muted.length; i++) {
            var li = document.createElement('li');
            li.className = 'pipeline-routine pipeline-routine--muted';
            li.setAttribute('data-routine-id', muted[i].id);
            li.innerHTML = ''
                + '<div class="pipeline-routine__row">'
                +   '<span class="pipeline-routine__name text-tertiary">' + escapeHTML(muted[i].name) + '</span>'
                +   '<span></span>'
                +   '<div class="pipeline-routine__actions"></div>'
                + '</div>';
            list.appendChild(li);
        }
    }

    function renderMutedTracks() {
        var s = state.substrate;
        var section = document.querySelector('[data-muted-tracks-section]');
        var list = document.querySelector('[data-muted-tracks-list]');
        if (!section || !list) return;
        var muted = (s.projects || []).filter(function (p) { return p.muted; });
        if (muted.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        list.innerHTML = '';
        for (var i = 0; i < muted.length; i++) {
            var t = muted[i];
            var li = document.createElement('li');
            li.className = 'pipeline-muted-paragraph__item';
            li.style.setProperty('--track-color', t.hex || '#888');
            li.innerHTML = ''
                + '<span class="pipeline-track__dot" aria-hidden="true"></span>'
                + '<span class="pipeline-muted-paragraph__name"></span>'
                + '<span class="semantic-only text-tertiary font-sm"></span>';
            li.querySelector('.pipeline-muted-paragraph__name').textContent = t.name;
            li.querySelector('.semantic-only').textContent =
                '— tag: ' + t.tag + ', hex: ' + t.hex;
            list.appendChild(li);
        }
    }

    function renderHolding() {
        var s = state.substrate;
        var section = document.querySelector('[data-holding-section]');
        var list = document.querySelector('[data-holding-list]');
        if (!section || !list) return;
        var holding = s.youre_holding || [];
        if (holding.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        list.innerHTML = '';
        for (var i = 0; i < holding.length; i++) {
            var tok = holding[i];
            var li = document.createElement('li');
            li.className = 'pipeline-holding__chip';
            li.title = (tok.label || '') + ' · ' + (tok.token_id || '') + ' · ' + Math.round(tok.temperature || 0) + '°';
            li.innerHTML = ''
                + '<span class="pipeline-holding__name"></span>'
                + '<span class="pipeline-holding__temp"></span>';
            li.querySelector('.pipeline-holding__name').textContent = tok.summary || tok.label || '';
            li.querySelector('.pipeline-holding__temp').textContent = Math.round(tok.temperature || 0) + '°';
            list.appendChild(li);
        }
    }

    function renderBands() {
        var s = state.substrate;
        var container = document.querySelector('[data-bands-container]');
        if (!container) return;
        container.innerHTML = '';

        // Vocabulary lock: bands keys are this_week, next_week, near, mid.
        var bandOrder = ['this_week', 'next_week', 'near', 'mid'];
        var bands = s.bands || {};
        for (var i = 0; i < bandOrder.length; i++) {
            var key = bandOrder[i];
            var band = bands[key];
            if (!band || !band.items || band.items.length === 0) continue;
            container.appendChild(renderBandSection(key, band));
        }
    }

    function renderBandSection(key, band) {
        var section = document.createElement('section');
        section.className = 'list-card mb-md';
        section.setAttribute('aria-label', band.label || key);

        var header = document.createElement('div');
        header.className = 'list-card__header pipeline-band__header';
        header.innerHTML = ''
            + '<h2 class="list-card__title font-sm text-tertiary"></h2>'
            + '<span class="pipeline-band__right"></span>';
        header.querySelector('h2').textContent = band.label || key;

        var right = header.querySelector('.pipeline-band__right');
        if (band.weather_aggregate) {
            var wa = band.weather_aggregate;
            var w = document.createElement('span');
            w.className = 'pipeline-band__weather';
            w.title = (wa.desc || '');
            w.innerHTML = ''
                + '<span class="pipeline-band__weather-glyph" aria-hidden="true"></span>'
                + '<span class="pipeline-band__weather-temp"></span>';
            w.querySelector('.pipeline-band__weather-glyph').textContent = weatherEmoji(wa.desc);
            w.querySelector('.pipeline-band__weather-temp').textContent = wa.high + '°/' + wa.low + '°F';
            right.appendChild(w);
        }
        section.appendChild(header);

        var list = document.createElement('ul');
        list.className = 'list-card__list';
        for (var i = 0; i < band.items.length; i++) {
            list.appendChild(renderBandItem(band.items[i]));
        }
        section.appendChild(list);
        return section;
    }

    function renderBandItem(item) {
        var li = document.createElement('li');
        li.className = 'list-card__item pipeline-row';
        li.style.setProperty('--item-color', proximityColor(item));
        li.setAttribute('data-band', item.bucket_label || 'dateless');

        var body = document.createElement('span');
        body.className = 'pipeline-row__body';
        var title = document.createElement('span');
        title.className = 'list-card__item-title';
        title.textContent = item.title || '';
        body.appendChild(title);

        var subtitle = document.createElement('span');
        subtitle.className = 'list-card__item-subtitle';
        var subParts = [];
        if (item.bucket_label) subParts.push(item.bucket_label);
        if (item.date) subParts.push(item.date);
        if (item.time) subParts.push(item.time);
        if (item.weather) {
            subParts.push(item.weather.high_f + '°/' + item.weather.low_f + '° ' + (item.weather.desc || ''));
        }
        subtitle.textContent = subParts.join(' · ');
        body.appendChild(subtitle);

        li.innerHTML = '<span class="pipeline-row__stripe" aria-hidden="true"></span>';
        li.appendChild(body);

        var meta = document.createElement('span');
        meta.className = 'pipeline-row__meta';
        if (item.project) {
            var chip = document.createElement('span');
            chip.className = 'pipeline-track__chip';
            var track = findProjectByName(item.project);
            if (track) {
                chip.style.setProperty('--track-color', track.hex || '#888');
                chip.title = 'Project: ' + track.name;
            }
            chip.innerHTML = '<span class="pipeline-track__dot" aria-hidden="true"></span>'
                + escapeHTML(item.project);
            meta.appendChild(chip);
        }
        li.appendChild(meta);
        return li;
    }

    function findProjectByName(name) {
        if (!state.substrate || !state.substrate.projects) return null;
        var ps = state.substrate.projects;
        for (var i = 0; i < ps.length; i++) {
            if (ps[i].name === name) return ps[i];
        }
        return null;
    }

    function proximityColor(item) {
        // Synthesize a color from days_out so the stripe carries a hint of
        // proximity. Same intent as the live --item-color injected by app.py.
        var d = (item && typeof item.days_out === 'number') ? item.days_out : 30;
        if (d <= 0) return '#D65A51';
        if (d <= 3) return '#D6A351';
        if (d <= 7) return '#D6CB51';
        if (d <= 14) return '#7CC242';
        if (d <= 30) return '#268FD8';
        return '#7951D6';
    }

    function weatherEmoji(desc) {
        if (!desc) return '☀️';
        desc = String(desc).toLowerCase();
        if (desc.indexOf('rain') !== -1) return '☔';
        if (desc.indexOf('snow') !== -1) return '❄️';
        if (desc.indexOf('storm') !== -1) return '⛈️';
        if (desc.indexOf('partly') !== -1) return '⛅';
        if (desc.indexOf('cloud') !== -1) return '☁️';
        if (desc.indexOf('clear') !== -1 || desc.indexOf('sunny') !== -1) return '☀️';
        return '☁️';
    }

    function renderHorizon() {
        var s = state.substrate;
        var section = document.querySelector('[data-horizon-section]');
        var text = document.querySelector('[data-horizon-text]');
        if (!section || !text) return;
        var items = s.horizon || [];
        if (items.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        // Build the narrative same shape the live horizon slot uses:
        // "Coming up beyond the calendar: <title> (<MonDD>), ... and N more."
        var parts = [];
        for (var i = 0; i < Math.min(items.length, 8); i++) {
            parts.push(items[i].title + ' (' + formatShortDate(items[i].date) + ')');
        }
        var line = 'Coming up beyond the calendar: ' + parts.join(', ');
        if (items.length > 8) line += ', and ' + (items.length - 8) + ' more';
        line += '.';
        text.textContent = line;
    }

    function formatShortDate(iso) {
        if (!iso) return '';
        var d = new Date(iso + 'T12:00:00');
        var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return months[d.getMonth()] + ' ' + d.getDate();
    }

    function renderDateless() {
        var s = state.substrate;
        var section = document.querySelector('[data-dateless-section]');
        var list = document.querySelector('[data-dateless-list]');
        if (!section || !list) return;
        var items = s.dateless || [];
        if (items.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        list.innerHTML = '';
        for (var i = 0; i < items.length; i++) {
            list.appendChild(renderBandItem(items[i]));
        }
    }

    function renderDayLanes() {
        var s = state.substrate;
        var grid = document.querySelector('[data-day-lanes-grid]');
        if (!grid) return;
        grid.innerHTML = '';

        // Build 14 lane buckets keyed by ISO date starting from substrate.today.
        var startIso = s.today;
        if (!startIso) return;
        var startDate = new Date(startIso + 'T12:00:00');

        // Collect all band items keyed by date.
        var byDate = {};
        var bandKeys = ['this_week', 'next_week', 'near', 'mid'];
        for (var b = 0; b < bandKeys.length; b++) {
            var band = (s.bands || {})[bandKeys[b]];
            if (!band || !band.items) continue;
            for (var i = 0; i < band.items.length; i++) {
                var it = band.items[i];
                if (!it.date) continue;
                if (!byDate[it.date]) byDate[it.date] = [];
                byDate[it.date].push(it);
            }
        }

        var WEEKDAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
        for (var k = 0; k < 14; k++) {
            var d = new Date(startDate.getTime() + k * 24 * 3600 * 1000);
            var iso = d.toISOString().substring(0, 10);
            var lane = document.createElement('div');
            lane.className = 'pipeline-lane';
            if (iso === startIso) lane.classList.add('pipeline-lane--today');
            lane.innerHTML = ''
                + '<div class="pipeline-lane__head">'
                +   '<span class="pipeline-lane__weekday">' + WEEKDAYS[d.getDay()] + '</span>'
                +   '<span class="pipeline-lane__daynum">' + d.getDate() + '</span>'
                + '</div>'
                + '<ul class="pipeline-lane__items"></ul>';
            var ul = lane.querySelector('.pipeline-lane__items');
            var entries = byDate[iso] || [];
            for (var e = 0; e < entries.length; e++) {
                var it = entries[e];
                var li = document.createElement('li');
                li.className = 'pipeline-lane__item';
                li.style.setProperty('--item-color', proximityColor(it));
                li.title = it.title || '';
                var link = document.createElement('span');
                link.className = 'pipeline-lane__item-link';
                if (it.time) {
                    var t = document.createElement('span');
                    t.className = 'pipeline-lane__time';
                    t.textContent = it.time;
                    link.appendChild(t);
                }
                var tt = document.createElement('span');
                tt.className = 'pipeline-lane__title';
                tt.textContent = it.title || '';
                link.appendChild(tt);
                if (it.project) {
                    var dot = document.createElement('span');
                    dot.className = 'pipeline-lane__project-dot';
                    var tr = findProjectByName(it.project);
                    if (tr) dot.style.background = tr.hex || '#888';
                    link.appendChild(dot);
                }
                li.appendChild(link);
                ul.appendChild(li);
            }
            grid.appendChild(lane);
        }
    }

    function renderWindowMeta() {
        var s = state.substrate;
        var meta = document.querySelector('[data-window-meta]');
        if (!meta) return;
        meta.textContent = 'Window anchor: ' + (s.today || '') + ' · demo substrate';
    }

    function renderAll() {
        renderTodayHeader();
        renderWhatMoved();
        renderActiveTracks();
        renderRoutines();
        renderMutedRoutines();
        renderDayLanes();
        renderBands();
        renderHorizon();
        renderHolding();
        renderDateless();
        renderMutedTracks();
        renderWindowMeta();
        wireDynamicHandlers();
    }

    // ---- Handlers (replace /api/* calls with substrate mutations) ----------

    function wireDynamicHandlers() {
        wireTrackSliders();
        wireNotes();
    }

    // POST /api/tracks/<tag>/completion -> mutate substrate
    function wireTrackSliders() {
        var sliders = document.querySelectorAll('.pipeline-track__input');
        for (var i = 0; i < sliders.length; i++) {
            (function (slider) {
                if (slider.dataset.wired) return;
                slider.dataset.wired = '1';
                slider.addEventListener('change', function () {
                    var tag = slider.getAttribute('data-track-tag');
                    var percent = parseInt(slider.value, 10);
                    var track = findProject(tag);
                    if (!track) return;
                    // Monotonic floor: live server clamps backward drag.
                    if (percent < track.completion) {
                        log().info('slider clamped · ' + tag + ' · backward drag blocked (was ' + track.completion + '%, attempted ' + percent + '%)');
                        slider.value = track.completion;
                        return;
                    }
                    log().info('slider · ' + tag + ' · ' + track.completion + '% → ' + percent + '%');
                    track.completion = percent;
                    // Refresh the semantic-only annotation so backstage shows the new value.
                    var li = slider.closest('.pipeline-track');
                    if (li) {
                        var sem = li.querySelector('[data-track-semantic]');
                        if (sem) sem.textContent = '— tag: ' + track.tag + ', hex: ' + track.hex
                            + ', completion: ' + track.completion + '%';
                    }
                });
            })(sliders[i]);
        }
    }

    // Inline rename (POST /api/tracks/<tag>/rename) -> mutate substrate.
    function wireTrackEdit() {
        document.body.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-track-edit]');
            if (!btn) return;
            ev.preventDefault();
            var li = btn.closest('.pipeline-track');
            if (!li) return;
            var nameEl = li.querySelector('[data-track-name-display]');
            if (!nameEl || nameEl.dataset.editing === '1') return;

            var tag = li.getAttribute('data-track-tag');
            var current = (li.getAttribute('data-track-name') || nameEl.textContent || '').trim();

            var input = document.createElement('input');
            input.type = 'text';
            input.value = current;
            input.className = 'pipeline-track__name-input';
            input.setAttribute('aria-label', 'Rename project ' + current);

            nameEl.dataset.editing = '1';
            nameEl.dataset.savedHtml = nameEl.innerHTML;
            nameEl.textContent = '';
            nameEl.appendChild(input);
            input.focus();
            input.select();

            var finalized = false;
            function finish(commit) {
                if (finalized) return;
                finalized = true;
                var next = input.value.trim();
                if (!commit || !next || next === current) {
                    nameEl.innerHTML = nameEl.dataset.savedHtml || current;
                    delete nameEl.dataset.editing;
                    delete nameEl.dataset.savedHtml;
                    return;
                }
                var track = findProject(tag);
                if (track) track.name = next;
                nameEl.textContent = next;
                li.setAttribute('data-track-name', next);
                delete nameEl.dataset.editing;
                delete nameEl.dataset.savedHtml;
            }
            input.addEventListener('keydown', function (kev) {
                if (kev.key === 'Enter') { kev.preventDefault(); finish(true); }
                else if (kev.key === 'Escape') { kev.preventDefault(); finish(false); }
            });
            input.addEventListener('blur', function () { finish(true); });
        });
    }

    // POST /api/notes -> append; DELETE /api/notes/<id> -> remove.
    function wireNotes() {
        var panels = document.querySelectorAll('.pipeline-notes');
        for (var i = 0; i < panels.length; i++) {
            wireOneNotesPanel(panels[i]);
        }
    }

    function wireOneNotesPanel(panel) {
        if (panel.dataset.wired) return;
        panel.dataset.wired = '1';
        var nodeType = panel.getAttribute('data-node-type');
        var nodeId = panel.getAttribute('data-node-id');
        var list = panel.querySelector('[data-notes-list]');
        var form = panel.querySelector('[data-notes-form]');
        if (!nodeType || !list || !form) return;

        list.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-note-delete]');
            if (!btn) return;
            var li = btn.closest('[data-note-id]');
            if (!li) return;
            var noteId = li.getAttribute('data-note-id');
            removeNoteFromSubstrate(nodeType, nodeId, noteId);
            li.remove();
            bumpNoteCount(panel, -1);
        });

        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var bodyField = form.querySelector('[name="body"]');
            var body = bodyField.value.trim();
            if (!body) return;

            // Full note shape, per the vocabulary lock.
            var note = {
                id: newHexId(16),
                node_type: nodeType,
                node_id: nodeId,
                author: 'user',
                body: body,
                created_at: nowISO(),
                updated_at: nowISO()
            };
            appendNoteToSubstrate(note);
            list.appendChild(renderNote(note));
            bodyField.value = '';
            bumpNoteCount(panel, 1);
            broadcastNote(note); // tell the drawer so its substrate stays current
        });
    }

    function appendNoteToSubstrate(note) {
        var s = state.substrate;
        if (!s) return;
        if (note.node_type === 'project') {
            var p = findProject(note.node_id);
            if (p) {
                p.notes = p.notes || [];
                if (note.id && p.notes.some(function (n) { return n.id === note.id; })) return;
                p.notes.push(note);
            }
        } else if (note.node_type === 'routine') {
            var r = findRoutine(note.node_id);
            if (r) {
                r.notes = r.notes || [];
                if (note.id && r.notes.some(function (n) { return n.id === note.id; })) return;
                r.notes.push(note);
            }
        }
        // date notes are intentionally not persisted to a substrate field --
        // there is no top-level `date_notes` slot in the schema; the live
        // pipeline stores them in the notes table keyed by (date, iso).
    }

    function removeNoteFromSubstrate(nodeType, nodeId, noteId) {
        var s = state.substrate;
        if (!s) return;
        var bucket = null;
        if (nodeType === 'project') {
            var p = findProject(nodeId);
            if (p) bucket = p.notes;
        } else if (nodeType === 'routine') {
            var r = findRoutine(nodeId);
            if (r) bucket = r.notes;
        }
        if (!bucket) return;
        for (var i = 0; i < bucket.length; i++) {
            if (bucket[i].id === noteId) {
                bucket.splice(i, 1);
                return;
            }
        }
    }

    function bumpNoteCount(panel, delta) {
        var parent = panel.closest('.pipeline-track, .pipeline-routine');
        if (!parent) return;
        var counter = parent.querySelector('[data-notes-count]');
        if (!counter) return;
        var match = counter.textContent.match(/\d+/);
        var current = match ? parseInt(match[0], 10) : 0;
        var next = Math.max(0, current + delta);
        counter.innerHTML = '<span aria-hidden="true">&#x1F4DD;</span> ' + next;
    }

    // Shared cross-window note channel handle (set by wireNoteChannel). The
    // drawer and this pipeline window are separate documents, so same-origin
    // BroadcastChannel is the bridge: cue-vox notes arrive here, and notes added
    // on THIS surface are broadcast back so the drawer's substrate stays current.
    var noteCh = null;

    // A note pushed from the drawer (cue-vox) over the channel. Dedupe by id,
    // keep substrate in sync, and render it into the project's notes panel live.
    function injectNote(note) {
        if (!note || !note.node_id || !note.id) return;
        var sel = '.pipeline-notes[data-node-type="' + (note.node_type || 'project')
            + '"][data-node-id="' + note.node_id + '"]';
        var panel = document.querySelector(sel);
        if (panel && panel.querySelector('[data-note-id="' + note.id + '"]')) return; // already shown
        appendNoteToSubstrate(note); // dedupes by id internally
        if (!panel) return; // node not rendered (muted / off screen) — shows on next render
        var list = panel.querySelector('[data-notes-list]');
        if (!list) return;
        list.appendChild(renderNote(note));
        bumpNoteCount(panel, 1);
        log().beat('note injected from drawer · ' + note.node_id + ' · (' + note.author + ')');
    }

    // Broadcast a note added on this surface so the drawer can fold it in.
    function broadcastNote(note) {
        if (noteCh) noteCh.postMessage({ kind: 'note:add', note: note });
    }

    function wireNoteChannel() {
        if (typeof BroadcastChannel === 'undefined') {
            log().warn('BroadcastChannel unavailable · notes will not sync across surfaces');
            return;
        }
        noteCh = new BroadcastChannel('maestro-js');
        noteCh.addEventListener('message', function (e) {
            if (e.data && e.data.kind === 'note:add' && e.data.note) injectNote(e.data.note);
        });
        log().info('note channel wired · two-way note sync live');
    }

    // Reorder for tracks + routines (POST /api/tracks/reorder, /api/routines/reorder).
    var REORDER_CONFIGS = {
        tracks: {
            itemSelector: '.pipeline-track',
            handleSelector: '.pipeline-track__drag-handle',
            idAttribute: 'data-track-tag',
            draggingClass: 'pipeline-track--dragging',
            dropTargetClass: 'pipeline-track--drop-target',
            payloadKey: 'tags',
            collection: 'projects',
            idField: 'tag'
        },
        routines: {
            itemSelector: '.pipeline-routine',
            handleSelector: '.pipeline-routine__drag-handle',
            idAttribute: 'data-routine-id',
            draggingClass: 'pipeline-routine--dragging',
            dropTargetClass: 'pipeline-routine--drop-target',
            payloadKey: 'ids',
            collection: 'routines',
            idField: 'id'
        }
    };

    function wireReorder() {
        var lists = document.querySelectorAll('[data-reorderable]');
        for (var i = 0; i < lists.length; i++) {
            var kind = lists[i].getAttribute('data-reorderable');
            if (kind === 'true') kind = 'tracks';
            var cfg = REORDER_CONFIGS[kind];
            if (cfg) wireListReorder(lists[i], cfg);
        }
    }

    function wireListReorder(list, cfg) {
        var dragged = null;
        list.addEventListener('dragstart', function (e) {
            var handle = e.target.closest(cfg.handleSelector);
            if (!handle) return;
            var li = handle.closest(cfg.itemSelector);
            if (!li) return;
            dragged = li;
            li.classList.add(cfg.draggingClass);
            if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', li.getAttribute(cfg.idAttribute) || '');
            }
        });
        list.addEventListener('dragover', function (e) {
            var li = e.target.closest(cfg.itemSelector);
            if (!li || !dragged || dragged === li) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            li.classList.add(cfg.dropTargetClass);
        });
        list.addEventListener('dragleave', function (e) {
            var li = e.target.closest(cfg.itemSelector);
            if (li) li.classList.remove(cfg.dropTargetClass);
        });
        list.addEventListener('drop', function (e) {
            var li = e.target.closest(cfg.itemSelector);
            if (!li || !dragged || dragged === li) return;
            e.preventDefault();
            li.classList.remove(cfg.dropTargetClass);
            var rect = li.getBoundingClientRect();
            var before = (e.clientY - rect.top) < rect.height / 2;
            if (before) list.insertBefore(dragged, li);
            else list.insertBefore(dragged, li.nextSibling);
        });
        list.addEventListener('dragend', function () {
            if (!dragged) return;
            dragged.classList.remove(cfg.draggingClass);
            var drops = list.querySelectorAll('.' + cfg.dropTargetClass);
            for (var i = 0; i < drops.length; i++) drops[i].classList.remove(cfg.dropTargetClass);
            persistOrder(list, cfg);
            dragged = null;
        });

        // Mark handles draggable.
        var handles = list.querySelectorAll(cfg.handleSelector);
        for (var i = 0; i < handles.length; i++) {
            handles[i].setAttribute('draggable', 'true');
        }
    }

    function persistOrder(list, cfg) {
        // Substrate reorder: shuffle the collection to match DOM order, but
        // only for the IDs that appear in the rendered list (the active
        // subset). Muted entries keep their original positions.
        var ids = [];
        var items = list.querySelectorAll(cfg.itemSelector);
        for (var i = 0; i < items.length; i++) {
            var v = items[i].getAttribute(cfg.idAttribute);
            if (v) ids.push(v);
        }
        var s = state.substrate;
        if (!s || !s[cfg.collection]) return;
        var coll = s[cfg.collection];
        var visible = coll.filter(function (x) { return ids.indexOf(x[cfg.idField]) !== -1; });
        var hidden = coll.filter(function (x) { return ids.indexOf(x[cfg.idField]) === -1; });
        var byId = {};
        for (var j = 0; j < visible.length; j++) byId[visible[j][cfg.idField]] = visible[j];
        var reordered = [];
        for (var k = 0; k < ids.length; k++) {
            if (byId[ids[k]]) reordered.push(byId[ids[k]]);
        }
        s[cfg.collection] = reordered.concat(hidden);
    }

    // Routine dots (PATCH /api/routines/<id>/entries/<date>) -> mutate substrate.
    var ROUTINE_DOT_CYCLE = ['', 'potential', 'committed', 'done'];

    function syncRoutineDayCell(routineId, date, state_) {
        var dot = document.querySelector(
            '[data-routine-dot][data-routine-id="' + routineId
            + '"][data-date="' + date + '"]'
        );
        if (dot) dot.setAttribute('data-state', state_ || '');
        var sel = document.querySelector(
            '[data-routine-select][data-routine-id="' + routineId
            + '"][data-date="' + date + '"]'
        );
        if (sel) sel.value = state_ || '';
    }

    function persistRoutineState(routineId, date, nextState) {
        var r = findRoutine(routineId);
        if (!r || !r.days) return;
        for (var i = 0; i < r.days.length; i++) {
            if (r.days[i].iso === date) {
                r.days[i].state = nextState || null;
                return;
            }
        }
    }

    function wireRoutineDots() {
        document.body.addEventListener('click', function (ev) {
            var dot = ev.target.closest('[data-routine-dot]');
            if (!dot) return;
            ev.preventDefault();
            var routineId = dot.getAttribute('data-routine-id');
            var date = dot.getAttribute('data-date');
            var current = dot.getAttribute('data-state') || '';
            var idx = ROUTINE_DOT_CYCLE.indexOf(current);
            var nextIdx = (idx + 1) % ROUTINE_DOT_CYCLE.length;
            var nextState = ROUTINE_DOT_CYCLE[nextIdx];
            syncRoutineDayCell(routineId, date, nextState);
            persistRoutineState(routineId, date, nextState);
        });
    }

    function wireRoutineSelects() {
        document.body.addEventListener('change', function (ev) {
            var sel = ev.target.closest('[data-routine-select]');
            if (!sel) return;
            var routineId = sel.getAttribute('data-routine-id');
            var date = sel.getAttribute('data-date');
            var nextState = sel.value || '';
            syncRoutineDayCell(routineId, date, nextState);
            persistRoutineState(routineId, date, nextState);
        });
    }

    // Push: mint a "take" — an immutable snapshot of the current surface — so
    // cue-vox reads it as fresh data. Stored via window.MaestroTakes (localStorage),
    // which fires a storage event the chat window picks up.
    function wireSnapshotPush() {
        var btn = document.querySelector('[data-role="snapshot-push"]');
        if (!btn) return;
        var label = btn.textContent;
        btn.addEventListener('click', function () {
            if (btn.disabled) return;
            btn.disabled = true;
            var take = window.MaestroTakes
                ? window.MaestroTakes.push(state.substrate, { source: 'pipeline-push' })
                : null;
            if (take) {
                log().beat('pushed take · ' + take.slug + ' → cue-vox will read it as fresh data');
                btn.textContent = 'Pushed ✓';
            } else {
                log().warn('push failed · take store unavailable');
                btn.textContent = 'Push failed';
            }
            setTimeout(function () { btn.textContent = label; btn.disabled = false; }, 1400);
        });
    }

    // Track create form. In the demo this synthesizes a new project tile.
    function wireCreateTrackForm() {
        var form = document.querySelector('[data-create-track-form]');
        if (!form) return;
        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var input = form.querySelector('input[name="name"]');
            var name = (input.value || '').trim();
            if (!name) return;
            addProjectFromName(name, null);
            input.value = '';
        });
    }

    function wireCreateRoutineForm() {
        var form = document.querySelector('[data-create-routine-form]');
        if (!form) return;
        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var input = form.querySelector('input[name="name"]');
            var name = (input.value || '').trim();
            if (!name) return;
            addRoutineFromName(name);
            input.value = '';
        });
    }

    function addProjectFromName(name, hex) {
        var s = state.substrate;
        if (!s) return;
        s.projects = s.projects || [];
        var tag = slugify(name) || 'project-' + Date.now();
        // Ensure tag uniqueness across the substrate.
        var existing = findProject(tag);
        var suffix = 2;
        while (existing) {
            tag = slugify(name) + '-' + suffix;
            existing = findProject(tag);
            suffix++;
        }
        var emptyHist = [];
        if (s.today) {
            var start = new Date(s.today + 'T12:00:00');
            // Walk back to Monday.
            var dow = start.getDay(); // 0=Sun
            var offset = (dow === 0 ? 6 : dow - 1);
            var monday = new Date(start.getTime() - offset * 24 * 3600 * 1000);
            var WEEKDAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
            for (var i = 0; i < 7; i++) {
                var d = new Date(monday.getTime() + i * 24 * 3600 * 1000);
                var iso = d.toISOString().substring(0, 10);
                emptyHist.push({
                    iso: iso,
                    weekday: WEEKDAYS[i],
                    heat: 0.0,
                    is_today: iso === s.today
                });
            }
        }
        var project = {
            tag: tag,
            name: name,
            completion: 0,
            muted: false,
            hex: hex || '#268FD8',
            heat_histogram: emptyHist,
            notes: []
        };
        s.projects.push(project);
        renderActiveTracks();
        wireDynamicHandlers();
    }

    function addRoutineFromName(name) {
        var s = state.substrate;
        if (!s) return;
        s.routines = s.routines || [];
        var id = newHexId(12);
        var days = [];
        if (s.today) {
            var start = new Date(s.today + 'T12:00:00');
            var dow = start.getDay();
            var offset = (dow === 0 ? 6 : dow - 1);
            var monday = new Date(start.getTime() - offset * 24 * 3600 * 1000);
            var WEEKDAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
            for (var i = 0; i < 7; i++) {
                var d = new Date(monday.getTime() + i * 24 * 3600 * 1000);
                var iso = d.toISOString().substring(0, 10);
                days.push({
                    iso: iso,
                    weekday: WEEKDAYS[i],
                    is_today: iso === s.today,
                    state: null
                });
            }
        }
        s.routines.push({
            id: id,
            name: name,
            today_state: null,
            done_count: 0,
            committed_count: 0,
            potential_count: 0,
            days: days,
            notes: []
        });
        renderRoutines();
    }

    // Star toggles + onstage toggle: lifted verbatim from the live JS so the
    // substrate/onstage dance survives the lift.
    function wireOnstageMode() {
        var checkbox = document.getElementById('styleToggleInput');
        var pipelineSheet = document.getElementById('pipelineStyle');
        var vrgbTokens = document.getElementById('vrgb-tokens');
        if (!checkbox) return;

        var stored = null;
        try { stored = localStorage.getItem('pipeline-mode'); } catch (e) {}
        var onstage = stored !== 'backstage';

        function apply(isOnstage) {
            if (pipelineSheet) pipelineSheet.disabled = !isOnstage;
            if (vrgbTokens) vrgbTokens.disabled = !isOnstage;
            document.body.classList.toggle('substrate', !isOnstage);
            checkbox.checked = isOnstage;
        }
        apply(onstage);
        checkbox.addEventListener('change', function () {
            var isOnstage = checkbox.checked;
            try { localStorage.setItem('pipeline-mode', isOnstage ? 'onstage' : 'backstage'); } catch (e) {}
            apply(isOnstage);
        });
    }

    function wireStarToggles() {
        var marks = document.querySelectorAll('[data-star-id]');
        for (var i = 0; i < marks.length; i++) {
            var id = marks[i].getAttribute('data-star-id');
            if (!id) continue;
            var saved = null;
            try { saved = localStorage.getItem('pipeline-star::' + id); } catch (e) {}
            if (saved === 'off') marks[i].setAttribute('data-star', 'off');
            else if (saved === 'on') marks[i].setAttribute('data-star', 'on');
            var btn = document.querySelector('[data-star-toggle][data-star-target="' + id + '"]');
            if (btn) {
                var current = marks[i].getAttribute('data-star') || 'on';
                btn.textContent = current === 'on' ? '★' : '☆';
                btn.setAttribute('aria-pressed', current === 'on' ? 'true' : 'false');
            }
        }
        document.body.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-star-toggle]');
            if (!btn) return;
            ev.preventDefault();
            var targetId = btn.getAttribute('data-star-target');
            if (!targetId) return;
            var el = document.querySelector('[data-star-id="' + targetId + '"]');
            if (!el) return;
            var current = el.getAttribute('data-star') || 'on';
            var next = current === 'on' ? 'off' : 'on';
            el.setAttribute('data-star', next);
            btn.textContent = next === 'on' ? '★' : '☆';
            btn.setAttribute('aria-pressed', next === 'on' ? 'true' : 'false');
            try { localStorage.setItem('pipeline-star::' + targetId, next); } catch (e) {}
        });
    }

    // cue:field-round-trip listener -- Ninja B fires this from the drawer-chat
    // when the user gives the chassis a project name. Detail: { name, hex }.
    function wireFieldRoundTrip() {
        document.addEventListener('cue:field-round-trip', function (e) {
            var detail = e && e.detail ? e.detail : {};
            var name = detail.name || '';
            var hex = detail.hex || '#268FD8';
            if (!name) return;
            log().beat('field round-trip received · "' + name + '" · ' + hex);
            addProjectFromName(name, hex);
        });
    }

    // ---- Boot ---------------------------------------------------------------

    document.addEventListener('DOMContentLoaded', function () {
        log().boot('pipeline.js loaded · wiring listeners');
        // One-time wires that don't depend on rendered substrate content.
        wireOnstageMode();
        wireStarToggles();
        wireSnapshotPush();
        wireTrackEdit();
        wireReorder();
        wireRoutineDots();
        wireRoutineSelects();
        wireCreateTrackForm();
        wireCreateRoutineForm();
        wireFieldRoundTrip();
        wireNoteChannel();
        log().info('listeners wired · awaiting substrate load');

        loadSubstrate()
            .then(function (data) {
                var p = (data && data.projects) ? data.projects.length : 0;
                var r = (data && data.routines) ? data.routines.length : 0;
                var bands = (data && data.bands) ? Object.keys(data.bands).length : 0;
                log().beat('substrate hydrated · ' + p + ' projects · ' + r + ' routines · ' + bands + ' bands');
                renderAll();
                log().info('initial render complete');
            })
            .catch(function (err) {
                log().error('substrate load failed', err);
                var main = document.querySelector('.pipeline-layout__main');
                if (main) {
                    var msg = document.createElement('p');
                    msg.className = 'text-tertiary';
                    msg.textContent = 'Pipeline substrate unavailable.';
                    main.appendChild(msg);
                }
            });
    });
})();
