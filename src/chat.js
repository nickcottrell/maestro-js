// chat.js — chat sidebar behavior, slider dispatch, model + fallback orchestration.
// OWNER: Ninja B. Only manipulates DOM inside [data-cue-surface="chat"].
//
// Responsibilities:
// - Mount cue-vox greeting as first message
// - Wire pirate slider (via pirate-slider.js)
// - Pirate-modulate every assistant reply (intensity from slider token's currentTemp)
// - Field round-trip: ask for project name once, mint a thermal token, dispatch cue:field-round-trip
// - 3-cap compute guard (5 min session / 10 user msgs / 200 calls/day)
// - Live model via webllm-loader.js with graceful scripted fallback
// - "pretending" state declared visibly in [data-cue-slot="model-state"]

import { createToken, getToken, heatToken, listTokens } from "./tokens.js";
import { mountPirateSlider } from "./pirate-slider.js";
import {
  loadModel,
  mountModelPicker,
  getPreferredVariant,
  MODEL_VARIANTS
} from "./webllm-loader.js";

// ----- caps -----
const SESSION_MS = 5 * 60 * 1000;
const SESSION_MSG_CAP = 10;
const DAILY_CAP_DEFAULT = 200;
const DAILY_KEY_PREFIX = "spectra-demo:daily-calls:";

// ----- state (instance-scoped) -----
const state = {
  surface: null,
  messageList: null,
  modelStateSlot: null,
  inputForm: null,
  textInput: null,
  fallback: null,
  substrate: null,
  modelHandle: null,
  modelLoading: false,
  modelFailed: false,
  // demo flow state
  sessionStartedAt: null,
  userMessageCount: 0,
  awaitingProjectName: false,
  projectNameAsked: false,
  projectNameCaptured: false,
  // mode flags — once tripped, stay tripped (per session/day)
  capTripped: null // null | "session_reset" | "session_cap" | "daily_cap" | "model_unavailable"
};

// ============== entry ==============
document.addEventListener("DOMContentLoaded", init);

async function init() {
  state.surface = document.querySelector('[data-cue-surface="chat"]');
  if (!state.surface) return;

  state.messageList = state.surface.querySelector('[data-cue-slot="message-list"]');
  state.modelStateSlot = state.surface.querySelector('[data-cue-slot="model-state"]');
  state.inputForm = state.surface.querySelector('[data-cue-slot="text-input"]');
  state.textInput = state.inputForm?.querySelector('input[name="message"]');

  // Load corpora in parallel. Substrate is read-only for us.
  const [fallback, substrate] = await Promise.all([
    fetch("src/scripted-fallback.json").then(r => r.json()).catch(() => null),
    fetch("src/substrate.json").then(r => r.json()).catch(() => null)
  ]);
  state.fallback = fallback;
  state.substrate = substrate;

  // Slider mount happens here — synchronous write on input, owns slider:pirate token.
  mountPirateSlider(state.surface);

  // Model picker + state line.
  setModelState("loading…");
  mountModelPicker(state.modelStateSlot, onModelVariantChange);

  // Greeting beat. The onboarding IS the first conversation.
  mountGreeting();

  // Wire input.
  state.inputForm?.addEventListener("submit", onSubmit);

  // Try to bring up the preferred model. Failure is fine — we go scripted.
  bootModel(getPreferredVariant());
}

// ============== greeting ==============
function mountGreeting() {
  const greet = state.fallback?.greeting || "Hi, I'm cue-vox.";
  appendMessage("assistant", greet, { modulate: false });
  for (const line of state.fallback?.onboarding_lines || []) {
    appendMessage("assistant", line, { modulate: false });
  }
}

// ============== model lifecycle ==============
async function bootModel(variant) {
  if (state.modelLoading) return;
  state.modelLoading = true;
  state.modelFailed = false;
  const spec = MODEL_VARIANTS[variant];
  setModelState("loading " + (spec?.label || variant) + "…");

  try {
    const handle = await loadModel(variant, ({ pct, mb_loaded, mb_total }) => {
      if (pct == null) return;
      setModelState("loading " + (spec?.label || variant) + " — " + pct + "% (" + mb_loaded + "/" + mb_total + " MB)");
    });
    state.modelHandle = handle;
    state.modelFailed = false;
    setModelState("ready: " + handle.spec.label);
  } catch (err) {
    state.modelHandle = null;
    state.modelFailed = true;
    state.capTripped = state.capTripped || "model_unavailable";
    console.warn("[chat] model load failed:", err);
    setModelState(state.fallback?.cap_messages?.model_unavailable || "scripted mode — model is pretending");
  } finally {
    state.modelLoading = false;
  }
}

