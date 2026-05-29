// drawer-chat.js — wires the lifted cue-vox drawer to:
//   - the scale-model token substrate (tokens.js)
//   - the in-browser WebLLM model (webllm-loader.js), with scripted fallback
//   - the pirate-slider modulation pulled live from the slider token
//   - the project-name "field round-trip" onboarding beat that mints a track
//     and asks Ninja C's pipeline to render it
//
// DOM contract (matches the lifted cue-vox shell):
//   #drawer            — drawer container; if missing, we exit gracefully
//   #drawerSendButton  — send button
//   #drawerTextInput   — textarea
//   #conversation      — message list
//
// We do not invent new hooks; we attach to what the lift exposes.

import {
  createToken,
  getToken,
  heatToken,
  pushBuffer,
} from "./tokens.js";

import {
  loadModel,
  mountModelPicker,
  rememberedVariant,
} from "./webllm-loader.js";

import {
  initTTS,
  speak as ttsSpeak,
  stopSpeaking,
  isTTSEnabled,
  initPushToTalk,
  stopRecognition,
} from "./voice.js?v=v0.4.6";

import { pickVaried, timeOfDay, compose } from "./phrasing.js?v=v0.4.6";

import { defineTool, listTools, hasTool, callTool, validate } from "./tools.js?v=v0.4.6";

import { make as makeLog } from "./log.js";
const log = makeLog("drawer");

const FALLBACK_PATH = "./data/scripted-fallback.json?v=v0.4.6";
const SUBSTRATE_PATH = "./data/substrate.json?v=v0.4.6";

log.boot("module loaded · awaiting DOMContentLoaded");
const ONBOARDING_DELAY_MS = 350;

let fallback = null;       // parsed scripted-fallback.json
let substrate = null;      // parsed substrate.json (read-only)
let modelHandle = null;    // active WebLLM handle (or scripted-only sentinel)
let onboardingPhase = "idle"; // idle | greeted | awaiting_project_name | done

// ---------- bootstrap ----------

async function loadJSON(path) {
  try {
    const r = await fetch(path);
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    console.warn("[drawer-chat] failed to load " + path, e);
    return null;
  }
}

function findDOM() {
  return {
    drawer: document.getElementById("drawer"),
    sendBtn: document.getElementById("drawerSendButton"),
    input: document.getElementById("drawerTextInput"),
    conversation: document.getElementById("conversation"),
  };
}

// ---------- conversation rendering ----------
// Lightweight: we render messages compatible with the cue-vox card markup so
// the lifted styles apply, but we do NOT depend on the lifted app.js's
// addMessage — it may not exist when we run (clean lift vs. stub mode).

function appendCard(role, text) {
  const conv = document.getElementById("conversation");
  if (!conv) return;
  const card = document.createElement("article");
  card.className = "card " + role;
  card.dataset.timestamp = String(Date.now());

  const header = document.createElement("header");
  header.className = "card__header";
  const icon = document.createElement("span");
  icon.className = "card__icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = role === "user" ? "\u{1F464}" : "\u{1F916}";
  const title = document.createElement("h3");
  title.className = "card__title";
  title.textContent = role === "user" ? "You" : "Assistant";
  header.appendChild(icon);
  header.appendChild(title);

  const body = document.createElement("div");
  body.className = "card__body";
  const p = document.createElement("p");
  // Preserve newlines from multi-line scripted responses (help, etc.).
  p.style.whiteSpace = "pre-wrap";
  p.textContent = text;
  body.appendChild(p);

  card.appendChild(header);
  card.appendChild(body);
  conv.appendChild(card);
  conv.scrollTop = conv.scrollHeight;
}

// ---------- intent → scripted response ----------

// Normalize user text for exact-match comparison. Exact spelling v1 — no
// fuzzy matching, no stemming. Strip case, surrounding whitespace, and
// trailing punctuation only.
function normalize(text) {
  return (text || "").toLowerCase().trim().replace(/[.!?]+$/, "");
}

// Three-stage intent detection:
//   1. EXACT match against fallback.intent_routes  (canonical phrases — instant)
//   2. PARAMETERIZED regex from fallback.intent_regex (status on / add track / etc.)
//   3. VECTOR keyword scoring from fallback.intent_keywords
//        (each intent has weighted keywords; user tokens score each intent;
//         best intent above fallback.intent_threshold wins)
//
// Stage 3 is the "vector" lane — it forgives variation without going fuzzy.
// "what's heating up", "what's getting attention", "show me hot stuff" all
// score high on `whats_hot` because each carries one or two weighted tokens.
// Tunable from JSON; no code changes needed to add coverage.

function detectIntent(text) {
  if (!fallback) return { intent: "unknown" };
  const norm = normalize(text);

  // Stage 1: EXACT match.
  const routes = fallback.intent_routes || fallback.intents || {};
  for (const intent in routes) {
    for (const p of routes[intent] || []) {
      if (norm === normalize(p)) {
        log.info("intent exact · " + intent + " · matched \"" + p + "\"");
        return { intent: intent, source: "exact" };
      }
    }
  }

  // Stage 2: PARAMETERIZED regex (multiple patterns per intent for coverage).
  const regexes = fallback.intent_regex || {};
  for (const intent in regexes) {
    for (const pattern of regexes[intent] || []) {
      try {
        const m = norm.match(new RegExp(pattern));
        if (m) {
          const arg = m[1] ? m[1].trim() : null;
          log.info("intent regex · " + intent + (arg ? " · arg=\"" + arg + "\"" : "") + " · pattern=" + pattern);
          return { intent: intent, arg: arg, source: "regex" };
        }
      } catch (e) {
        log.warn("intent regex compile failed · " + pattern, e);
      }
    }
  }

  // Stage 3: VECTOR keyword scoring.
  const scored = scoreIntents(norm);
  const top = Object.entries(scored)
    .sort((a, b) => b[1] - a[1])
    .filter(([, s]) => s > 0)
    .slice(0, 4);
  if (top.length) {
    log.info("intent scoring · " + top.map(([i, s]) => i + "=" + s).join(", "));
  }
  const threshold = fallback.intent_threshold != null ? fallback.intent_threshold : 3;
  if (top.length && top[0][1] >= threshold) {
    log.info("intent vector · " + top[0][0] + " · score=" + top[0][1] + " · threshold=" + threshold);
    return { intent: top[0][0], score: top[0][1], source: "vector" };
  }

  return { intent: "unknown" };
}

// Pure scorer — returns { intentName: score } for every intent in the
// fingerprint table. Exposed via SpectraDemo.scoreIntents for console play.
function scoreIntents(textOrNormalized) {
  const norm = typeof textOrNormalized === "string"
    ? (textOrNormalized.toLowerCase().trim() === textOrNormalized ? textOrNormalized : normalize(textOrNormalized))
    : "";
  const tokens = new Set(norm.split(/\s+/).filter(Boolean));
  // Also include bigrams (joined with underscore) so multi-word keywords work:
  const tokenArr = norm.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokenArr.length - 1; i++) {
    tokens.add(tokenArr[i] + "_" + tokenArr[i + 1]);
  }
  const keywords = (fallback && fallback.intent_keywords) || {};
  const out = {};
  for (const intent in keywords) {
    let s = 0;
    for (const kw in keywords[intent]) {
      if (tokens.has(kw.toLowerCase())) s += keywords[intent][kw];
    }
    out[intent] = s;
  }
  return out;
}

