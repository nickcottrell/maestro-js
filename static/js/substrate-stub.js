// ============================================
// maestro-js: substrate-stub.js
// ============================================
// Load-bearing shim that replaces the cue-vox Flask/Socket.IO backend with
// a synchronous, in-browser fake. Must load BEFORE app.js.
//
// Contract reference: CONTRACTS.md > "Contract 3: backend stub layer".
//
// ---- STUBBED Socket.IO EVENTS (canned responses) ----
//   connect            -> fires once on next tick
//   disconnect         -> no-op
//   request_hydration  -> emits hydrate_modifiers with substrate.youre_holding[]
//   reset_session      -> no-op (clear conversation summary; nothing to clear)
//   pull_history       -> emits pull_history_result with [] (no prior history)
//   request_prompt_file-> emits prompt_file_ready { text: "" }
//   cuesheet_list      -> emits cuesheet_list_result from data/cuesheets.json
//   cuesheet_launch    -> emits cuesheet_launched (sheet metadata echoed back)
//   text_message       -> NOT stubbed here; Ninja B's drawer-chat.js owns chat
//   speak              -> no-op (TTS stripped)
//   interrupt          -> no-op (no audio to interrupt)
//   create_modifier    -> emits modifier_created (echo back)
//   remove_modifier    -> emits modifiers_removed (echo back)
//   edit_token         -> emits token_updated (echo back)
//   audio_data         -> no-op (voice stripped)
//   button_response    -> no-op (no backend gate to verify)
//   input_response     -> no-op
//   approval_response  -> no-op
//   document_update    -> no-op
//   cue_dispatch       -> no-op
//   emoji_reaction     -> no-op
//   mute_message       -> no-op
//   pin_gallery        -> emits modifier_created (gated affordance, demo only)
//   narrate_caption    -> no-op + emits narration_done immediately
//   arcade_game_over   -> no-op
//   cuesheet_signoff_response -> no-op
//   <unknown>          -> log + no-op
//
// ---- STUBBED fetch() ROUTES (synthetic JSON) ----
//   POST /api/gallery       -> { ok: true, slug }
//   POST /api/describe      -> { caption: "" } (gated affordance)
//   POST /api/drop-register -> { ok: true }
//   POST /api/cuesheet/launch -> { ok: true }
//   POST /api/recognize     -> { text: "" }
//   POST /api/speak         -> { ok: true } (TTS stripped, no audio returned)
//   POST /api/chip/op       -> { ok: false, demo: "not wired" }
//   GET  /api/c2d2/status   -> { ok: true, mode: "demo" }
//   POST /api/c2d2/mode     -> { ok: true }
//   POST /api/cube/push     -> { ok: false, demo: "not wired" }
//   POST /api/regenerate-story -> { ok: false, demo: "not wired" }
//   POST /api/image/inspect -> { ok: false, demo: "not wired" }
//   GET  /api/galleries     -> []
//   GET  /api/gallery/<slug>-> { images: [] }
//
// ---- PASSTHROUGH (untouched fetch) ----
//   Anything not under /api/ -> real network (CDN scripts, fonts, data/*.json)
//
// ---- BOOT-TIME EFFECTS ----
//   1. Reads /data/substrate.json once on script load (async, cached).
//   2. Reads /data/cuesheets.json once on script load (async, cached).
//   3. After both load, fires "connect" so any post-connect logic runs.
//   4. youre_holding[] is surfaced via hydrate_modifiers when app.js requests it.
//
// ---- WHAT THIS DELIBERATELY DOES NOT DO ----
//   - No drawer chat orchestration -- that lives in drawer-chat.js (Ninja B).
//   - No pipeline data hookup -- that lives in pipeline.js (Ninja C).
//   - No token thermal decay -- tokens.js (Ninja B) owns that.

