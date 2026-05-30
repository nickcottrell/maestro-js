// takes.js — the "take" primitive for the demo.
//
// A take is the immutable snapshot minted when the user PUSHES the surface.
// (The button always says "Push"; "take" is the noun, never a UI verb — per the
// take-primitive policy.) cue-vox then reads the latest take as its fresh data,
// so "what you pushed" is "what the assistant sees."
//
// Stored in localStorage on purpose: the pipeline surface pops out as a separate
// window, and localStorage is shared across same-origin windows AND writing it
// fires a `storage` event in the OTHER window — which is exactly how the chat
// window learns a push happened. Full payloads (never deltas), immutable after
// mint, addressable by slug, lineage via parent_slug.
(function () {
  var KEY = "maestro-js:takes";
  var CAP = 12; // keep recent lineage bounded; oldest fall off

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)) || []; }
    catch (e) { return []; }
  }
  function write(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); }
    catch (e) { if (window.console) console.warn("[takes] write failed", e); }
  }

  // Mint a take from the current surface substrate. Deep-clones so later edits
  // to the live surface can't mutate a minted take.
  function push(substrate, meta) {
    if (!substrate) return null;
    var list = read();
    var ts = Date.now();
    var prev = list.length ? list[list.length - 1] : null;
    var take = {
      slug: "take-" + ts.toString(36),
      ts: ts,
      day: substrate.today || null,           // the surface's "today" at push time
      parent_slug: prev ? prev.slug : null,    // lineage
      source: (meta && meta.source) || "push",
      substrate: JSON.parse(JSON.stringify(substrate)),
    };
    list.push(take);
    while (list.length > CAP) list.shift();
    write(list);
    return take;
  }

  function latest() { var l = read(); return l.length ? l[l.length - 1] : null; }
  function list() { return read(); }
  function clear() { write([]); }

  window.MaestroTakes = { push: push, latest: latest, list: list, clear: clear, KEY: KEY };
})();