// ---------- substrate slot resolution ----------

function activeProjects() {
  return (substrate && substrate.projects ? substrate.projects : []).filter((p) => !p.muted);
}

function todayHeatFor(project) {
  const bars = (project && project.heat_histogram) || [];
  const today = bars.find((b) => b.is_today);
  return today ? (today.heat || 0) : 0;
}

function weekHeatFor(project) {
  const bars = (project && project.heat_histogram) || [];
  return bars.reduce((acc, b) => acc + (b.heat || 0), 0);
}

function latestNoteFor(project) {
  const notes = (project && project.notes) || [];
  if (!notes.length) return null;
  return notes.slice().sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))[0];
}

// Filler words stripped before token-matching a track name, so "the garden
// thing" reduces to {garden} and still resolves to "Garden Rebuild".
const NAME_FILLER = new Set([
  "the", "a", "an", "my", "our", "this", "that", "thing", "things",
  "track", "tracks", "project", "projects", "status", "on", "of", "for",
  "about", "how", "is", "whats", "what", "doing", "going",
]);

function nameTokens(s) {
  return normalize(s)
    .split(/[^a-z0-9]+/)
    .filter((t) => t && t.length > 1 && !NAME_FILLER.has(t));
}

// Resolve a loosely-worded track reference to a project. Forgiving on purpose:
// the model (Layer 3) often passes the raw phrase the visitor used, and people
// type partial names. Three tiers, most precise first.
function findProjectByName(name) {
  const projects = (substrate && substrate.projects) || [];
  if (!projects.length) return null;
  const norm = normalize(name);

  // 1. Exact name or tag.
  for (const p of projects) {
    if (normalize(p.name) === norm) return p;
    if (normalize(p.tag || "") === norm) return p;
  }

  // 2. Substring either direction ("garden" ⊂ "garden rebuild").
  for (const p of projects) {
    const pn = normalize(p.name);
    if (pn && (pn.indexOf(norm) !== -1 || norm.indexOf(pn) !== -1)) return p;
  }

  // 3. Significant-token overlap; best match wins, ties to the first.
  const qTokens = new Set(nameTokens(name));
  if (qTokens.size) {
    let best = null;
    let bestScore = 0;
    for (const p of projects) {
      const pTokens = nameTokens(p.name).concat(nameTokens(p.tag || ""));
      let score = 0;
      for (const t of pTokens) if (qTokens.has(t)) score++;
      if (score > bestScore) { bestScore = score; best = p; }
    }
    if (best && bestScore > 0) return best;
  }

  return null;
}

function substrateSlot(key) {
  if (!substrate) return "(substrate not loaded)";
  switch (key) {
    case "today_label":
      return substrate.today_label || substrate.today || "today";
    case "weather_desc":
      return (substrate.weather_today && substrate.weather_today.desc) || "—";
    case "weather_high":
      return (substrate.weather_today && substrate.weather_today.high_f) || "—";
    case "weather_low":
      return (substrate.weather_today && substrate.weather_today.low_f) || "—";
    case "ambient":
      return substrate.ambient || "no ambient line";

    // Hot: top 2 by today's heat, formatted with completion %
    case "hot_projects_detailed": {
      const sorted = activeProjects().slice().sort((a, b) => todayHeatFor(b) - todayHeatFor(a));
      const top = sorted.slice(0, 2).filter((p) => todayHeatFor(p) > 0);
      if (!top.length) return "nothing — every track is cool today";
      return top.map((p) => p.name + " (" + (p.completion || 0) + "% · today's heat " + Math.round(todayHeatFor(p)) + ")").join(", ");
    }

    // Drifting: project with the lowest week heat that ISN'T 100% complete.
    case "drifting_project_detailed": {
      const list = activeProjects().filter((p) => (p.completion || 0) < 100);
      if (!list.length) return "nothing — every active track is moving";
      const sorted = list.slice().sort((a, b) => weekHeatFor(a) - weekHeatFor(b));
      const d = sorted[0];
      const note = latestNoteFor(d);
      const noteFrag = note ? " · last note: '" + note.body.slice(0, 60) + (note.body.length > 60 ? "…'" : "'") : "";
      return d.name + " (" + (d.completion || 0) + "% · week heat " + Math.round(weekHeatFor(d)) + ")" + noteFrag;
    }

    // Push target: warm AND not-yet-complete, prefer higher completion (closer to done).
    case "push_target_detailed": {
      const candidates = activeProjects()
        .filter((p) => (p.completion || 0) < 100 && (p.completion || 0) > 20)
        .slice()
        .sort((a, b) => (b.completion || 0) - (a.completion || 0));
      if (!candidates.length) return "any track — nothing's close enough to finish today";
      const t = candidates[0];
      const note = latestNoteFor(t);
      const noteFrag = note ? " · '" + note.body.slice(0, 50) + (note.body.length > 50 ? "…'" : "'") : "";
      return t.name + " (" + (t.completion || 0) + "%)" + noteFrag;
    }

    case "active_projects": {
      return activeProjects().map((p) => p.name).join(", ") || "no active tracks";
    }

    case "tracks_with_completion": {
      const list = activeProjects();
      return list.map((p) => p.name + " " + (p.completion || 0) + "%").join(", ") || "no active tracks";
    }

    case "routine_states": {
      const r = (substrate.routines || []).map(
        (rt) => rt.name + " " + (rt.today_state || "—")
      );
      return r.join(", ") || "no routines";
    }

    case "routine_week_summary": {
      const r = (substrate.routines || []).map((rt) =>
        rt.name + " " + (rt.done_count || 0) + "d/" + (rt.committed_count || 0) + "c/" + (rt.potential_count || 0) + "p"
      );
      return r.join(" · ") || "no routines";
    }

    case "bands_counts": {
      const bands = substrate.bands || {};
      const parts = [];
      ["this_week", "next_week", "near", "mid"].forEach((k) => {
        if (bands[k]) {
          parts.push((bands[k].label || k) + " (" + (bands[k].item_count || 0) + ")");
        }
      });
      return parts.join(", ") || "no bands";
    }

    case "horizon_items": {
      const horizon = substrate.horizon || [];
      if (!horizon.length) return "an open road";
      const next = horizon.slice(0, 3).map((h) => h.title + (h.date ? " (" + h.date + ")" : ""));
      const more = horizon.length > 3 ? ", +" + (horizon.length - 3) + " more" : "";
      return next.join(", ") + more;
    }

    default:
      return "";
  }
}

function fillSlots(template, extraSlots) {
  if (!template) return "";
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (extraSlots && extraSlots[key] != null) return extraSlots[key];
    return substrateSlot(key);
  });
}

