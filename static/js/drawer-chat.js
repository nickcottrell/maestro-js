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

import { make as makeLog } from "./log.js";
const log = makeLog("drawer");

const FALLBACK_PATH = "./data/scripted-fallback.json";
const SUBSTRATE_PATH = "./data/substrate.json";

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

// Detect intent via EXACT phrase match against fallback.intent_routes.
// Special case: "status on <name>" — parameterized, returns the captured name.
// Returns { intent: "...", arg?: "..." } or { intent: "unknown" }.
function detectIntent(text) {
  if (!fallback) return { intent: "unknown" };
  const norm = normalize(text);

  // Parameterized: status on <name>
  const statusMatch = norm.match(/^status on (.+)$/);
  if (statusMatch) {
    return { intent: "status_on", arg: statusMatch[1].trim() };
  }

  const routes = fallback.intent_routes || fallback.intents || {};
  for (const intent in routes) {
    const phrases = routes[intent] || [];
    for (const p of phrases) {
      if (norm === normalize(p)) return { intent: intent };
    }
  }
  return { intent: "unknown" };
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

function findProjectByName(name) {
  const projects = (substrate && substrate.projects) || [];
  const norm = normalize(name);
  for (const p of projects) {
    if (normalize(p.name) === norm) return p;
    if (normalize(p.tag || "") === norm) return p;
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

// Substrate-grounded reply: the chassis IS reading the substrate, no "pretending"
// prefix. Returns null if the intent didn't match anything we know how to answer.
function intentReply(text) {
  if (!fallback) return null;
  const { intent, arg } = detectIntent(text);
  if (intent === "unknown") return null;

  log.beat("intent matched · " + intent + (arg ? " · arg=\"" + arg + "\"" : ""));

  // Parameterized: status on <name>
  if (intent === "status_on") {
    const project = findProjectByName(arg);
    if (!project) {
      const tmpl = (fallback.responses || {}).status_on_unknown || "Unknown track '{{name}}'.";
      return fillSlots(tmpl, { name: arg });
    }
    const note = latestNoteFor(project);
    const body =
      project.name + " · " + (project.completion || 0) + "% complete · " +
      "today's heat " + Math.round(todayHeatFor(project)) + " · " +
      "week heat " + Math.round(weekHeatFor(project)) +
      (note ? " · latest note: \"" + note.body + "\"" : " · no notes yet");
    return body;
  }

  const template = (fallback.responses || {})[intent];
  if (!template) return null;
  return fillSlots(template);
}

// Scripted fallback for UNKNOWN intent when no model is available.
// Honest with the "pretending to do this now —" prefix because we have
// nothing substrate-grounded to say.
function scriptedReply(text) {
  if (!fallback) return "(scripted fallback unavailable)";
  const template = (fallback.responses && fallback.responses.unknown) || "";
  const prefix = fallback.pretending_prefix || "";
  return prefix + fillSlots(template);
}

// ---------- pirate modulation ----------

function pirateIntensity() {
  const t = getToken("ctx_slider_pirate");
  if (!t || t.current_temperature <= 0) return 0;
  // Intensity scales with the slider's heat relative to its base.
  if (!t.base_temp) return 0;
  return Math.max(0, Math.min(1, t.current_temperature / t.base_temp));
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

// ---------- send pipeline ----------

async function generateReply(userText) {
  // 1. Onboarding state machine takes priority.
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

  // 2. Substrate-grounded intent FIRST (exact-match commands). The chassis
  // reads the substrate directly — no model involved, no "pretending" prefix.
  // This is the load-bearing dispatch: visitors see the chassis answer from
  // real data instead of fabricating with a small model.
  const grounded = intentReply(userText);
  if (grounded != null) return grounded;

  // 3. Freeform → live model if we have one.
  if (modelHandle && !modelHandle.scriptedOnly) {
    try {
      const prompt = buildPrompt(userText);
      const reply = await modelHandle.generate(prompt);
      if (reply && reply.trim()) return reply.trim();
    } catch (e) {
      log.warn("live model failed, falling through to scripted", e);
    }
  }

  // 4. No model available → scripted "unknown" fallback (with pretending prefix).
  return scriptedReply(userText);
}

function buildPrompt(userText) {
  // Lightweight grounding — give the model the substrate context it needs
  // without dumping the whole JSON.
  const grounding =
    "You are cue-vox, a calm assistant for a personal-ops chassis. " +
    "Today is " + (substrate ? (substrate.today_label || substrate.today) : "today") + ". " +
    "Active tracks: " + substrateSlot("active_projects") + ". " +
    "Reply in 1–3 short sentences.";
  return grounding + "\n\nUser: " + userText + "\nAssistant:";
}

async function handleSend() {
  const dom = findDOM();
  if (!dom.input) return;
  const text = dom.input.value.trim();
  if (!text) return;
  dom.input.value = "";

  const mode = modelHandle && !modelHandle.scriptedOnly ? "live" : "scripted";
  log.group("user message · " + text.length + " chars · mode=" + mode);
  log.info("text: " + (text.length > 80 ? text.slice(0, 77) + "…" : text));

  appendCard("user", text);

  // Heat the slider read so the next reply reflects current intensity.
  heatToken("ctx_slider_pirate", "token_read");

  let reply = await generateReply(text);
  const intensity = pirateIntensity();
  if (intensity > 0) {
    log.info("pirate modulation · intensity=" + intensity.toFixed(2));
    reply = applyPirateModulation(reply, intensity);
  }
  appendCard("assistant", reply);
  log.info("reply rendered · " + reply.length + " chars");
  log.groupEnd();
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

function runOnboarding() {
  if (!fallback) return;
  const greeting = fallback.greeting || "Hi, I'm cue-vox.";
  appendCard("assistant", greeting);
  const lines = fallback.onboarding_lines || [];
  let delay = ONBOARDING_DELAY_MS;
  lines.forEach((line) => {
    setTimeout(() => appendCard("assistant", line), delay);
    delay += ONBOARDING_DELAY_MS;
  });

  // After the canned lines, ask for a project name.
  if (fallback.field_round_trip && fallback.field_round_trip.prompt) {
    setTimeout(() => {
      appendCard("assistant", fallback.field_round_trip.prompt);
      onboardingPhase = "awaiting_project_name";
    }, delay + 100);
  } else {
    onboardingPhase = "done";
  }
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
  log.info("fixtures loaded · scripted-fallback + substrate ("
    + (substrate ? (substrate.projects ? substrate.projects.length : 0) : "?")
    + " projects, "
    + (substrate ? (substrate.routines ? substrate.routines.length : 0) : "?")
    + " routines)");

  if (!wireDrawer()) return; // shell not lifted yet; we're done

  wireSlider();
  log.info("slider listener attached · data-cue-slider + cue:slider-input event");

  // Mount a dedicated model-status line. We can't use #drawerStatusText —
  // the lifted app.js owns that for its idle counter and overwrites it
  // every tick.
  const drawerStatusRow = document.querySelector("#drawer .drawer-status")
    || document.getElementById("drawer");
  let statusEl = document.getElementById("modelStatus");
  if (!statusEl && drawerStatusRow) {
    statusEl = document.createElement("div");
    statusEl.id = "modelStatus";
    statusEl.className = "model-status";
    statusEl.style.cssText = "font-size: 0.85em; opacity: 0.7; padding: 0.25em 0.5em;";
    drawerStatusRow.insertAdjacentElement("afterend", statusEl);
  }
  const setStatus = (label) => { if (statusEl) statusEl.textContent = label; };
  setStatus("loading model…");

  loadModel(rememberedVariant(), (p) => {
    if (p && typeof p.progress === "number") {
      setStatus("loading model… " + Math.round(p.progress * 100) + "%");
    } else if (p && p.text) {
      setStatus(p.text);
    }
  })
    .then((handle) => {
      modelHandle = handle;
      const ready = handle && handle.scriptedOnly ? "scripted mode" : "ready";
      setStatus(ready);
      log.beat("model handle bound · " + ready);
    })
    .catch((e) => {
      log.error("initial model load threw", e);
      modelHandle = { scriptedOnly: true, generate: async () => "" };
      setStatus("scripted mode");
    });

  // Greeting + onboarding fires immediately so the demo opens with motion.
  runOnboarding();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}
