// infer/anchors.js — the anchor layer (L2).
//
// Reconciles noisy proper-noun renderings (ASR garble, user typos, model output)
// to canonical entities from a registry built off a ground-truth source. Pure,
// no deps, runs in the browser AND under node. This does NOT rewrite the scan —
// it produces the canonical VIEW the model grounds on; the scan of record stays
// untouched (annotate over, never edit).
//
// v1 phonetic = consonant skeleton (dumb-by-design). Double-metaphone is the
// hardening later; the jaro-winkler gate + capitalized-only restriction keep the
// dumb key from colliding common words with names. Ratchet: prove the loop, then
// harden the phonetic.

// ---- phonetic key: consonant skeleton -------------------------------------
// Drop vowels + semivowels, normalize a couple digraphs, collapse doubles.
// "Idrima" -> "drm", "Edreema" -> "drm" (match); "Soren"/"Sorin" -> "srn".
function skeleton(w) {
  var s = String(w).toLowerCase().replace(/[^a-z]/g, "");
  s = s.replace(/ck/g, "k").replace(/ph/g, "f").replace(/sch/g, "sk").replace(/tch/g, "ch");
  s = s.replace(/[aeiouhwy]/g, "");
  s = s.replace(/(.)\1+/g, "$1");
  return s;
}

// ---- orthographic similarity: Jaro-Winkler (0..1) -------------------------
function jaro(a, b) {
  if (a === b) return 1;
  var la = a.length, lb = b.length;
  if (!la || !lb) return 0;
  var range = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  var ma = new Array(la).fill(false), mb = new Array(lb).fill(false);
  var matches = 0;
  for (var i = 0; i < la; i++) {
    var lo = Math.max(0, i - range), hi = Math.min(i + range + 1, lb);
    for (var j = lo; j < hi; j++) {
      if (mb[j] || a[i] !== b[j]) continue;
      ma[i] = mb[j] = true; matches++; break;
    }
  }
  if (!matches) return 0;
  var t = 0, k = 0;
  for (var x = 0; x < la; x++) {
    if (!ma[x]) continue;
    while (!mb[k]) k++;
    if (a[x] !== b[k]) t++;
    k++;
  }
  t /= 2;
  return (matches / la + matches / lb + (matches - t) / matches) / 3;
}
function jaroWinkler(a, b) {
  a = String(a).toLowerCase(); b = String(b).toLowerCase();
  var j = jaro(a, b), p = 0;
  while (p < 4 && p < a.length && p < b.length && a[p] === b[p]) p++;
  return j + p * 0.1 * (1 - j);
}

// ---- registry -------------------------------------------------------------
// A canonical name list from a ground-truth source. Flat, prebuilt, dumb.
var STOP = new Set(("The This That These Those There Their They Them Then When Where What Which While With Would Could Should Have Has Had Not But And For She Him His Her You Your Are Was Were Been Its Into Over After Before Down Just Like Now Out Once Only Very Come Came Get Got Let Say Said See Saw Take Look Know Think Something Someone Everything Nothing Maybe Because Though Through About Around Across Against Between Above Below Still Even More Most Much Many Some Such Than Chapter Part Yes Okay Sir Every Each How Suddenly Section Time Don Eye Earth Here There Yeah One Two Three Four Five Six Seven Eight Nine Ten First Second Third Next Last Another Others Anyone Everyone Perhaps Instead Without Within Toward Behind Beside Almost Always Never Together Nothing").split(" "));

function buildRegistry(sourceText, opts) {
  opts = opts || {};
  var minFreq = opts.minFreq || 5;
  var freq = {};
  var m, re = /\b[A-Z][a-zA-Z]{2,}\b/g;
  while ((m = re.exec(sourceText)) !== null) {
    var w = m[0];
    if (STOP.has(w)) continue;
    freq[w] = (freq[w] || 0) + 1;
  }
  var records = [];
  for (var name in freq) {
    if (freq[name] < minFreq) continue;
    records.push({
      id: "anchor:" + name.toLowerCase(),
      canonical: name,
      skeleton: skeleton(name),
      freq: freq[name],
      conf: Math.min(1, freq[name] / (freq[name] + 8)),
    });
  }
  records.sort(function (a, b) { return b.freq - a.freq; });
  return records;
}

function loadRegistry(records) {
  var byCanon = new Set(records.map(function (r) { return r.canonical; }));
  var bySkel = {};
  records.forEach(function (r) { (bySkel[r.skeleton] = bySkel[r.skeleton] || []).push(r); });
  return { records: records, byCanon: byCanon, bySkel: bySkel };
}