// Resolve a response template by key, with variety: if the JSON value is an
// array, pick a non-repeating variant; then fill {{slots}}. One string still
// works exactly as before. This is how any reply gains "a bunch of options"
// without code changes — add array entries in scripted-fallback.json.
function responseFor(key, extraSlots) {
  let tmpl = (fallback.responses || {})[key];
  if (Array.isArray(tmpl)) tmpl = pickVaried(tmpl, "resp_" + key);
  if (tmpl == null) return null;
  return fillSlots(tmpl, extraSlots);
}

// Scripted fallback for UNKNOWN intent when no model is available.
// Honest with the "pretending to do this now —" prefix because we have
// nothing substrate-grounded to say.
function scriptedReply(text) {
  if (!fallback) return "(scripted fallback unavailable)";
  const prefix = fallback.pretending_prefix || "";
  return prefix + (responseFor("unknown") || "");
}

// ---------- settings: the heat-weighted reader ----------
//
// The three pinned tokens (pirate slider, concise toggle, custom instructions)
// are real cue-mem tokens in tokens.js. Each carries a temperature that decays
// and is re-heated on use. A setting's INFLUENCE is its heat: heat ∈ [0,1] =
// current_temperature / base_temp. A cold setting fades out of effect; a freshly
// set one carries full weight. This is "respect the setting via the heat index"
// made literal.

function heatRatio(token) {
  if (!token || !token.base_temp) return 0;
  return Math.max(0, Math.min(1, token.current_temperature / token.base_temp));
}

function settingsState() {
  const pirate = getToken("ctx_slider_pirate");
  const concise = getToken("ctx_setting_concise");
  const instr = getToken("ctx_setting_instructions");

  let pirateSlider = 0;
  if (pirate && pirate.value != null) {
    pirateSlider = typeof pirate.value === "object"
      ? (pirate.value.slider != null ? pirate.value.slider : 0)
      : Number(pirate.value) || 0;
  }

  return {
    pirate: { slider: pirateSlider, heat: heatRatio(pirate) },
    concise: {
      on: concise ? /^(yes|true|on|approve)$/i.test(String(concise.value)) : false,
      heat: heatRatio(concise),
    },
    instructions: {
      text: instr && typeof instr.value === "string" ? instr.value : "",
      heat: heatRatio(instr),
    },
  };
}

// ---------- pirate modulation ----------

function pirateIntensity() {
  // Slider sets the ceiling; heat sets how much of that ceiling is live right
  // now. 0% slider → silent regardless of heat. Hot slider at 80 → ~0.8.
  const s = settingsState().pirate;
  return Math.max(0, Math.min(1, (s.slider / 100) * s.heat));
}

function applyPirateModulation(text, intensity) {
  if (!text || intensity <= 0 || !fallback || !fallback.pirate_modulation) {
    return text;
  }
  const mod = fallback.pirate_modulation;
  const lex = mod.lexicon || {};
  const thresh = mod.thresholds || { low: 0.15, mid: 0.45, high: 0.75 };

  // Decide tier.
  let tier = null;
  if (intensity >= thresh.high) tier = "high";
  else if (intensity >= thresh.mid) tier = "mid";
  else if (intensity >= thresh.low) tier = "low";
  else return text;

  // Pick substitution density by tier.
  const density = tier === "high" ? 1.0 : tier === "mid" ? 0.7 : 0.35;

  // Word-level substitution, preserving capitalization on the first letter.
  const out = text.replace(/\b([A-Za-z']+)\b/g, (word) => {
    const lower = word.toLowerCase();
    if (!(lower in lex)) return word;
    if (Math.random() > density) return word;
    const swap = lex[lower];
    if (word[0] === word[0].toUpperCase()) {
      return swap.charAt(0).toUpperCase() + swap.slice(1);
    }
    return swap;
  });

  // Interjections + trailing flair.
  const interBank = (mod.interjections && mod.interjections[tier]) || [];
  const trailBank = (mod.trailing && mod.trailing[tier]) || [];
  const inter = interBank.length
    ? interBank[Math.floor(Math.random() * interBank.length)]
    : "";
  const trail = trailBank.length
    ? trailBank[Math.floor(Math.random() * trailBank.length)]
    : "";

  let result = out;
  if (inter) result = inter + " " + result;
  if (trail) result = result + trail;
  return result;
}

// ---------- field round-trip ----------

function nameToHex(name) {
  // Simple deterministic hash → HSL → hex. Stable for the same input.
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h << 5) - h + name.charCodeAt(i);
    h |= 0;
  }
  const hue = Math.abs(h) % 360;
  const sat = 55 + (Math.abs(h >> 3) % 30); // 55–84
  const light = 45 + (Math.abs(h >> 7) % 15); // 45–59
  return hslToHex(hue, sat, light);
}

function hslToHex(h, s, l) {
  s /= 100;
  l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const color = l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, "0");
  };
  return "#" + f(0) + f(8) + f(4);
}

function fireFieldRoundTrip(name) {
  const hex = nameToHex(name);
  const tok = createToken({
    label: "field_project_" + name.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    value: { name: name, hex: hex },
    type: "text",
    tags: ["field", "field:project"],
    visibility: "shared",
    base_temp: 75,
    half_life_hours: 24,
    metadata: { source: "drawer onboarding" },
  });
  pushBuffer(tok.token_id);
  log.beat("field round-trip · name=\"" + name + "\" hex=" + hex + " · dispatching cue:field-round-trip");
  document.dispatchEvent(
    new CustomEvent("cue:field-round-trip", {
      detail: { name: name, hex: hex },
    })
  );
  return { name: name, hex: hex };
}

// ---------- slider input wiring ----------

function wireSlider() {
  // The cue-vox cue-sheet protocol emits slider input on elements tagged with
  // data-cue-slider. We attach a delegated listener so any such element wires
  // through synchronously. Lifted app.js may also emit "cue:slider-input"
  // CustomEvents — we listen for those too.
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (!t || !t.matches) return;
    if (t.matches('[data-cue-slider="pirate"], input[data-cue-slider="pirate"]')) {
      const raw = Number(t.value);
      if (!isFinite(raw)) return;
      writePirateSlider(raw);
    }
  });

  document.addEventListener("cue:slider-input", (e) => {
    const d = e.detail || {};
    if (d.slider !== "pirate") return;
    if (typeof d.value === "number") writePirateSlider(d.value);
  });
}

function writePirateSlider(value) {
  // Clamp + derive semantic + hex from value (0–100).
  const v = Math.max(0, Math.min(100, value));
  let semantic = "off";
  if (v >= 75) semantic = "high";
  else if (v >= 45) semantic = "mid";
  else if (v >= 15) semantic = "low";

  // Hex band: red → green-yellow → teal across 0..100.
  const hue = Math.round(0 + (v * 1.4));
  const hex = hslToHex(hue % 360, 70, 50);
  const hsl = [hue % 360, 70, 50];

  createToken({
    label: "slider:pirate",
    value: { slider: v, hex: hex, hsl: hsl, semantic: semantic },
    type: "scalar_param",
    tags: ["slider", "slider:pirate"],
    visibility: "private",
    base_temp: 80,
    half_life_hours: 0.05,
  });
  log.info("slider:pirate · value=" + v + " · semantic=" + semantic + " · hex=" + hex);
}