(function() {
  'use strict';

  // -----------------------------------------------------------------
  // Branded logger (resolves at first use; SpectraLog is installed by
  // log.js which is a module — and modules execute deferred. This stub
  // is a classic script and may run before log.js evaluates, so we lazy-bind.)
  // -----------------------------------------------------------------
  var _log = null;
  function log() {
    if (_log) return _log;
    if (typeof window !== 'undefined' && window.SpectraLog) {
      _log = window.SpectraLog.make('substrate-stub');
    } else {
      // Fallback shim until SpectraLog is available.
      _log = {
        boot: function(m) { console.log('[substrate-stub] ▶', m); },
        info: function(m, x) { console.log('[substrate-stub] ·', m, x !== undefined ? x : ''); },
        beat: function(m, x) { console.log('[substrate-stub] ◆', m, x !== undefined ? x : ''); },
        warn: function(m, x) { console.warn('[substrate-stub] ⚠', m, x !== undefined ? x : ''); },
        error: function(m, x) { console.error('[substrate-stub] ✕', m, x !== undefined ? x : ''); },
        group: function(m) { console.group('[substrate-stub] ▼', m); },
        groupEnd: function() { console.groupEnd(); },
      };
    }
    return _log;
  }

  // -----------------------------------------------------------------
  // Substrate cache (data/substrate.json + data/cuesheets.json)
  // -----------------------------------------------------------------
  var substrateCache = null;
  var cuesheetsCache = null;
  var rawMenuCache = null;   // the do-menu.json ops, kept so the menu can rebuild
                             // with current paired state (url_local vs url_public)
  var substrateReady = false;
  var readyCallbacks = [];

  // The Do menu is generated in maestro (tools/do-menu.py) and published here as
  // data/do-menu.json -- ONE manifest, shared with the cue-vox local menu. The
  // Line One (public) menu is the `public`-surface subset, opened at url_public.
  // Shape it into the {cuesheets:[...]} the launcher already consumes; the
  // in-page "Pins" control is a Line One local action, not a deployed Op.
  function doMenuToSheets(menu) {
    var sheets = ((menu && menu.ops) || [])
      .filter(function(o) { return (o.surfaces || []).indexOf('public') !== -1; })
      .map(function(o) {
        var s = { slug: o.id, name: o.label, icon: o.icon, order: o.order,
                  description: o.description };
        if (o.cuesheet_path) { s.path = o.cuesheet_path; }
        // Paired -> open the REAL local surface (the pipeline op's url_local is
        // the live dashboard on localhost:5050); unpaired -> the public demo URL.
        // Pairing flips every op that has a local twin to the real thing.
        var paired = false;
        try { paired = !!localStorage.getItem('cuevault:cap'); } catch (e) {}
        var url = (paired && o.url_local) ? o.url_local : o.url_public;
        if (url) {
          var p = o.panel || {};
          s.panel = { url: url, width: p.width || 600,
                      height: p.height || 400, title: o.label };
        }
        return s;
      });
    sheets.push({ slug: 'pins', name: 'Pins', icon: '📌', order: 99,
                  description: 'Pin the live controls and learn how to steer Line One.',
                  action: 'pins' });
    sheets.sort(function(a, b) { return (a.order || 0) - (b.order || 0); });
    return { cuesheets: sheets };
  }

  function loadSubstrate() {
    log().boot('loading substrate + do-menu');
    var s = fetch('data/substrate.json').then(function(r) {
      return r.ok ? r.json() : {};
    }).catch(function() { return {}; });
    // Version-bust so a new Do-menu entry appears on deploy, not after the
    // Pages cache (~10 min) expires. Ties to the page's build version.
    var bust = (typeof window !== 'undefined' && window.MAESTRO_JS && window.MAESTRO_JS.version) || 'dev';
    var c = fetch('data/do-menu.json?v=' + bust).then(function(r) {
      return r.ok ? r.json() : { ops: [] };
    }).then(function(menu) { rawMenuCache = menu; return doMenuToSheets(menu); })
      .catch(function() { return { cuesheets: [] }; });
    return Promise.all([s, c]).then(function(results) {
      substrateCache = results[0] || {};
      cuesheetsCache = results[1] || { cuesheets: [] };
      substrateReady = true;
      var p = substrateCache.projects ? substrateCache.projects.length : 0;
      var r = substrateCache.routines ? substrateCache.routines.length : 0;
      var cs = (cuesheetsCache.cuesheets || []).length;
      log().beat('substrate ready · ' + p + ' projects · ' + r + ' routines · ' + cs + ' cue-sheets');
      readyCallbacks.forEach(function(cb) { try { cb(); } catch (e) {} });
      readyCallbacks = [];
    });
  }

  function onSubstrateReady(cb) {
    if (substrateReady) { cb(); return; }
    readyCallbacks.push(cb);
  }

  // Shape substrate.youre_holding[] into cue-vox hydrate_modifiers targets.
  // Type-specific fields (slider_value, question, key) pass through verbatim so
  // the lightbox editor can render the right widget; `summary` is the value
  // fallback only when an entry carries no explicit value.
  function shapeHeldModifiers() {
    var held = (substrateCache && substrateCache.youre_holding) || [];
    return held.map(function(h) {
      return {
        token_id: h.token_id || ('ctx_held_' + Math.random().toString(36).slice(2, 10)),
        type: h.type || 'text',
        label: h.label || '',
        value: (h.value !== undefined && h.value !== null) ? h.value : (h.summary || ''),
        slider_value: h.slider_value,
        question: h.question || '',
        key: h.key || h.label || '',
        tags: h.tags || [],
        visibility: h.visibility || 'shared',
        temperature: h.temperature || 75,
        base_temp: h.base_temp || h.temperature || 75,
        cooling_rate: h.cooling_rate || 10,
        created_at: h.created_at || new Date().toISOString(),
        last_accessed: h.last_accessed || new Date().toISOString(),
        resolved: false
      };
    });
  }

  // Kick off load immediately (parallel with app.js parse)
  loadSubstrate();

  // -----------------------------------------------------------------
  // Fake Socket.IO
  // -----------------------------------------------------------------
  function createFakeSocket() {
    var handlers = {};       // event -> [handler, ...]
    var onceHandlers = {};   // event -> [handler, ...]
    var connected = false;

    function dispatch(event, payload) {
      var list = handlers[event] || [];
      for (var i = 0; i < list.length; i++) {
        try { list[i](payload); } catch (e) { console.error('[stub] handler error for', event, e); }
      }
      var onceList = onceHandlers[event] || [];
      onceHandlers[event] = [];
      for (var j = 0; j < onceList.length; j++) {
        try { onceList[j](payload); } catch (e) { console.error('[stub] once handler error for', event, e); }
      }
    }

    function emit(event, data, cb) {
      // Synchronous-ish routing. Most cases dispatch on next microtask so the
      // call site can finish registering listeners before the response fires.
      handleEmit(event, data || {}, cb);
    }

    function on(event, handler) {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(handler);
    }

    function off(event, handler) {
      var list = handlers[event];
      if (!list) return;
      if (!handler) { handlers[event] = []; return; }
      handlers[event] = list.filter(function(h) { return h !== handler; });
    }

    function once(event, handler) {
      if (!onceHandlers[event]) onceHandlers[event] = [];
      onceHandlers[event].push(handler);
    }

    var sock = {
      emit: emit,
      on: on,
      off: off,
      once: once,
      connect: function() { connected = true; setTimeout(function() { dispatch('connect'); }, 0); },
      disconnect: function() { connected = false; dispatch('disconnect'); },
      get connected() { return connected; },
      set connected(v) { connected = v; },
      // Expose dispatch so other modules (drawer-chat.js) can inject
      _dispatch: dispatch
    };

    // Fire connect on next tick (post-script-eval)
    setTimeout(function() {
      connected = true;
      dispatch('connect');
      // The held settings (substrate.youre_holding[]) LOAD but are NOT pinned by
      // default — they start in the cleared / let-go state. The "Pins" item in
      // the Do menu emits request_hydration to pin them on demand (handled
      // below), so the visitor sees the pin happen as a deliberate beat.
    }, 0);

    function handleEmit(event, data, cb) {
      switch (event) {
        case 'request_hydration':
          onSubstrateReady(function() {
            dispatch('hydrate_modifiers', { modifiers: shapeHeldModifiers() });
          });
          break;

        case 'reset_session':
          // No-op. There is no server-side summary to clear.
          break;

        case 'pull_history':
          // The demo instructions ARE the history you pull in. Onboarding is off
          // by default (drawer-chat doesn't auto-show it); pulling surfaces the
          // greeting + instruction line, single-sourced from scripted-fallback.json.
          fetch('data/scripted-fallback.json')
            .then(function (r) { return r.json(); })
            .then(function (fb) {
              var entries = [];
              if (fb && fb.greeting) entries.push({ assistant: fb.greeting, timestamp: 'intro-1' });
              ((fb && fb.onboarding_lines) || []).forEach(function (line, i) {
                entries.push({ assistant: line, timestamp: 'intro-' + (i + 2) });
              });
              dispatch('pull_history_result', { entries: entries });
            })
            .catch(function () { dispatch('pull_history_result', { entries: [] }); });
          break;

        case 'request_prompt_file':
          dispatch('prompt_file_ready', { text: '' });
          break;

        case 'cuesheet_list':
          onSubstrateReady(function() {
            // Rebuild from the raw menu each open so paired state is CURRENT:
            // pairing after page load must flip Pipeline to the real dashboard
            // (url_local) without a reload.
            var built = rawMenuCache ? doMenuToSheets(rawMenuCache) : cuesheetsCache;
            var sheets = (built && built.cuesheets) || [];
            dispatch('cuesheet_list_result', { sheets: sheets });
          });
          break;

        case 'cuesheet_launch':
          // Echo back a "launched" event for any path. Find the matching sheet
          // for the system-message string app.js renders.
          onSubstrateReady(function() {
            var sheets = (cuesheetsCache && cuesheetsCache.cuesheets) || [];
            var match = null;
            for (var i = 0; i < sheets.length; i++) {
              if (sheets[i].path === data.path) { match = sheets[i]; break; }
            }
            dispatch('cuesheet_launched', {
              name: match ? match.name : (data.path || 'cue-sheet'),
              slug: match ? (match.tag || match.filename || '') : '',
              description: match ? (match.description || '') : '',
              tokens_created: 0
            });
          });
          break;

        case 'create_modifier':
          // Echo back a modifier_created for the target.
          dispatch('modifier_created', {
            token_id: data.token_id,
            target_id: data.token_id,
            temperature: 75,
            base_temp: 75,
            cooling_rate: 10,
            created_at: new Date().toISOString()
          });
          break;

        case 'remove_modifier':
          dispatch('modifiers_removed', {
            token_id: data.token_id,
            removed_ids: [data.token_id]
          });
          break;

        case 'edit_token':
          dispatch('token_updated', {
            token_id: data.token_id,
            new_value: data.new_value
          });
          break;

        case 'pin_gallery':
          // Gated affordance -- demo accepts but doesn't persist.
          dispatch('modifier_created', {
            token_id: data.gallery_id || ('gallery_' + Date.now()),
            target_id: data.gallery_id || '',
            temperature: 75,
            base_temp: 75,
            cooling_rate: 10,
            created_at: new Date().toISOString()
          });
          break;

        case 'narrate_caption':
          // No TTS in demo. Fire narration_done immediately so any pending UI
          // unblocks.
          dispatch('narration_done', {});
          break;

        case 'text_message':
          // Ninja B's drawer-chat.js intercepts. If it hasn't wired in, the
          // emit becomes a logged no-op so the UI is honest about demo state.
          if (window._spectraOnTextMessage) {
            try { window._spectraOnTextMessage(data); } catch (e) { console.error(e); }
          } else {
            log().info('text_message handed off to drawer-chat (or dropped if drawer-chat absent)', data);
          }
          break;

        // Explicit no-ops -- log under DEBUG only.
        case 'audio_data':
        case 'speak':
        case 'interrupt':
        case 'button_response':
        case 'input_response':
        case 'approval_response':
        case 'document_update':
        case 'cue_dispatch':
        case 'emoji_reaction':
        case 'mute_message':
        case 'arcade_game_over':
        case 'cuesheet_signoff_response':
        case 'cuesheet_execute':
          // Quiet no-ops to keep the console clean.
          break;

        default:
          log().warn('unhandled socket emit · ' + event, data);
      }

      if (typeof cb === 'function') {
        try { cb({ ok: true }); } catch (e) {}
      }
    }

    return sock;
  }

  // Install the fake socket BEFORE app.js evaluates.
  window._spectraStubSocket = createFakeSocket();

  // Also stub window.io so any late `io()` call still hits us.
  window.io = function() { return window._spectraStubSocket; };

  // -----------------------------------------------------------------
  // Fake fetch -- monkey-patch window.fetch to intercept /api/* paths
  // -----------------------------------------------------------------
  var realFetch = window.fetch.bind(window);

  function jsonResponse(body, status) {
    return new Response(JSON.stringify(body), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  function stubFetch(input, init) {
    var url = (typeof input === 'string') ? input : (input && input.url) || '';
    // Pass external (cross-origin) calls straight to the real network. The stub
    // only fakes this demo's OWN same-origin backend; services like the Spectra
    // theme endpoint (…amazonaws.com/prod/api/...) legitimately carry "/api/" in
    // their path and must not be intercepted.
    if (/^https?:\/\//i.test(url)) {
      try {
        if (new URL(url).origin !== window.location.origin) {
          return realFetch(input, init);
        }
      } catch (e) { /* malformed URL — fall through to path matching */ }
    }
    // Pass through anything that isn't /api/.
    if (url.indexOf('/api/') === -1) {
      return realFetch(input, init);
    }

    // Strip origin for matching.
    var path = url;
    var apiIdx = path.indexOf('/api/');
    path = path.slice(apiIdx);

    // CueVault broker endpoints are REAL even on the same origin: in local dev
    // the broker serves BOTH the page AND /api/pair, /api/infer, so the
    // cross-origin test above won't catch them. Never stub these -- let them
    // reach the broker, or pairing/inference silently 404s against the stub.
    if (path.indexOf('/api/pair') === 0 || path.indexOf('/api/infer') === 0) {
      return realFetch(input, init);
    }

    // Route table -- exact and prefix matches.
    if (path === '/api/gallery' || path.indexOf('/api/gallery?') === 0) {
      // POST = save; GET = list. Either way: empty/ok in demo.
      var method = (init && init.method) || (input && input.method) || 'GET';
      if (method.toUpperCase() === 'POST') {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      return Promise.resolve(jsonResponse([]));
    }
    if (path === '/api/galleries') return Promise.resolve(jsonResponse([]));
    if (path.indexOf('/api/gallery/') === 0) {
      return Promise.resolve(jsonResponse({ images: [] }));
    }
    if (path === '/api/describe') {
      return Promise.resolve(jsonResponse({ caption: '' }));
    }
    if (path === '/api/drop-register') {
      return Promise.resolve(jsonResponse({ ok: true }));
    }
    if (path === '/api/cuesheet/launch') {
      return Promise.resolve(jsonResponse({ ok: true }));
    }
    if (path === '/api/recognize') {
      return Promise.resolve(jsonResponse({ text: '' }));
    }
    if (path === '/api/speak') {
      return Promise.resolve(jsonResponse({ ok: true }));
    }
    if (path === '/api/chip/op') {
      return Promise.resolve(jsonResponse({ ok: false, demo: 'not wired' }));
    }
    if (path === '/api/c2d2/status') {
      return Promise.resolve(jsonResponse({ ok: true, mode: 'demo' }));
    }
    if (path === '/api/c2d2/mode') {
      return Promise.resolve(jsonResponse({ ok: true }));
    }
    if (path === '/api/cube/push') {
      return Promise.resolve(jsonResponse({ ok: false, demo: 'not wired' }));
    }
    if (path === '/api/regenerate-story') {
      return Promise.resolve(jsonResponse({ ok: false, demo: 'not wired' }));
    }
    if (path === '/api/image/inspect') {
      return Promise.resolve(jsonResponse({ ok: false, demo: 'not wired' }));
    }

    // Unknown /api/ path -- log and return 404-ish JSON so callers don't blow up.
    log().warn('unhandled fetch · ' + path);
    return Promise.resolve(jsonResponse({ ok: false, demo: 'unstubbed route' }, 404));
  }

  window.fetch = stubFetch;
  window._spectraStubFetch = stubFetch;

})();