function onModelVariantChange(variant) {
  // Variant switch always retriggers a fresh download.
  state.modelHandle = null;
  state.modelFailed = false;
  state.capTripped = state.capTripped === "model_unavailable" ? null : state.capTripped;
  bootModel(variant);
}

// ============== input handling ==============
async function onSubmit(ev) {
  ev.preventDefault();
  const text = (state.textInput?.value || "").trim();
  if (!text) return;
  state.textInput.value = "";

  appendMessage("user", text, { modulate: false });
  state.userMessageCount += 1;

  // Start session timer on first user message.
  if (state.sessionStartedAt == null) {
    state.sessionStartedAt = Date.now();
    setTimeout(checkSessionTimer, SESSION_MS + 100);
  }

  // ----- 3-cap evaluation -----
  if (state.userMessageCount > SESSION_MSG_CAP) {
    state.capTripped = state.capTripped || "session_cap";
    setModelState(state.fallback?.cap_messages?.session_cap || "scripted mode — session cap reached");
  }
  if (consumeDailyCall() === false) {
    state.capTripped = state.capTripped || "daily_cap";
    setModelState(state.fallback?.cap_messages?.daily_cap || "scripted mode — daily ceiling hit");
  }

  // ----- field round-trip beat -----
  // If the previous assistant message was the project-name prompt, treat
  // this turn as the field answer.
  if (state.awaitingProjectName) {
    state.awaitingProjectName = false;
    state.projectNameCaptured = true;
    captureProjectName(text);
    return;
  }

  // After the second user message, prompt for the project name (once).
  if (!state.projectNameAsked && state.userMessageCount >= 2) {
    state.projectNameAsked = true;
    state.awaitingProjectName = true;
    const prompt = state.fallback?.field_round_trip?.prompt
      || "What's the project name you'd like to drop onto the pipeline?";
    // Reply to the user's current turn first, THEN ask the prompt.
    await respond(text);
    appendMessage("assistant", prompt, { modulate: true });
    return;
  }

  await respond(text);
}

async function respond(userText) {
  let reply;

  const scripted = shouldUseScripted();
  if (scripted) {
    reply = scriptedReply(userText);
  } else {
    try {
      reply = await liveReply(userText);
    } catch (err) {
      console.warn("[chat] live reply failed, falling back:", err);
      state.capTripped = state.capTripped || "model_unavailable";
      setModelState(state.fallback?.cap_messages?.model_unavailable || "scripted mode — model is pretending");
      reply = scriptedReply(userText);
    }
  }

  if (scripted || state.capTripped) {
    const prefix = state.fallback?.pretending_prefix || "";
    reply = prefix + reply;
  }

  appendMessage("assistant", reply, { modulate: true });
}

function shouldUseScripted() {
  return !!state.capTripped || !state.modelHandle || state.modelFailed;
}

// ============== field round-trip ==============
function captureProjectName(name) {
  const hex = hexForName(name);
  const token = createToken({
    label: "field:project-name",
    value: { name, hex },
    tags: ["field", "project-name", "field-round-trip"],
    baseTemp: 90,
    halfLifeMinutes: 15
  });

  // Fire the contract event so the pipeline (Ninja C) can surface it.
  document.dispatchEvent(new CustomEvent("cue:field-round-trip", {
    detail: { name, hex, tokenId: token.id }
  }));

  const ack = (state.fallback?.field_round_trip?.ack_template
    || "Got it — \"{{name}}\". Token minted at {{hex}}, pushing to the pipeline.")
    .replace("{{name}}", name)
    .replace("{{hex}}", hex);

  appendMessage("assistant", ack, { modulate: true });
}

// Deterministic hex from a string — small hash → VRGB-style hue.
function hexForName(name) {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = ((h << 5) - h + name.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(h) % 360;
  return hslToHex(hue, 65, 55);
}

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const c = l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return "#" + f(0) + f(8) + f(4);
}