// ---------- settings seed + edit bridge ----------
//
// The pinned nav (app.js tokenRegistry) and the behavior store (tokens.js) are
// two stores keyed by the same stable ids. On load we mint the three settings
// into tokens.js from substrate.youre_holding[] so the chat actually has heat
// tokens to read. createToken stamps created_at=now, so a freshly seeded
// setting starts hot (full influence). sessionStorage persists within a tab, so
// a returning render preserves any edits rather than clobbering them.

const SETTING_LABELS = {
  ctx_slider_pirate: "slider:pirate",
  ctx_setting_concise: "concise_replies",
  ctx_setting_instructions: "custom_instructions",
};

function settingHalfLife(tokenId) {
  // Pirate decays fast (demo-scale, ~6 min) so the heat effect is visible;
  // standing prefs persist longer. All are re-heated on each message.
  return tokenId === "ctx_slider_pirate" ? 0.1 : 0.5;
}

function seedSettings() {
  const held = (substrate && substrate.youre_holding) || [];
  held.forEach((h) => {
    if (!h || !h.token_id) return;
    if (getToken(h.token_id)) return; // already seeded / edited this session

    if (h.token_id === "ctx_slider_pirate") {
      writePirateSlider(h.slider_value != null ? h.slider_value : 0);
      return;
    }

    if (!SETTING_LABELS[h.token_id]) return; // not a behavior setting

    createToken({
      label: h.label || SETTING_LABELS[h.token_id],
      value: h.value,
      type: h.type || "text",
      tags: (h.tags || []).concat(["setting"]),
      visibility: h.visibility || "shared",
      base_temp: h.base_temp || h.temperature || 75,
      half_life_hours: settingHalfLife(h.token_id),
    });
  });
  log.beat("settings seeded into heat index · " + Object.keys(SETTING_LABELS).join(", "));
}

// Lightbox edits (app.js) dispatch cue:setting-edited. Re-write the matching
// behavior token, which resets created_at and reheats it to full weight.
function wireSettingBridge() {
  document.addEventListener("cue:setting-edited", (e) => {
    const d = e.detail || {};
    if (!d.token_id || !SETTING_LABELS[d.token_id]) return;

    if (d.token_id === "ctx_slider_pirate") {
      writePirateSlider(d.slider_value != null ? d.slider_value : 0);
      log.info("setting edited · pirate slider=" + d.slider_value);
      return;
    }

    const existing = getToken(d.token_id);
    createToken({
      label: SETTING_LABELS[d.token_id],
      value: d.value,
      type: d.type || (existing && existing.type) || "text",
      tags: (existing && existing.tags) || ["setting"],
      visibility: (existing && existing.visibility) || "shared",
      base_temp: (existing && existing.base_temp) || 78,
      half_life_hours: settingHalfLife(d.token_id),
    });
    log.info("setting edited · " + d.token_id + " = " + d.value);
  });
}

// ---------- state dot + status text + sound chimes ----------
//
// One status surface: the lifted #drawerStatusText (and #canvasStatus). The
// lifted app.js auto-ticks it as "{state} 0s, 1s, …" — perfect for "ready
// 2m 47s" and "thinking 3s". To show MODEL DOWNLOAD progress on the same
// surface during load, we monkey-patch window.updateStatusTimer to use our
// override label when set. When the label clears, the timer resumes ticking.

let _modelLabelOverride = null;

if (typeof window !== "undefined" && typeof window.updateStatusTimer === "function") {
  const originalUpdate = window.updateStatusTimer;
  window.updateStatusTimer = function () {
    if (_modelLabelOverride != null) {
      const drawerStatusText = document.getElementById("drawerStatusText");
      const canvasStatus = document.getElementById("canvasStatus");
      if (drawerStatusText) drawerStatusText.textContent = _modelLabelOverride;
      if (canvasStatus) canvasStatus.textContent = _modelLabelOverride;
    } else {
      originalUpdate.call(this);
    }
  };
  log.boot("updateStatusTimer hook installed · override label drives loading text");
}

// During model download: write the progress label and let the existing timer
// tick render it via our hook. Also write IMMEDIATELY so there's no 1s lag.
function setModelLabel(label) {
  _modelLabelOverride = label;
  const drawerStatusText = document.getElementById("drawerStatusText");
  const canvasStatus = document.getElementById("canvasStatus");
  if (drawerStatusText) drawerStatusText.textContent = label;
  if (canvasStatus) canvasStatus.textContent = label;
}

function clearModelLabel() {
  _modelLabelOverride = null;
}

function setState(state) {
  if (typeof window !== "undefined" && typeof window.setState === "function") {
    window.setState(state);
    // Let the lifted setState play its own sounds — record for recording,
    // thinking for thinking. The thinking sound is the chassis's active
    // presence signal during inference, the same beat real cue-vox uses.
    // We only silence the looping sounds AFTER a reply lands (in sendText).
  } else {
    const stateDot = document.querySelector(".state-dot__inner");
    const drawerStatusDot = document.getElementById("drawerStatusDot");
    if (stateDot) stateDot.setAttribute("data-state", state);
    if (drawerStatusDot) drawerStatusDot.setAttribute("data-state", state);
  }
  log.info("state · " + state);
}

function chime(name) {
  if (typeof window !== "undefined" && typeof window.playSound === "function") {
    window.playSound(name);
  }
}

function silenceLoops() {
  if (typeof window !== "undefined" && typeof window.stopSound === "function") {
    window.stopSound("thinking");
    window.stopSound("working");
  }
}

// ---------- send pipeline ----------

// ---------- model tool-calling (Layer 3) ----------
//
// The converse path no longer just writes prose. We hand the model the tool
// menu and let it EITHER call a grounded tool (emit JSON) OR answer directly.
// JS parses + validates the proposed call against the tool's schema; a bad or
// hallucinated call is repaired (re-prompted) up to MAX_REPAIRS times. The
// model can only route to a validated tool or speak plainly — it can never
// fabricate a substrate fact. Tool-calling, enforced in JS, with a 0.5B model.

const MAX_REPAIRS = 2;

// Humanize the MCP tool list for the model (name, args with * = required, desc).
function toolMenu(tools) {
  return tools.map((t) => {
    const props = (t.inputSchema && t.inputSchema.properties) || {};
    const req = (t.inputSchema && t.inputSchema.required) || [];
    const keys = Object.keys(props);
    const argStr = keys.length
      ? " (args: " + keys.map((k) => k + (req.indexOf(k) !== -1 ? "*" : "")).join(", ") + ")"
      : " (no args)";
    return "  - " + t.name + argStr + ": " + t.description;
  }).join("\n");
}