// ---- reconcile: a rendering -> canonical (or abstain) ----------------------
// Returns { canonical, conf, status } or null (abstain / already-canonical).
//   status: "canonical" (unchanged) | "accept" (snapped) | "flag" (low conf)
function reconcile(token, reg, opts) {
  opts = opts || {};
  var acceptAt = opts.acceptAt || 0.60;   // jw gate to snap
  var orthoAt = opts.orthoAt || 0.84;     // jw gate for the no-skeleton fallback
  if (!/^[A-Z][a-zA-Z]{2,}$/.test(token)) return null;   // proper-noun candidates only
  if (STOP.has(token)) return null;                      // common word (even capitalized) — not a name
  if (reg.byCanon.has(token)) return { canonical: token, conf: 1, status: "canonical" };

  var tl = token.toLowerCase();
  var sk = skeleton(token);
  var pool = reg.bySkel[sk] || [];
  var best = null, bestJ = -1;
  pool.forEach(function (r) {
    var j = jaroWinkler(tl, r.canonical);
    if (j > bestJ) { bestJ = j; best = r; }
  });
  if (best) {
    return { canonical: best.canonical, conf: +bestJ.toFixed(2),
      status: bestJ >= acceptAt ? "accept" : "flag" };
  }
  // no phonetic match — orthographic fallback (catches errors that shift sound)
  reg.records.forEach(function (r) {
    var j = jaroWinkler(tl, r.canonical);
    if (j > bestJ) { bestJ = j; best = r; }
  });
  if (best && bestJ >= orthoAt) {
    return { canonical: best.canonical, conf: +bestJ.toFixed(2), status: "accept" };
  }
  return null;   // unknown — abstain, never fabricate
}

// ---- reconcile a whole text span (the grounding view) ----------------------
// Snap accepted names to canonical IN A COPY; leave flags/unknowns as-is.
// Returns { text, snaps:[{from,to,conf}] }. The scan is never mutated.
function reconcileText(text, reg, opts) {
  var snaps = [];
  var out = String(text).replace(/\b[A-Z][a-zA-Z]{2,}\b/g, function (tok) {
    var r = reconcile(tok, reg, opts);
    if (r && r.status === "accept" && r.canonical !== tok) {
      snaps.push({ from: tok, to: r.canonical, conf: r.conf });
      return r.canonical;
    }
    return tok;
  });
  return { text: out, snaps: snaps };
}

var API = { skeleton: skeleton, jaroWinkler: jaroWinkler, buildRegistry: buildRegistry,
  loadRegistry: loadRegistry, reconcile: reconcile, reconcileText: reconcileText };

if (typeof module !== "undefined" && module.exports) module.exports = API;
if (typeof window !== "undefined") window.InferAnchors = API;

// ---- node CLI (build / test) ----------------------------------------------
if (typeof require !== "undefined" && require.main === module) {
  var fs = require("fs");
  var cmd = process.argv[2];
  if (cmd === "build") {
    var text = fs.readFileSync(process.argv[3], "utf8");
    var recs = buildRegistry(text, { minFreq: Number(process.argv[5] || 5) });
    fs.writeFileSync(process.argv[4], JSON.stringify(recs, null, 0));
    console.log("registry: " + recs.length + " anchors -> " + process.argv[4]);
    console.log("top: " + recs.slice(0, 18).map(function (r) { return r.canonical + "(" + r.freq + ")"; }).join(", "));
  } else if (cmd === "test") {
    var draft = fs.readFileSync(process.argv[3], "utf8");
    var reg = loadRegistry(buildRegistry(draft, { minFreq: 5 }));
    console.log("=== known cases ===");
    ["Idrima", "Sorin", "Edrema", "Vespero", "Edreema", "dream", "Council", "Something"].forEach(function (t) {
      var r = reconcile(t, reg);
      console.log("  " + t + " -> " + (r ? r.canonical + " (" + r.status + " " + r.conf + ")" : "abstain"));
    });
    if (process.argv[4]) {
      var tr = JSON.parse(fs.readFileSync(process.argv[4], "utf8"));
      var all = tr.segments.map(function (s) { return s.text; }).join(" ");
      var res = reconcileText(all, reg);
      var counts = {};
      res.snaps.forEach(function (s) { var k = s.from + "->" + s.to; counts[k] = (counts[k] || 0) + 1; });
      var top = Object.keys(counts).map(function (k) { return [k, counts[k]]; }).sort(function (a, b) { return b[1] - a[1]; });
      console.log("=== transcript sweep: " + res.snaps.length + " snaps ===");
      top.slice(0, 20).forEach(function (x) { console.log("  " + x[1] + "x  " + x[0]); });
    }
  } else {
    console.log("usage: node anchors.js build <draft> <out.json> [minFreq] | test <draft> [transcript.json]");
  }
}