// ============== caps ==============
function checkSessionTimer() {
  if (state.sessionStartedAt == null) return;
  const elapsed = Date.now() - state.sessionStartedAt;
  if (elapsed < SESSION_MS) return;
  // Reset state visibly. We do NOT wipe message history — only the timer/counters.
  state.sessionStartedAt = null;
  state.userMessageCount = 0;
  state.awaitingProjectName = false;
  state.projectNameAsked = false;
  state.projectNameCaptured = false;
  state.capTripped = state.capTripped === "session_cap" ? null : state.capTripped;
  const msg = state.fallback?.cap_messages?.session_reset || "Session timer reset.";
  appendMessage("assistant", msg, { modulate: false });
  if (!state.capTripped) setModelState(state.modelHandle ? "ready: " + state.modelHandle.spec.label : "scripted");
}

function consumeDailyCall() {
  const today = new Date().toISOString().slice(0, 10);
  const key = DAILY_KEY_PREFIX + today;
  let n = 0;
  try { n = parseInt(localStorage.getItem(key) || "0", 10) || 0; } catch { /* private mode */ }
  if (n >= DAILY_CAP_DEFAULT) return false;
  try { localStorage.setItem(key, String(n + 1)); } catch { /* private mode */ }
  return true;
}

// ============== live + scripted replies ==============
async function liveReply(userText) {
  if (!state.modelHandle) throw new Error("no model");
  // Pass a tiny system shape so the model knows it's a chassis-aware chat layer.
  const sys = "You are cue-vox, the chat surface of a small thermal-token chassis. "
    + "Keep replies under 60 words. Reference the user's pipeline when natural.";
  const messages = [
    { role: "system", content: sys },
    { role: "user", content: userText }
  ];
  return await state.modelHandle.chat(messages);
}

function scriptedReply(userText) {
  const q = userText.toLowerCase();
  const r = state.fallback?.responses || {};
  let template = r.unknown || "(no response)";

  if (/help|what can you do|commands/.test(q)) template = r.help;
  else if (/hot|warm|burning/.test(q)) template = r.whats_hot;
  else if (/drift|cool|cold|falling/.test(q)) template = r.whats_drifting;
  else if (/push|focus|work on|priorit/.test(q)) template = r.what_should_i_push_on;
  else if (/today|now|currently/.test(q)) template = r.today_summary;
  else if (/track|project/.test(q)) template = r.tracks_list;
  else if (/routine/.test(q)) template = r.routines_summary;
  else if (/horizon|upcoming|later/.test(q)) template = r.horizon;

  return fillTemplate(template);
}

// Substrate-aware slot filling. Uses substrate.json read at boot; if the
// substrate hasn't been populated yet (Ninja C work in flight) we degrade
// gracefully to placeholder text rather than leak {{slot}} into prose.
function fillTemplate(t) {
  if (!t) return "";
  const s = state.substrate || {};
  const tracks = Array.isArray(s.active_tracks) ? s.active_tracks : [];
  const routines = Array.isArray(s.routines) ? s.routines : [];
  const horizon = Array.isArray(s.horizon) ? s.horizon : [];
  const bands = s.bands || {};

  // Hottest track by today's heat value.
  const hottest = tracks.slice().sort((a, b) => todayHeat(b) - todayHeat(a))[0];
  // Drifting track: largest recent decline in heat histogram.
  const drifting = tracks.slice().sort((a, b) => heatDecline(b) - heatDecline(a))[0];

  const slots = {
    "{{today_label}}": s.today?.label || "today",
    "{{ambient_line}}": s.ambient_line || "the chassis is quiet.",
    "{{weather_desc}}": s.today?.weather?.desc || "—",
    "{{weather_high}}": s.today?.weather?.high_f != null ? (s.today.weather.high_f + "°") : "—",
    "{{hottest_track_name}}": hottest?.name || "(no tracks yet)",
    "{{hottest_track_completion}}": hottest?.completion != null ? String(hottest.completion) : "—",
    "{{drifting_track_name}}": drifting?.name || "(no drift detected)",
    "{{this_week_count}}": String((bands.this_week || []).length),
    "{{tracks_list}}": tracks.length ? tracks.map(x => x.name).join(", ") : "(none populated)",
    "{{routines_summary}}": routines.length ? routines.map(x => x.name + " — " + (x.today_state || "—")).join("; ") : "(none populated)",
    "{{horizon_summary}}": horizon.length ? horizon.map(x => x.title).join("; ") : "(empty)"
  };

  let out = t;
  for (const k of Object.keys(slots)) out = out.split(k).join(slots[k]);
  return out;
}