// Pull the first JSON object out of a model response. Small models wrap JSON
// in prose or code fences; we tolerate that. Returns { tool, args } or null
// (null = not a tool call, treat the raw text as the conversational answer).
function parseToolCall(raw) {
  if (!raw) return null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    if (obj && typeof obj.tool === "string") {
      return { tool: obj.tool.trim(), args: (obj.args && typeof obj.args === "object") ? obj.args : {} };
    }
  } catch (e) { /* not valid JSON → treat as prose */ }
  return null;
}

function buildConversePrompt(tools) {
  return [
    buildSystemPrompt(),
    "",
    "TOOL USE:",
    "You may either answer the visitor directly, or call ONE tool below to read real substrate:",
    toolMenu(tools),
    "",
    "To call a tool, reply with ONLY this JSON, nothing else:",
    "  {\"tool\": \"<name>\", \"args\": { ... }}",
    "Fill args (* = required) ONLY with values found in the visitor's message. If a required arg isn't in the message, don't use that tool.",
    "For questions about hot / drifting / status / today / tracks / routines, prefer CALLING the matching tool over describing it.",
    "If no tool fits (general chat, opinions, anything off-substrate), just answer in 1-3 short sentences.",
  ].join("\n");
}

// The model-driven catch-all: one inference that either tool-calls or answers,
// with a validate→repair loop around the tool-call branch.
async function modelConverse(userText) {
  if (!modelHandle || modelHandle.scriptedOnly) {
    return { text: scriptedReply(userText), data: { via: "scripted" } };
  }
  const tools = listTools().filter((t) => t.name !== "converse");
  const messages = [
    { role: "system", content: buildConversePrompt(tools) },
    { role: "user", content: userText },
  ];

  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    let raw;
    try {
      raw = await modelHandle.generate(messages, { temperature: attempt === 0 ? 0.3 : 0.0, max_tokens: 180 });
    } catch (e) {
      log.warn("converse model failed → scripted", e);
      return { text: scriptedReply(userText), data: { via: "scripted" } };
    }
    raw = (raw || "").trim();
    const call = parseToolCall(raw);

    // Not a tool call → the raw text IS the conversational answer.
    if (!call) {
      return raw
        ? { text: raw, data: { via: "model" } }
        : { text: scriptedReply(userText), data: { via: "scripted" } };
    }

    log.beat("model proposed tool-call · " + call.tool + " · args=" + JSON.stringify(call.args));

    // Hallucinated / non-existent tool → repair, else fall to prose.
    if (!hasTool(call.tool) || call.tool === "converse") {
      if (attempt < MAX_REPAIRS) {
        messages.push({ role: "assistant", content: raw });
        messages.push({ role: "user", content: "There is no tool named '" + call.tool + "'. Use only the listed tools, or just answer in plain words." });
        continue;
      }
      return { text: scriptedReply(userText), data: { via: "scripted" } };
    }

    // Validate args against the tool's schema; repair on failure.
    const v = validate(call.tool, call.args);
    if (!v.ok) {
      if (attempt < MAX_REPAIRS) {
        messages.push({ role: "assistant", content: raw });
        messages.push({ role: "user", content: "That call was invalid: " + v.error + ". Emit corrected JSON, or just answer in plain words." });
        continue;
      }
      return { text: scriptedReply(userText), data: { via: "scripted" } };
    }

    // Valid → execute the grounded tool and return its (substrate-real) result.
    const res = await callTool(call.tool, v.args, { userText: userText });
    if (res.ok && res.result && res.result.text != null) {
      log.beat("model tool-call executed · " + call.tool);
      return { text: res.result.text, data: { via: "model-tool", tool: call.tool, args: v.args } };
    }
    if (attempt < MAX_REPAIRS) {
      messages.push({ role: "assistant", content: raw });
      messages.push({ role: "user", content: "That tool failed: " + (res.error || "no result") + ". Try a different tool or answer plainly." });
      continue;
    }
    return { text: scriptedReply(userText), data: { via: "scripted" } };
  }
  return { text: scriptedReply(userText), data: { via: "scripted" } };
}

// ---------- tool registry (MCP-shaped) ----------
//
// Every capability is a tool: name, inputSchema, handler -> { text, data }.
// The deterministic router (detectIntent) is the fast lane into the registry;
// `converse` is the catch-all that wraps the model (or scripted fallback). This
// is the same contract maestro's real MCP servers expose — see tools.js.

const NO_ARGS = { type: "object", properties: {}, required: [] };
const NAME_ARG = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };

// Grounded read-only tools that just render a (varied) substrate template.
const SIMPLE_TOOLS = {
  whats_hot:             "the tracks heating up today, hottest first",
  whats_drifting:        "the coolest active track this week",
  what_should_i_push_on: "the best track to advance right now",
  today_summary:         "today's label, weather, and ambient read",
  tracks_list:           "active tracks with completion percent",
  routines_summary:      "today's routine states and the week strip",
  bands:                 "calendar band counts",
  horizon:               "items beyond the 14-day calendar window",
  help:                  "the list of substrate commands",
};

function registerTools() {
  for (const name in SIMPLE_TOOLS) {
    defineTool(name, {
      description: SIMPLE_TOOLS[name],
      inputSchema: NO_ARGS,
      handler: () => ({ text: responseFor(name), data: {} }),
    });
  }

  defineTool("status_on", {
    description: "full status of one track by name",
    inputSchema: NAME_ARG,
    handler: (args) => {
      const project = findProjectByName(args.name);
      if (!project) {
        return {
          text: responseFor("status_on_unknown", { name: args.name }) ||
            fillSlots("Unknown track '{{name}}'.", { name: args.name }),
          data: { found: false, name: args.name },
        };
      }
      const note = latestNoteFor(project);
      const text =
        project.name + " · " + (project.completion || 0) + "% complete · " +
        "today's heat " + Math.round(todayHeatFor(project)) + " · " +
        "week heat " + Math.round(weekHeatFor(project)) +
        (note ? " · latest note: \"" + note.body + "\"" : " · no notes yet");
      return { text: text, data: { found: true, name: project.name, completion: project.completion } };
    },
  });

  defineTool("add_track", {
    description: "mint a new track and push it onto the pipeline",
    inputSchema: NAME_ARG,
    handler: (args) => {
      const { name, hex } = fireFieldRoundTrip(args.name);
      const text = responseFor("add_track_ack", { name: name, hex: hex }) ||
        fillSlots("Filed {{name}} as a new track ({{hex}}).", { name: name, hex: hex });
      return { text: text, data: { name: name, hex: hex } };
    },
  });

  // The catch-all: anything the deterministic router didn't recognize. The
  // handler (modelConverse) lets the model either CALL a grounded tool or
  // answer in plain words — Layer 3. Kept a tool so EVERY reply flows through
  // callTool: one dispatch path, fully legible.
  defineTool("converse", {
    description: "free conversation when no grounded tool fits the message",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    handler: (args) => modelConverse(args.text || ""),
  });

  log.boot("tools registered · " + listTools().map((t) => t.name).join(", "));
}

// Map a user message to a tool call: the deterministic router picks the tool
// and fills its args; anything unrecognized routes to `converse`.
function routeToTool(text) {
  const { intent, arg } = detectIntent(text);
  if (intent === "unknown" || !hasTool(intent)) {
    return { tool: "converse", args: { text: text } };
  }
  if (intent === "status_on" || intent === "add_track") {
    return { tool: intent, args: { name: arg || "" } };
  }
  return { tool: intent, args: {} };
}

async function generateReply(userText) {
  // Onboarding state machine still takes priority — it's a one-shot beat, not
  // a routed tool.
  if (onboardingPhase === "awaiting_project_name") {
    onboardingPhase = "done";
    const { name } = fireFieldRoundTrip(userText);
    const ack =
      (fallback &&
        fallback.field_round_trip &&
        fallback.field_round_trip.ack_template) ||
      "Filed {{name}}.";
    return ack.replace("{{name}}", name);
  }

  // Everything else is a tool call: route → callTool. The router short-circuits
  // grounded commands; `converse` (with the model) handles the rest.
  const routed = routeToTool(userText);
  log.beat("route · \"" + (userText.length > 40 ? userText.slice(0, 37) + "…" : userText) + "\" → " + routed.tool);
  const res = await callTool(routed.tool, routed.args, { userText: userText });
  if (res.ok && res.result && res.result.text != null) {
    return res.result.text;
  }

  // Tool failed or returned nothing → fall back to converse, then scripted.
  log.warn("tool · " + routed.tool + " · " + (res.error || "empty") + " · falling back to converse");
  if (routed.tool !== "converse") {
    const fb = await callTool("converse", { text: userText }, { userText: userText });
    if (fb.ok && fb.result && fb.result.text != null) return fb.result.text;
  }
  return scriptedReply(userText);
}

// ---------- model steering ----------
//
// The Qwen 0.5B Instruct in the browser is small. It needs structured
// steering or it babbles. We build a proper messages[] with a system prompt
// that injects current substrate state + voice rules + a refusal pattern
// for things outside its lane (status questions go to substrate commands,
// not to the model). The substrate IS the steering — change the JSON and
// the prompt changes with it.

// A setting's heat, bucketed into a word the model can weigh. Below "fading"
// the setting is considered cold and is dropped from the prompt entirely.
function heatLabel(h) {
  if (h >= 0.66) return "strong";
  if (h >= 0.33) return "moderate";
  if (h >= 0.10) return "fading";
  return null;
}

// Project the live settings into prompt lines, weighted by heat. Pirate is NOT
// included — the chassis re-modulates output post-hoc, so telling the model to
// also write like a pirate would double-apply it. Returns "" when no setting is
// warm enough to matter.
function buildSettingsBlock() {
  const s = settingsState();
  const lines = [];

  const cl = heatLabel(s.concise.heat);
  if (s.concise.on && cl) {
    lines.push("- Brevity [" + cl + "]: hold the reply to a single short sentence.");
  }

  const il = heatLabel(s.instructions.heat);
  if (s.instructions.text && il) {
    lines.push("- Standing instructions [" + il + "]: " + s.instructions.text);
  }

  if (!lines.length) return "";
  return "\n\nACTIVE SETTINGS (pinned tokens; the bracket is how hot the setting is in the heat index — honor stronger ones more firmly, ignore ones that have cooled off):\n" + lines.join("\n");
}

function buildSystemPrompt() {
  if (!substrate) {
    return "You are cue-vox, the chat surface of a personal-ops chassis. Substrate unavailable.";
  }
  const today = substrate.today_label || substrate.today || "today";
  const weather = substrate.weather_today
    ? (substrate.weather_today.desc || "—") + ", " + (substrate.weather_today.high_f || "—") + "/" + (substrate.weather_today.low_f || "—") + "°F"
    : "—";
  const ambient = substrate.ambient || "—";

  const tracks = activeProjects().map((p) => {
    const todayHeat = Math.round(todayHeatFor(p));
    const note = latestNoteFor(p);
    const noteFrag = note ? " — \"" + note.body.slice(0, 70) + (note.body.length > 70 ? "…" : "") + "\"" : "";
    return "  - " + p.name + " (" + (p.completion || 0) + "%, today heat " + todayHeat + ", hex " + p.hex + ")" + noteFrag;
  }).join("\n");

  const routines = (substrate.routines || []).map((r) =>
    r.name + " (" + (r.today_state || "—") + ")"
  ).join(", ");

  return [
    "You are cue-vox, the chat surface of a personal-ops chassis. The visitor is interacting with a synthetic-substrate demo running entirely in their browser.",
    "",
    "VOICE:",
    "- Keep replies short and calm — a few sentences at most. No bullet points, no lists, no markdown.",
    "- Calm, observant, terse. Lowercase is fine.",
    "- No follow-up questions unless the message is genuinely ambiguous.",
    "- Don't break character. No meta-commentary about being an AI.",
    "",
    "SUBSTRATE (the visitor's synthetic week):",
    "Today: " + today + ". Weather: " + weather + ". Ambient: " + ambient,
    "",
    "Active tracks:",
    tracks,
    "",
    "Routines today: " + routines,
    "",
    "RULES:",
    "- Don't invent projects, dates, percentages, or facts beyond the substrate above.",
    "- For status questions (what's hot, what's drifting, status on X, etc.), tell the visitor to type those exact commands — the chassis answers them from substrate directly and you don't need to. Do NOT try to summarize status yourself.",
    "- You're a small in-browser model (Qwen 0.5B). If asked something outside the substrate's scope, say so plainly.",
    "- Honor the pirate slider: the chassis re-modulates your output if the slider is hot. You don't need to write like a pirate yourself.",
  ].join("\n") + buildSettingsBlock();
}

function buildMessages(userText) {
  return [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: userText },
  ];
}

async function sendText(text) {
  if (!text || !text.trim()) return;
  text = text.trim();

  const mode = modelHandle && !modelHandle.scriptedOnly ? "live" : "scripted";
  log.group("user message · " + text.length + " chars · mode=" + mode);
  log.info("text: " + (text.length > 80 ? text.slice(0, 77) + "…" : text));

  appendCard("user", text);
  chime("affirmative");

  // Active use keeps the pinned settings warm in the heat index, so they hold
  // their influence while the visitor is engaged and cool once they walk away.
  heatToken("ctx_slider_pirate", "token_read");
  heatToken("ctx_setting_concise", "token_read");
  heatToken("ctx_setting_instructions", "token_read");

  setState("thinking");

  let reply;
  try {
    reply = await generateReply(text);
  } catch (e) {
    log.error("generateReply threw", e);
    reply = "Something went sideways. Type 'help' for substrate commands.";
    silenceLoops();
    setState("error");
    chime("error");
    setTimeout(() => setState("ready"), 1500);
    appendCard("assistant", reply);
    log.groupEnd();
    return;
  }

  const intensity = pirateIntensity();
  if (intensity > 0) {
    log.info("pirate modulation · intensity=" + intensity.toFixed(2));
    reply = applyPirateModulation(reply, intensity);
  }
  appendCard("assistant", reply);
  silenceLoops();
  log.info("reply rendered · " + reply.length + " chars");

  // TTS the reply if available. Dot reads "speaking 0s, 1s, …" via the
  // lifted timer while it plays. On end (or if TTS is unavailable), drop
  // back to ready with a soft ping.
  if (isTTSEnabled() && typeof window !== "undefined" && window.speechSynthesis) {
    setState("speaking");
    await ttsSpeak(reply);
    setState("ready");
  } else {
    setState("ready");
    chime("ping");
  }
  log.groupEnd();
}