function todayHeat(track) {
  const hist = track?.heat_histogram || [];
  const today = hist.find(h => h.is_today);
  return today?.heat ?? 0;
}

function heatDecline(track) {
  const hist = track?.heat_histogram || [];
  if (hist.length < 2) return 0;
  return Math.max(0, hist[hist.length - 2].heat - hist[hist.length - 1].heat);
}

// ============== pirate modulation ==============
function pirateIntensity() {
  // Read slider:pirate token. currentTemp / baseTemp = how recently the user moved it,
  // multiplied by position/100 = how hard they pushed it. Both factors matter.
  const t = getToken("slider:pirate");
  if (!t) return 0;
  const tempRatio = Math.max(0, Math.min(1, t.currentTemp / (t.baseTemp || 1)));
  const position = t.value?.position ?? 0;
  return tempRatio * (position / 100);
}

function piratify(text, intensity) {
  if (intensity <= 0) return text;
  const pm = state.fallback?.pirate_modulation;
  if (!pm) return text;
  const lex = pm.lexicon || {};
  const lowT = pm.low_threshold ?? 25;
  const midT = pm.mid_threshold ?? 55;
  const pct = Math.round(intensity * 100);

  // Word-level substitution. Probability scales with intensity.
  const tokens = text.split(/(\s+)/); // keep whitespace
  const subbed = tokens.map(tok => {
    if (!/\w/.test(tok)) return tok;
    const stripped = tok.replace(/[^\w']/g, "").toLowerCase();
    const punct = tok.slice(stripped.length); // crude trailing punct catcher; fine for demo
    if (!lex[stripped]) return tok;
    // gate by intensity: low intensity substitutes ~30% of matched words, full intensity ~100%.
    if (Math.random() > Math.max(0.15, intensity)) return tok;
    return preserveCase(tok, lex[stripped]) + (punct.match(/[.,!?;:]$/) ? punct.match(/[.,!?;:]$/)[0] : "");
  }).join("");

  // Optional interjection prefix scales with intensity band.
  let pool = pm.interjections_low;
  if (pct >= midT) pool = pm.interjections_high;
  else if (pct >= lowT) pool = pm.interjections_mid;
  if (pool && pool.length) {
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) return pick + " " + subbed;
  }
  return subbed;
}

function preserveCase(src, repl) {
  if (!src) return repl;
  if (src[0] === src[0].toUpperCase() && src[0] !== src[0].toLowerCase()) {
    return repl[0].toUpperCase() + repl.slice(1);
  }
  return repl;
}

// ============== DOM helpers ==============
function appendMessage(role, body, { modulate = false } = {}) {
  if (!state.messageList) return;
  let text = body || "";
  if (modulate && role === "assistant") {
    const intensity = pirateIntensity();
    if (intensity > 0) text = piratify(text, intensity);
  }
  const li = document.createElement("li");
  li.dataset.role = role;
  li.className = "chat-msg chat-msg--" + role;
  li.textContent = text;
  state.messageList.appendChild(li);
  // Auto-scroll.
  state.messageList.scrollTop = state.messageList.scrollHeight;
  return li;
}

function setModelState(text) {
  if (!state.modelStateSlot) return;
  // The picker (a child <span class="model-picker">) lives alongside. Find or
  // create a separate status text node so we don't blow the picker away.
  let status = state.modelStateSlot.querySelector('[data-cue-status="model"]');
  if (!status) {
    status = document.createElement("span");
    status.dataset.cueStatus = "model";
    status.className = "model-status";
    state.modelStateSlot.insertBefore(status, state.modelStateSlot.firstChild);
  }
  status.textContent = text;
}

// Expose listTokens hint for any other surface that wants visibility (read-only path).
// Not part of the frozen API — just convenience.
export const __debug = { listTokens, heatToken };