async function handleSend() {
  const dom = findDOM();
  if (!dom.input) return;
  const text = dom.input.value.trim();
  if (!text) return;
  dom.input.value = "";
  await sendText(text);
}

function wireDrawer() {
  let dom = findDOM();
  if (!dom.drawer || !dom.sendBtn || !dom.input || !dom.conversation) {
    log.warn("drawer DOM missing — exiting gracefully", {
      drawer: !!dom.drawer, sendBtn: !!dom.sendBtn,
      input: !!dom.input, conversation: !!dom.conversation,
    });
    return false;
  }
  log.info("wireDrawer ok · drawer + send + input + conversation found");

  // The lifted app.js binds its own click + keypress handlers on these
  // elements. We clone the nodes (which discards every prior listener) so
  // drawer-chat is the only thing that fires on send. Without this, app.js
  // runs its sendTextMessage → addMessage path in parallel, producing a
  // duplicate user bubble and a socket.emit that goes nowhere.
  const newSend = dom.sendBtn.cloneNode(true);
  dom.sendBtn.parentNode.replaceChild(newSend, dom.sendBtn);
  const newInput = dom.input.cloneNode(true);
  dom.input.parentNode.replaceChild(newInput, dom.input);

  // Refresh the DOM cache so handleSend reads the new nodes.
  dom = findDOM();
  log.info("send button + textarea cloned · app.js handlers detached");

  dom.sendBtn.addEventListener("click", (e) => {
    e.preventDefault();
    handleSend();
  });

  dom.input.addEventListener("keypress", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  return true;
}

// ---------- onboarding beat ----------

// Compose a varied, substrate-grounded opener: a time-of-day beat + one live
// observation pulled from the current synthetic week. Never the same twice in
// a row (pickVaried), and it references real substrate so it feels awake.
function composeOpener() {
  const beats = (fallback && fallback.openers) || {};
  const bucket = timeOfDay();
  const beat = pickVaried(beats[bucket] || beats.morning || ["hey."], "opener_beat");
  const obs = pickVaried(substrateObservations(), "opener_obs");
  return compose(beat, obs);
}

function substrateObservations() {
  if (!substrate) return ["i'm cue-vox — your synthetic week, running in the browser."];
  const out = [];
  const projs = activeProjects();
  const hottest = projs.slice().sort((a, b) => todayHeatFor(b) - todayHeatFor(a))[0];
  if (hottest) out.push(hottest.name.toLowerCase() + "'s the warm one today.");
  if (projs.length) out.push(projs.length + " tracks live right now.");
  const w = substrate.weather_today;
  if (w && w.desc) out.push(w.desc + (w.high_f ? ", " + w.high_f + " out." : "."));
  const r = (substrate.routines || [])[0];
  if (r) out.push(r.name.toLowerCase() + " is " + (r.today_state || "on") + ".");
  if (substrate.ambient) out.push(String(substrate.ambient).toLowerCase());
  return out.length ? out : ["here's your week."];
}

function runOnboarding() {
  if (!fallback) return;
  const greeting = composeOpener() || fallback.greeting || "Hi, I'm cue-vox.";
  appendCard("assistant", greeting);
  const lines = fallback.onboarding_lines || [];
  let delay = ONBOARDING_DELAY_MS;
  lines.forEach((line) => {
    setTimeout(() => appendCard("assistant", line), delay);
    delay += ONBOARDING_DELAY_MS;
  });
  // No auto-demand for a project name. The field round-trip beat lives
  // behind the explicit `add track <name>` command (see detectIntent).
  onboardingPhase = "done";
}

// ---------- model picker mount ----------

function mountPicker() {
  // Look for a host element first; fall back to inserting one next to the
  // drawer header so the lifted shell stays the source of truth.
  let host = document.getElementById("modelPickerHost");
  if (!host) {
    const drawer = document.getElementById("drawer");
    if (drawer) {
      host = document.createElement("div");
      host.id = "modelPickerHost";
      host.className = "model-picker-host";
      drawer.insertBefore(host, drawer.firstChild);
    }
  }
  if (host) {
    mountModelPicker(host);
    host.addEventListener("cue:model-loaded", (e) => {
      modelHandle = e.detail.handle;
    });
  }
}

// ---------- main ----------

async function main() {
  log.boot("main() starting");
  fallback = await loadJSON(FALLBACK_PATH);
  substrate = await loadJSON(SUBSTRATE_PATH);
  registerTools(); // MCP-shaped registry; handlers read substrate at call-time
  log.info("fixtures loaded · scripted-fallback + substrate ("
    + (substrate ? (substrate.projects ? substrate.projects.length : 0) : "?")
    + " projects, "
    + (substrate ? (substrate.routines ? substrate.routines.length : 0) : "?")
    + " routines)");

  if (!wireDrawer()) return; // shell not lifted yet; we're done

  wireSlider();
  log.info("slider listener attached · data-cue-slider + cue:slider-input event");

  // Seed the pinned settings into the heat index and listen for lightbox edits,
  // so the chat actually reads + respects them (pirate slider, brevity, custom
  // instructions), each weighted by its current temperature.
  seedSettings();
  wireSettingBridge();
  log.info("settings wired · seeded into heat index + lightbox edit bridge live");

  // Voice unlock gate: Chrome requires a user gesture before mic access AND
  // audio playback. Show a one-time "Click to enable voice" button until the
  // visitor opts in. After they do, wire TTS + PTT and remember the choice
  // in localStorage so returning visitors skip the gate.
  if (localStorage.getItem("maestro-js:voice-enabled") === "true") {
    enableVoiceFeatures();
  } else {
    showVoiceUnlockButton();
  }

  // Remove any leftover redundant model-status line from earlier versions.
  const stale = document.getElementById("modelStatus");
  if (stale && stale.parentNode) stale.parentNode.removeChild(stale);

  // Boot the model + onboarding regardless of voice state.
  setState("loading");
  setModelLabel("loading model…");

  loadModel(rememberedVariant(), (p) => {
    if (p && typeof p.progress === "number") {
      setModelLabel("loading model… " + Math.round(p.progress * 100) + "%");
    } else if (p && p.text) {
      setModelLabel(p.text);
    }
  })
    .then((handle) => {
      modelHandle = handle;
      const scripted = handle && handle.scriptedOnly;
      clearModelLabel();
      setState(scripted ? "idle" : "ready");
      chime(scripted ? "ping" : "affirmative");
      log.beat("model handle bound · " + (scripted ? "scripted" : "ready"));
    })
    .catch((e) => {
      log.error("initial model load threw", e);
      modelHandle = { scriptedOnly: true, generate: async () => "" };
      clearModelLabel();
      setState("error");
      chime("error");
      setTimeout(() => setState("idle"), 1500);
    });

  // Greeting + onboarding fires immediately so the demo opens with motion.
  runOnboarding();
}

function showVoiceUnlockButton() {
  const SR_ok = typeof window !== "undefined" &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);
  const TTS_ok = typeof window !== "undefined" && window.speechSynthesis;
  if (!SR_ok && !TTS_ok) {
    log.warn("voice unlock skipped · neither SpeechRecognition nor speechSynthesis available");
    return;
  }

  const slot = document.querySelector(".canvas__instructions");
  if (!slot) {
    enableVoiceFeatures(); // no UI hook — fall back to silent init
    return;
  }

  slot.innerHTML = "";
  const wrap = document.createElement("span");
  wrap.style.cssText = "display: inline-flex; flex-direction: column; align-items: center; gap: 0.4em;";

  const btn = document.createElement("button");
  btn.id = "voiceEnableBtn";
  btn.className = "btn btn--sm btn--primary";
  btn.type = "button";
  btn.textContent = "Click to enable voice";

  const hint = document.createElement("small");
  hint.style.cssText = "opacity: 0.65; font-size: 0.8em;";
  hint.textContent = SR_ok && TTS_ok
    ? "grants mic permission for push-to-talk and unlocks audio"
    : (SR_ok ? "grants mic permission for push-to-talk" : "unlocks audio playback");

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "requesting…";

    // 1. Request mic permission via getUserMedia. We immediately release the
    // tracks — we only wanted the permission grant. SpeechRecognition will
    // start its own session when the visitor holds Space.
    if (SR_ok && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        log.beat("mic permission granted");
      } catch (e) {
        log.warn("mic permission denied or failed", e);
        btn.textContent = "click to retry (permission denied)";
        btn.disabled = false;
        return;
      }
    }

    // 2. Silent utterance to unlock the speechSynthesis queue for this tab.
    if (TTS_ok) {
      try {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        window.speechSynthesis.speak(u);
      } catch (e) { /* ignore */ }
    }

    // 3. Persist + restore the normal instruction text + wire everything.
    localStorage.setItem("maestro-js:voice-enabled", "true");
    slot.textContent = "Hold SPACE to talk · or type in the drawer";
    enableVoiceFeatures();
    log.beat("voice unlocked · TTS + PTT live");
  });

  wrap.appendChild(btn);
  wrap.appendChild(hint);
  slot.appendChild(wrap);
}

function enableVoiceFeatures() {
  initTTS();
  // Push-to-talk flow:
  //   key down  → recognition.start() immediately (so the recognizer can
  //               warm up); dot goes amber pulsing for ~1s as a "wait for
  //               the red" cue. This stops the first syllable from being
  //               eaten by Web Speech's initialization latency.
  //   t = 1s    → dot turns red, record sound, lifted timer starts ticking.
  //               User starts speaking on the red.
  //   key up    → recognition stops → final transcript renders as user
  //               message in the conversation → model thinks
  // The textarea is never touched by PTT — that's the cue-vox contract.

  const WARMUP_MS = 1000;
  let _warmupTimer = null;

  function setDotOnly(state) {
    const stateDot = document.querySelector(".state-dot__inner");
    const drawerStatusDot = document.getElementById("drawerStatusDot");
    if (stateDot) stateDot.setAttribute("data-state", state);
    if (drawerStatusDot) drawerStatusDot.setAttribute("data-state", state);
  }

  function cancelWarmup() {
    if (_warmupTimer) {
      clearTimeout(_warmupTimer);
      _warmupTimer = null;
    }
  }

  initPushToTalk({
    onStart: () => {
      stopSpeaking(); // barge-in: PTT cancels any ongoing TTS
      cancelWarmup();
      // Warm-up window: amber pulsing dot, no sound, recognition starting
      // in the background. Tells the visitor "wait for the red".
      setDotOnly("loading");
      setModelLabel("listening in a sec…");

      _warmupTimer = setTimeout(() => {
        _warmupTimer = null;
        clearModelLabel();
        setState("recording"); // red dot, record sound, "recording 30s"
      }, WARMUP_MS);
    },
    onTranscript: (transcript) => {
      cancelWarmup();
      clearModelLabel();
      setState("transcribing");
      sendText(transcript);
    },
    onEnd: () => {
      cancelWarmup();
      clearModelLabel();
      setTimeout(() => {
        if (typeof window !== "undefined" &&
            (window.currentState === "recording" || window.currentState === "loading")) {
          setState("ready");
        }
      }, 80);
    },
    onError: () => {
      cancelWarmup();
      clearModelLabel();
      setState("ready");
    },
  });

  // Wire the stop-audio buttons that the lifted shell already has.
  const canvasStop = document.getElementById("canvasStopBtn");
  const drawerStop = document.getElementById("drawerStopLink");
  const stopAll = () => {
    stopSpeaking();
    stopRecognition();
    setState("ready");
  };
  if (canvasStop) canvasStop.addEventListener("click", stopAll);
  if (drawerStop) drawerStop.addEventListener("click", (e) => { e.preventDefault(); stopAll(); });

  // Restore the canonical instruction text (replaced by the unlock button
  // when the gate was active; safe to set unconditionally here).
  const instructions = document.querySelector(".canvas__instructions");
  if (instructions) {
    instructions.textContent = "Hold SPACE to talk · or type in the drawer";
  }
}

// Console handle for inspection. Type `SpectraDemo.systemPrompt()` in DevTools
// to see exactly what Qwen is being steered with.
if (typeof window !== "undefined") {
  window.SpectraDemo = {
    systemPrompt: buildSystemPrompt,
    buildMessages: buildMessages,
    detectIntent: detectIntent,
    scoreIntents: (text) => scoreIntents(normalize(text)),
    substrate: () => substrate,
    sendText: sendText,
    settings: settingsState,
    pirateIntensity: pirateIntensity,
    // MCP-shaped tool layer — inspect + drive it from the console:
    //   SpectraDemo.listTools()            see the registry
    //   SpectraDemo.route("what's hot")    see which tool a message maps to
    //   await SpectraDemo.callTool("status_on", { name: "garden" })
    listTools: listTools,
    route: routeToTool,
    callTool: (name, args) => callTool(name, args, {}),
    // Layer 3 — watch the model pick + fill a tool (needs a loaded model):
    //   await SpectraDemo.modelConverse("is the garden thing close to done?")
    modelConverse: modelConverse,
    parseToolCall: parseToolCall,
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}
