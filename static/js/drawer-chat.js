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
  listTokens,
  pushBuffer,
} from "./tokens.js";

import {
  loadModel,
  loadInstance,
  mountModelPicker,
  rememberedVariant,
} from "./webllm-loader.js";

import { ServiceStreams } from "./dual-runtime.js";

// The staged infer/ pipeline — the new reply path. The single engine holds both
// Qwens; pipeline.run does ingress → flux → realtime/tool → egress. This
// replaces the old loadModel/modelHandle/ServiceStreams converse tangle.
import * as inferEngine from "./infer/engine.js?v=v0.6.56";
import * as pipeline from "./infer/pipeline.js?v=v0.6.56";
import * as inferDB from "./infer/db.js";
import * as inferEmbed from "./infer/embed.js";
import * as inferResolve from "./infer/resolve.js";
import * as inferFlux from "./infer/flux.js";
import * as inferCodec from "./infer/codec.js";
import * as inferPolicies from "./infer/policies.js";
import * as inferSummary from "./infer/summary.js?v=v0.6.56";

// Continuity: the subject of the last self-contained chat turn. Follow-ups with
// a pronoun resolve against it ("is it reversible?" + "entropy"). Stays stable
// across a thread of follow-ups; resets when a new self-contained turn arrives.
let lastTopic = null;

// The previous user message (for reflex repeat-detection) and the kind of the
// reply generateReply just produced ("chat" | "tool" | "system"), read by the
// persona pass to decide whether the house voice is welcome on this turn.
let lastUserText = null;
let replyMeta = { kind: "chat", tool: null };
// The non-verbal layer: per-reply metadata shown small + shorthand, NEVER spoken.
// Each reply path fills it (paired: model/tools · local: via/route/rating/tags).
// metaMode switches what shows: "both" (default) | "verbal" | "meta".
let lastReplyMeta = null;
let metaMode = "both";

// ---------- SNR: one honest rank per reply, one hex, one source ----------
// Every reply carries a Signal-to-Noise RANK derived from the model/engine tier
// that actually produced it — NOT theater, a real ladder: scripted floor <
// local 0.5B fast lane < local 1.5B realtime < paired (Claude / the big model).
// snrForReply reads lastReplyMeta (the per-path trace) and returns 0..1.
// snrHex maps that single rank through ONE documented ramp to a hex. Both the
// post-meta swatch, the user-bubble .snr-dot, and the cue-stream card's
// root_color draw from this same value — look identical because they ARE one source.
function snrForReply(meta) {
  if (!meta) return 0.15;                 // scripted / no-meta floor — lowest signal
  if (meta.kind === "paired") return 0.95; // paired big model (Claude) — highest signal
  if (meta.kind === "local") {
    if (meta.via === "fallback" || meta.via === "smalltalk") return 0.35; // classifier floor
    if (meta.route === "realtime") return 0.80; // local 1.5B grounded answer
    if (meta.route === "tool") return 0.70;     // grounded tool result
    return 0.55;                                // local 0.5B fast lane
  }
  return 0.25;
}
// ONE ramp, documented: SNR rises → the hue (teal, the house signal colour) gains
// saturation and lightness. Low SNR = dim + desaturated (noise); high SNR = bright +
// clear (signal). Fixed hue 168° keeps the family coherent (e.g. ~#3fb9a2 near the top).
function snrHex(snr) {
  const s = Math.max(0, Math.min(1, snr));
  const hue = 168;
  const sat = 0.18 + 0.52 * s;            // 18%..70%
  const light = 0.30 + 0.28 * s;          // 30%..58%
  return snrHslToHex(hue, sat, light);
}
// named snrHslToHex (not hslToHex): this takes s/l as 0..1 fractions, while the
// pre-existing hslToHex (~line 1342) takes 0..100 percentages. TWO top-level
// functions with the same name is a FATAL module-parse error — it broke
// drawer-chat.js entirely on prod across v0.10.0–v0.10.2. Keep the names distinct.
function snrHslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const to = (v) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return "#" + to(r) + to(g) + to(b);
}
// Resolve the single snr hex for the reply just produced. If the substrate-stub
// already handed us a hex (data.snr_hex), that IS the value — we never compute a
// second, competing one. Otherwise derive it from the reply's tier. The result is
// cached on lastReplyMeta.snrHex so meta-render + user-dot + cue-card all read it.
function resolveSnrHex(meta, substrateHex) {
  const hex = substrateHex || snrHex(snrForReply(meta));
  if (meta) meta.snrHex = hex;
  return hex;
}

import {
  initTTS,
  speak as ttsSpeak,
  stopSpeaking,
  isTTSEnabled,
  initPushToTalk,
  stopRecognition,
} from "./voice.js?v=v0.6.37";

import { pickVaried, timeOfDay, compose } from "./phrasing.js?v=v0.6.15";

import { defineTool, listTools, hasTool, callTool, validate } from "./tools.js?v=v0.6.15";

import * as persona from "./persona.js?v=v0.6.15";
import * as reflex from "./reflex.js?v=v0.6.15";
import * as inquiry from "./inquiry.js?v=v0.6.15";

import { make as makeLog } from "./log.js";
const log = makeLog("drawer");

// Iteration build stamp. The version derives from MAESTRO_JS.version (the one
// source of truth set inline in index.html) so the two can NEVER drift; the
// suffix names the current line of work. If the console badge doesn't show the
// current version, you're on stale code (hard-reload or open a fresh tab).
const VERSION = (typeof window !== "undefined" && window.MAESTRO_JS && window.MAESTRO_JS.version) || "dev";
const BUILD = VERSION + " · persona-1 · listen-and-discuss";

const FALLBACK_PATH = "./data/scripted-fallback.json?v=v0.10.0";

// Line One's contact channels. Single source of truth — the system prompt and
// the deterministic schedule/contact tools read these. (The tools' user-facing
// copy lives in scripted-fallback.json → responses.schedule / responses.contact;
// keep them in sync.) Email is intentionally NOT published.
const CALENDLY_URL = "https://calendly.com/nick-a-cottrell/talk-it-through-on-zoom";
const LINKEDIN_URL = "https://www.linkedin.com/in/nickcottrell/";
const PHONE_NUMBER = "(949) 228-9442";
const SUBSTRATE_PATH = "./data/substrate.json?v=v0.6.15";
const DEMO_PATH = "./data/demo.json?v=v0.6.15";

console.log("%c drawer-chat " + BUILD + " ", "background:#7d2fb4;color:#fff;font-weight:700;padding:3px 8px;border-radius:4px");
log.boot("module loaded · BUILD " + BUILD);

// ---------- Inference panel feed (new pipeline → runtime-lab repo / Monitor) ----------
// The panel is a pure monitor; the chat is the source of truth. We push a few
// message kinds over a BroadcastChannel (same-origin, works across the popped
// panel window): per-reply "served" events, per-paired-turn "paired" events,
// and a periodic "snapshot" of the Virtual DB + counters. The panel renders
// whatever arrives. This NEVER touches the reply path — broadcasting failures
// are swallowed.
const PANEL_CHANNEL_BASE = "maestro-inference";
let panelBus = null;            // (re)opened by openPanelBus — keyed by the session hex when paired
let panelChannelName = "";
let _sessionHex = "";           // the live pairing-session fingerprint (its own color + the channel key)
const panelMetrics = { queries: 0, db: 0, fresh: 0, tool: 0, paired: 0 };

function panelEmit(msg) { if (panelBus) { try { panelBus.postMessage(msg); } catch (e) { /* closed */ } } }

// The panel channel is KEYED BY THE SESSION HEX when paired, so a window on one
// paired session physically cannot hear another session's traffic — the lock is
// the namespace, not just a compared field. The hex is the broker's rotating
// fingerprint (GET /health); unpaired/unreachable falls back to the base name so
// the public no-broker demo still works. Reopened whenever the hex rotates.
function onPanelBusMessage(e) {
  const m = e.data || {};
  if (m.kind === "panel-hello") panelSnapshot();
  else if (m.kind === "run-suite") runSuite();
}

function openPanelBus(name) {
  if (typeof BroadcastChannel === "undefined" || name === panelChannelName) return;
  try { if (panelBus) panelBus.close(); } catch (e) { /* already closed */ }
  panelBus = new BroadcastChannel(name);
  panelBus.onmessage = onPanelBusMessage;
  panelChannelName = name;
  log.info("panel channel · " + name);
}

// Resolve the session hex from the broker, (re)key the channel to it, and repaint
// the swatch. Only a PAIRED window joins the hex channel; unpaired stays on base
// (and never pokes localhost, so the public demo is quiet). Best-effort: any
// failure keeps the base channel + clears the hex.
async function syncSessionChannel() {
  let hex = "";
  if (cuevaultCap()) {
    try {
      const r = await fetch(cuevaultBroker() + "/health", { cache: "no-store" });
      const b = await r.json();
      if (b && b.slot_armed && b.session) hex = String(b.session);
    } catch (e) { /* broker unreachable → base channel */ }
  }
  _sessionHex = hex;
  openPanelBus(hex ? PANEL_CHANNEL_BASE + ":" + hex : PANEL_CHANNEL_BASE);
  if (typeof cuevaultRenderPills === "function") cuevaultRenderPills();
}

// Bootstrap the channel at MODULE LOAD — NOT behind engine-load — so the reverse
// channel (Monitor's Run Test) and paired-turn feed work even while the model is
// still downloading or has degraded to scripted. Reopens on the 10s rotation poll.
openPanelBus(PANEL_CHANNEL_BASE);
syncSessionChannel();
setInterval(syncSessionChannel, 10000);

function panelSnapshot() {
  panelEmit({ kind: "snapshot", db: inferDB.snapshot(), metrics: Object.assign({}, panelMetrics), engine: inferEngine.isReady(), embed: inferEmbed.status(), steer: inferEmbed.steerReady(), pairing: { paired: !!cuevaultCap(), broker: cuevaultBroker() } });
}

// Record one reply's outcome + push it to the panel.
function panelServed(res) {
  const d = res.decision || {};
  panelMetrics.queries++;
  if (res.source === "db") panelMetrics.db++;
  else if (res.source === "tool") panelMetrics.tool++;
  else panelMetrics.fresh++;
  panelEmit({
    kind: "served",
    source: res.source, hit: !!res.hit,
    canonical: d.canonical || "", route: d.route || "", rating: d.rating, tags: d.tags || [],
    via: d.via || "", steer: d.steer || null, steerNear: d.steerNear || null,
    resolved: res.resolved || null,
    spectral: d.spectral || null,
    risk: d.risk || null,
    hits: (res.hits || []).map((h) => ({ canonical: h.record.canonical, why: h.why, score: h.score })),
  });
  panelSnapshot();
}

// A paired turn bypasses the local infer pipeline entirely — it goes straight
// to the local model via /api/infer, so it never reaches panelServed and the
// Monitor would sit frozen while paired. Emit a distinct "paired" event (its
// own counter, kept OUT of the db/fresh/tool triple so those rates stay honest
// about the LOCAL pipeline) plus a refreshed snapshot so the paired count rides
// along. data = deep_infer's { ok, model, saved, tools_used }.
function panelPaired(prompt, data) {
  const d = data || {};
  panelMetrics.paired++;
  panelEmit({
    kind: "paired",
    prompt: String(prompt || "").slice(0, 160),
    model: d.model || "",
    tools: (d.tools_used || []).map((t) => t && t.name).filter(Boolean),
    saved: d.saved || "",
  });
  panelSnapshot();
}

// ---------- validation suite (panel → chat reverse channel) ----------
// Seven checks, one per subsystem, ordered so state accumulates. Runs each
// through the real pipeline (with continuity), checks the result, and reports
// each step to the panel green/red. The panel's "Run suite" button triggers it
// over the channel — the bidirectional step.
// The suite is Line One's money-paths, ordered to tell the "agents that DO"
// story deterministically. Checks 1–5 assert the ROUTE (set by deterministic
// regex/intent in ingress), so they go green on ANY device — even with the
// model off, before WebGPU loads. The last two exercise the knowledge path and
// the cache; #6 primes the cache so #7 (the same canonical) hits it. Latency is
// captured per check so the panel shows the perf story: tools are instant, the
// model is enrichment.
const SUITE = [
  { q: "hi", label: "greeting · fast path", check: (r) => r.source === "fast" },
  { q: "what's hot right now?", label: "tool · what's hot", check: (r) => r.source === "tool" && r.decision.tool === "whats_hot" },
  { q: "schedule a call", label: "tool · schedule → Calendly", check: (r) => r.source === "tool" && r.decision.tool === "schedule" },
  { q: "how do I reach Nick", label: "tool · contact → LinkedIn/phone", check: (r) => r.source === "tool" && r.decision.tool === "contact" },
  { q: "help", label: "tool · help", check: (r) => r.source === "tool" && r.decision.tool === "help" },
  { q: "what does Nick do?", label: "chat · about Nick (grounded)", check: (r) => r.source !== "tool" && r.source !== "error" },
  { q: "what does Nick do?", label: "cache · repeat hit", check: (r) => r.source === "db" },
];

// LOCAL suite: exercises the in-browser infer pipeline (routes + cache). Runs
// when unpaired. When paired, runSuite dispatches to runPairedSuite instead.
async function runLocalSuite() {
  log.beat("run-suite · LOCAL · " + SUITE.length + " checks");
  panelEmit({ kind: "suite-start", total: SUITE.length, mode: "local" });
  let topic = null, passed = 0;
  for (let i = 0; i < SUITE.length; i++) {
    const c = SUITE[i];
    const r0 = inferResolve.resolve(c.q, topic);
    let res;
    const t0 = (typeof performance !== "undefined") ? performance.now() : Date.now();
    // Race each check against a timeout: a model-dependent check (#6/#7) can hang
    // on the in-browser engine while it is still downloading (or in paired mode,
    // when the local model may never have been loaded). Without this cap the loop
    // stalls and suite-done never fires — the Monitor sits at "running…" forever.
    try {
      res = await Promise.race([
        pipeline.run(r0.text, { tools: pipelineTools(r0.text), regexRoute: routeToTool, systemPreamble: lineOnePreamble() }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("check timed out")), 15000)),
      ]);
    } catch (e) { res = { source: "error", decision: {}, reply: "" }; }
    const ms = Math.round(((typeof performance !== "undefined") ? performance.now() : Date.now()) - t0);
    res.decision = res.decision || {};
    res.resolved = r0.followup ? { from: c.q, to: r0.text } : null;
    if (!r0.followup && (res.decision.via === "0.5b" || res.decision.via === "fallback") && res.decision.canonical) topic = res.decision.canonical;
    let pass = false; try { pass = !!c.check(res); } catch (e) { pass = false; }
    if (pass) passed++;
    console.log("%c[suite] " + (pass ? "✓" : "✗") + " " + c.label + " — \"" + c.q + "\" → " + res.source + " " + ms + "ms",
      "color:" + (pass ? "#2f9e5f" : "#b4452f") + ";font-weight:600");
    panelEmit({ kind: "suite-step", i: i, label: c.label, q: c.q, pass: pass, source: res.source, ms: ms });
    // Feed each check into the Monitor's data exactly like a real turn — counters,
    // routing mix, realtime DB window, and the log all update. Without this the
    // suite runs "off the books" and the data views never see the test traffic.
    panelServed(res);
  }
  panelEmit({ kind: "suite-done", passed: passed, total: SUITE.length, mode: "local" });
  console.log("%c[suite] " + passed + "/" + SUITE.length + " green", "background:" + (passed === SUITE.length ? "#2f9e5f" : "#8a6d00") + ";color:#fff;font-weight:700;padding:2px 6px;border-radius:4px");
  return passed;
}

// PAIRED suite: when a local model is connected, the bench runs against THAT
// model through the broker (deep_infer → /api/infer → cascade + the C2D2 MCP
// shelf), not the in-browser pipeline. Checks are lenient — the paired model is
// a real 14B doing non-deterministic tool-calling, so we assert "answered" and
// "a tool fired", not an exact route. Each check is capped (the card-hosted
// model can take a minute on a cold first reply) so the suite always completes.
const PAIRED_SUITE = [
  { q: "In one short sentence, say hello.", label: "round-trip · model answers", check: (r) => !!(r.ok && r.text) },
  { q: "Use your tools to report the current git branch of this repo.", label: "mcp · a tool fires", check: (r) => (r.tools || []).length > 0 },
  { q: "Use a tool to tell me today's date.", label: "mcp · tool fires again", check: (r) => (r.tools || []).length > 0 },
];

async function runPairedSuite() {
  log.beat("run-suite · PAIRED · " + PAIRED_SUITE.length + " checks");
  panelEmit({ kind: "suite-start", total: PAIRED_SUITE.length, mode: "paired" });
  let passed = 0;
  for (let i = 0; i < PAIRED_SUITE.length; i++) {
    const c = PAIRED_SUITE[i];
    const t0 = (typeof performance !== "undefined") ? performance.now() : Date.now();
    let r = { ok: false, text: "", tools: [], model: "" };
    try {
      const res = await Promise.race([
        callTool("deep_infer", { prompt: c.q }, { userText: c.q }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("paired check timed out")), 120000)),
      ]);
      const d = (res && res.ok && res.result) ? (res.result.data || {}) : {};
      r = { ok: !!(res && res.ok && d.ok), text: (res && res.result && res.result.text) || "",
            tools: (d.tools_used || []).map((t) => t && t.name).filter(Boolean), model: d.model || "" };
    } catch (e) { /* r stays failed */ }
    const ms = Math.round(((typeof performance !== "undefined") ? performance.now() : Date.now()) - t0);
    let pass = false; try { pass = !!c.check(r); } catch (e) { pass = false; }
    if (pass) passed++;
    const source = r.model || "paired";
    console.log("%c[suite·paired] " + (pass ? "✓" : "✗") + " " + c.label + " → " + source + " " + ms + "ms"
      + (r.tools.length ? " ⟨" + r.tools.join(",") + "⟩" : ""), "color:" + (pass ? "#2f9e5f" : "#b4452f") + ";font-weight:600");
    panelEmit({ kind: "suite-step", i: i, label: c.label, q: c.q, pass: pass, source: source, ms: ms });
    // Feed the Monitor's paired log + counter exactly like a real paired turn.
    panelPaired(c.q, { ok: r.ok, model: r.model, saved: null, tools_used: r.tools.map((n) => ({ name: n })) });
  }
  panelEmit({ kind: "suite-done", passed: passed, total: PAIRED_SUITE.length, mode: "paired" });
  log.info("paired suite · " + passed + "/" + PAIRED_SUITE.length);
  return passed;
}

// Dispatcher: paired → bench the connected local model; else the in-browser pipeline.
async function runSuite() {
  return cuevaultCap() ? runPairedSuite() : runLocalSuite();
}
if (typeof window !== "undefined") window.InferSuite = { run: runSuite };

// The panel says hello when it opens (→ snapshot) and can trigger the suite.
// The handler is onPanelBusMessage, (re)attached by openPanelBus on each rekey.

// ---------- tool steer descriptors (the op-package analog) ----------
// Each tool ships a short, HONEST description of what it's for. Embedded into
// steer vectors; ingress routes fuzzy/no-arg queries by nearest steer (soft
// band, boundary stays chat). Adding a tool = adding its descriptor — no
// central router. NOT reverse-engineered from any test prompt.
const TOOL_STEERS = [
  { name: "whats_hot", steer: "what is hot, trending, heating up, most active, top of the heat map" },
  { name: "whats_drifting", steer: "what is cooling off, drifting, going quiet, losing momentum, neglected" },
  { name: "what_should_i_push_on", steer: "what should I work on next, focus on, priorities, what to advance" },
  { name: "today_summary", steer: "today's overview, what is happening today, the day, weather and schedule" },
  { name: "tracks_list", steer: "list my tracks and projects, show everything I am working on" },
  { name: "routines_summary", steer: "my routines, habits, recurring tasks, daily practices" },
  { name: "bands", steer: "signal bands, band coherence, the gravity field reading" },
  { name: "calendar_tomorrow", steer: "what is on my calendar tomorrow, tomorrow's schedule and events" },
  { name: "calendar_next_week", steer: "next week's calendar, schedule and events for the upcoming week" },
  { name: "horizon", steer: "the horizon, upcoming commitments, what is coming over the next sixty days" },
  { name: "status_on", steer: "status of a specific project or track, how it is doing, where it stands" },
  { name: "project_details", steer: "full details, rundown, notes, and breakdown of a specific project" },
  { name: "add_track", steer: "add or create a new track, project, or item to work on" },
  { name: "add_note", steer: "add a note, jot something down, record a note on a project" },
  { name: "routine_status", steer: "status of a routine or habit, how a recurring task is going" },
  { name: "help", steer: "help, list of available commands, how to use this" },
];
const ONBOARDING_DELAY_MS = 350;

let fallback = null;       // parsed scripted-fallback.json
let substrate = null;      // parsed substrate.json (read-only)
let demoDeck = null;       // parsed demo.json — the canonical walkthrough questions
let modelHandle = null;    // active WebLLM handle (or scripted-only sentinel)
let onboardingPhase = "idle"; // idle | greeted | awaiting_project_name | done

// The portfolio project the visitor arrived to discuss (?project= boot, set by
// app.js). When set, Line One is in "discuss this project" mode: the model is
// grounded on the project's case study, and the reflex/inquiry deflections step
// aside so real questions get real answers. Seed from the global in case the
// lineone:project event already fired before this module evaluated.
let activeProject = (typeof window !== "undefined" && window.LineOnePortfolio && window.LineOnePortfolio.current) || null;

// The full portfolio catalog (published by app.js on every load). Held so a
// visitor can ask about the work by name or category WITHOUT arriving via
// "Discuss" — detectProject() resolves a mention to a project, and the model
// grounds on its case study.
const PROJECTS_URL = "https://nickcottrell.github.io/img/line-one/projects.json";
let allProjects = (typeof window !== "undefined" && window.LineOnePortfolio && window.LineOnePortfolio.all) || [];
if (typeof document !== "undefined") {
  document.addEventListener("lineone:project", function (e) { activeProject = (e && e.detail) || null; });
  document.addEventListener("lineone:projects", function (e) { if (e && Array.isArray(e.detail)) allProjects = e.detail; });
}
// Fallback fetch — in case this module evaluates before app.js publishes.
if (!allProjects.length && typeof fetch === "function") {
  fetch(PROJECTS_URL).then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) { if (d && !allProjects.length) allProjects = Array.isArray(d) ? d : (d.projects || []); })
    .catch(function () {});
}
function projectById(id) {
  for (let i = 0; i < allProjects.length; i++) { if (allProjects[i] && allProjects[i].id === id) return allProjects[i]; }
  return null;
}

// Name + category matchers. Names are strong (a project id is unambiguous);
// categories are softer routing words. Word-boundary matched so "ar"/"vr" don't
// fire inside "are"/"every".
const PROJECT_MATCH = [
  { id: "kantata-boards",          names: ["kantata", "kantata boards", "boards", "mavenlink"],                         cats: ["enterprise", "saas", "workflow", "professional services", "project management", "portfolio management", "governance"] },
  { id: "cognixion-one",           names: ["cognixion", "cognixion one"],                                               cats: ["assistive", "accessibility", "bci", "brain computer", "brain-computer", "aac", "disability", "mixed reality"] },
  { id: "spectra-vrgb",            names: ["spectra", "spectra vrgb", "vrgb"],                                          cats: ["design system", "design tokens", "tokens", "theming", "theme", "haberdash", "color system"] },
  { id: "meta-augmented-reality",  names: ["meta", "meta ar", "meta augmented", "meta augmented reality", "metaview", "campfire"], cats: ["augmented reality", "ar", "spatial", "patent", "metaverse", "hand interaction"] },
  { id: "altspacevr",              names: ["altspace", "altspacevr", "alt space", "altspace vr"],                       cats: ["social vr", "vr", "virtual reality", "presence", "embodied"] },
  { id: "fandom",                  names: ["fandom", "wikia"],                                                          cats: ["wiki", "mobile", "data portability", "veronica mars", "contributor", "web ux"] },
];
function hasWord(haystack, term) {
  return new RegExp("\\b" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(haystack);
}
// A request to SEE the work (vs. a factual question). Covers "show/see/pull up",
// "one of his …", "let me see", "wanna see" — so "i want one of his VR projects"
// launches the slideshow, while "what was his role?" just answers in text.
const SHOW_INTENT = /\b(?:show|see|view|look at|browse|pull up|check out|walk me through|let me see|can i see|lemme see|wanna see|want(?: to)? see|slideshow|slides?|images?|screenshots?|visuals?|examples?|pics?|photos?|one of (?:his|the|them|nick'?s)|another)\b/i;
// Resolve a project mentioned by name or category. Names score high (a name is a
// direct pick), categories low (routing hints). Returns the full project object
// or null. Only resolves against projects actually in the catalog.
function detectProject(text) {
  if (!text || !allProjects.length) return null;
  let bestId = null, best = 0;
  for (let i = 0; i < PROJECT_MATCH.length; i++) {
    const m = PROJECT_MATCH[i];
    if (!projectById(m.id)) continue;
    let score = 0;
    for (let n = 0; n < m.names.length; n++) { if (hasWord(text, m.names[n])) score += 10; }
    for (let c = 0; c < m.cats.length; c++) { if (hasWord(text, m.cats[c])) score += 3; }
    if (score > best) { best = score; bestId = m.id; }
  }
  return best >= 3 ? projectById(bestId) : null;
}
// Broad matcher for "share the portfolio" — every dumb variation of "show me
// nick's work / project examples / what has nick built / projects nick has
// done / slideshow". Routed to the portfolio skill. Guarded by !detectProject
// so a NAMED ask ("show me cognixion") drills into that one instead.
const PORTFOLIO_RE = new RegExp([
  "\\b(portfolio|project examples?|work samples?|slideshow|showreel|case stud(?:y|ies))\\b",
  "\\b(show|see|view|browse|check out|look at|pull up|got any|any)\\b.*\\b(work|projects?|examples?|portfolio|pieces|designs?|stuff)\\b",
  "\\bnick'?s\\b.*\\b(work|projects?|portfolio|examples?|designs?|stuff)\\b",
  "\\bwhat\\b.*\\bnick\\b.*\\b(work(?:ed|ing)?|built?|made?|done|projects?|designed?|do(?:ing)?)\\b",
  "\\bprojects?\\b.*\\bnick\\b",
  "\\bwhat (?:has|did|does) nick\\b"
].join("|"), "i");
function projectsOverview() {
  if (!allProjects.length) return "the portfolio's still loading — give it a sec, then ask again.";
  const lines = allProjects.map(function (p) { return "· " + p.title + " — " + (p.subtitle || ""); });
  return "here's nick's portfolio — reel's rolling. say a name (kantata, cognixion, meta, spectra, altspace, fandom) or a category like AR, VR, design systems, assistive — and i'll go deep:\n" + lines.join("\n");
}

// ---------- crystallization sidecar (the fold-in) ----------
// A fleet of per-service streams (ServiceStreams) sits beside the reply path.
// The front door softens input variance into a canonical query + a service; the
// knowledge service serves DB-first (realtime on repeats), volatile services run
// fresh. The Inference cue-sheet panel observes all of this over a
// BroadcastChannel — same-origin, so it works across the popped-out window.
let inferenceStreams = null; // ServiceStreams — one crystallization stream per service
let inferBus = null;
let largeRequested = false; // lazy-load the 1.5B reviser only once a panel asks

function broadcastInference(msg) {
  if (!inferBus) return;
  try { inferBus.postMessage(msg); } catch (e) { /* channel closed */ }
}

function inferenceHeartbeat() {
  if (!inferenceStreams) return;
  const snap = inferenceStreams.snapshot();
  const dbItems = inferenceStreams.dbLog();
  // EMIT the mock-DB entry summaries to the console each heartbeat, in
  // TEMPORALLY NEUTRAL language (state + revision counts, no "Ns ago" / "just
  // now" — those go stale on re-read; per the temporally-neutral policy). No
  // real DB connector — it all lives in the browser across the 5-minute window.
  if (dbItems.length) {
    console.groupCollapsed("%c[mock-db]%c realtime window · " + dbItems.length + " entries", "color:#7fd4ff;font-weight:700", "color:inherit");
    for (const it of dbItems) {
      const state = it.state === "committed" ? "settled" : "held in realtime";
      const rev = it.cycles ? "revised " + it.cycles + "×" : "unrevised";
      console.log(it.service + " · \"" + it.key + "\" — " + state + ", " + rev + (it.value ? " — " + it.value : ""));
    }
    console.groupEnd();
  }
  broadcastInference({
    kind: "snapshot",
    dash: snap.agg,
    services: snap.services,
    buffer: inferenceStreams.bufferView(),
    dbItems: dbItems,
    largeReady: inferenceStreams.largeReady,
  });
}

// When the Inference panel opens it says hello; that's our cue to start the
// heartbeat and bring the real 1.5B reviser online (background, non-blocking).
// The chat NEVER blocks on this — revision degenerates to the 0.5B until the
// reviser lands. We surface download progress + failure so the panel can't sit
// on an indefinite "loading…".
function onPanelHello() {
  inferenceHeartbeat();
  if (largeRequested || !inferenceStreams) return;
  largeRequested = true;
  // NOTE: loading the 1.5B as a SECOND concurrent WebGPU engine can crash the
  // shared GPU device and take the chat's 0.5B offline with it. Disabled until
  // we switch to WebLLM's single-engine multi-model API. For now the cascade is
  // single-engine: the 0.5B does soften + converse + revision. Robust, and still
  // demonstrates the crystallization architecture.
  log.beat("inference · single-engine mode (0.5B does revision too) — 1.5B reviser deferred");
  broadcastInference({ kind: "reviser-failed", reason: "single-engine demo" });
}

function setupInferenceRuntime() {
  if (!modelHandle || modelHandle.scriptedOnly) {
    log.info("inference · no live model — crystallization sidecar disabled (scripted mode)");
    return;
  }
  if (typeof BroadcastChannel !== "undefined") {
    inferBus = new BroadcastChannel("maestro-inference");
    inferBus.onmessage = (e) => {
      if (e.data && e.data.kind === "panel-hello") onPanelHello();
    };
  }
  inferenceStreams = new ServiceStreams({
    small: modelHandle,
    // The virtual architecture: everything lives in realtime in the local cache
    // for a 5-minute window, virtualized between the two models. After the
    // window (+ revision) it commits to the mock DB. The console DB-log makes
    // the realtime layer visible immediately — you don't wait the 5 min to see it.
    config: { WINDOW_MS: 5 * 60 * 1000, MIN_CYCLES: 1 },
  });
  // Every registered tool is a SERVICE — but a volatile one: it reads live
  // substrate and must never serve stale. The "chat" knowledge service is the
  // only one that crystallizes (DB-first on canonical keys).
  for (const t of listTools()) inferenceStreams.markVolatile(t.name);
  inferenceStreams.startTicks({ reviseMs: 4000, flushMs: 5000 });
  setInterval(inferenceHeartbeat, 1500);
  log.beat("inference · service streams live · " + listTools().length + " volatile + 1 crystallizing (chat)");
}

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

// Render text into a parent, turning URLs and the phone number into real
// clickable links. Built from text nodes + <a> elements (never innerHTML), so
// a model/scripted reply can't inject markup. Any http(s) URL Line One outputs
// becomes a link; the phone becomes a tap-to-call tel: link.
const LINKIFY_RE = /(https?:\/\/[^\s)<>]+)|(\(\d{3}\)\s?\d{3}[-.\s]?\d{4})|\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g;

// "[4:12]" or "[1:04:12]" → seconds. null if it doesn't parse cleanly.
function _tsToSeconds(ts) {
  const parts = String(ts).split(":").map(function (n) { return parseInt(n, 10); });
  if (parts.some(function (n) { return !isFinite(n); })) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

function appendLinkified(parent, text) {
  const s = String(text == null ? "" : text);
  let last = 0, m;
  LINKIFY_RE.lastIndex = 0;
  while ((m = LINKIFY_RE.exec(s)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(s.slice(last, m.index)));
    if (m[1]) {
      // URL — drop trailing sentence punctuation that isn't part of the link.
      const url = m[1].replace(/[.,;:!?]+$/, "");
      const a = document.createElement("a");
      a.href = url;
      a.textContent = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      parent.appendChild(a);
      if (url.length < m[1].length) parent.appendChild(document.createTextNode(m[1].slice(url.length)));
    } else if (m[2]) {
      // US phone — tap-to-call.
      const a = document.createElement("a");
      a.href = "tel:+1" + m[2].replace(/\D/g, "");
      a.textContent = m[2];
      parent.appendChild(a);
    } else if (m[3]) {
      // [m:ss] moment citation — if a tape deck is linked, make it a live seek.
      // With no deck attached it's just text: a link that goes nowhere is worse.
      const secs = _tsToSeconds(m[3]);
      if (_tapeDeckSource && secs != null) {
        const a = document.createElement("a");
        a.href = "#";
        a.className = "seek-cite";
        a.textContent = "[" + m[3] + "]";
        a.title = "jump the tape to " + m[3];
        a.addEventListener("click", function (ev) { ev.preventDefault(); _seekTape(secs); });
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(m[0]));
      }
    }
    last = LINKIFY_RE.lastIndex;
  }
  if (last < s.length) parent.appendChild(document.createTextNode(s.slice(last)));
}

// Compact the non-verbal metadata into one shorthand line. Paired: model · tools.
// Local: via · route · r{rating} · #tags. Returns "" when there's nothing to show.
function shortModel(s) {
  return String(s || "").replace("qwen2.5:", "q").replace("llama3.2:", "l")
    .replace("mistral-nemo:", "nemo").replace(":latest", "").replace("-instruct", "");
}
function fmtMeta(m) {
  if (!m) return "";
  const p = [];
  if (m.model) p.push(shortModel(m.model));
  if (m.via) p.push(m.via);
  if (m.route) p.push(m.route);
  if (typeof m.r === "number") p.push("r" + m.r);
  if (m.tool) p.push("⚙" + m.tool);
  if (m.tools && m.tools.length) p.push("⚙" + m.tools.join("·"));
  if (m.tags && m.tags.length) p.push("#" + m.tags.join("·"));
  return p.join("  ·  ");
}
// Build the assistant card's metadata block as DOM: a first-class SNR swatch dot
// (same visual vocabulary as the user-bubble .snr-dot) + the literal "SNR=#hex",
// followed by the shorthand model/tools trace. The SNR hex is resolved ONCE per
// reply (meta.snrHex) and shared with the user-dot and the cue-stream card.
function buildMetaBlock(m) {
  const wrap = document.createElement("div");
  wrap.className = "card__meta";
  const hex = m && m.snrHex ? m.snrHex : snrHex(snrForReply(m));
  const swatch = document.createElement("span");
  swatch.className = "snr-dot card__meta-dot";
  swatch.style.backgroundColor = hex;
  swatch.setAttribute("aria-hidden", "true");
  // SEAM for the eventual animated elevation: this dot will reuse the Haberdash
  // state-dot motion vocabulary (pulse / breathe) when the SNR dot is "elevated"
  // on hover/focus. For now it only takes its colour via the --transition-base token.
  // Do NOT build the animation here.
  wrap.appendChild(swatch);
  const snrText = document.createElement("span");
  snrText.className = "card__meta-snr";
  snrText.textContent = "SNR=" + hex;
  wrap.appendChild(snrText);
  const rest = fmtMeta(m);
  if (rest) {
    const sep = document.createElement("span");
    sep.className = "card__meta-rest";
    sep.textContent = "  ·  " + rest;
    wrap.appendChild(sep);
  }
  return wrap;
}

// Retroactively mark the last user bubble with the SNR dot, reusing the SAME
// hex as the reply's post-meta swatch and the cue-stream card. Mirrors the
// app.js socket('response') path (same .snr-dot class, same mechanism) so the
// drawer path isn't missing the user-side signal. No-op without a hex.
function markUserBubbleSnr(hex) {
  if (!hex) return;
  const conv = document.getElementById("conversation");
  if (!conv) return;
  const userCards = conv.querySelectorAll(".card.user");
  const lastUser = userCards[userCards.length - 1];
  if (!lastUser) return;
  const body = lastUser.querySelector(".card__body");
  if (!body || body.querySelector(".snr-dot")) return;
  const dot = document.createElement("span");
  dot.className = "snr-dot";
  dot.style.backgroundColor = hex;
  dot.setAttribute("aria-hidden", "true");
  body.appendChild(dot);
}

function appendCard(role, text, meta) {
  const conv = document.getElementById("conversation");
  if (!conv) return;
  if (!/mode-(both|verbal|meta)/.test(conv.className)) conv.classList.add("mode-" + metaMode);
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
  // Dot is STAFF at Line One — Line One is the switchboard; Dot answers it.
  title.textContent = role === "user" ? "You" : "Dot";
  header.appendChild(icon);
  header.appendChild(title);

  const body = document.createElement("div");
  body.className = "card__body";
  const p = document.createElement("p");
  // Preserve newlines from multi-line scripted responses (help, etc.).
  p.style.whiteSpace = "pre-wrap";
  appendLinkified(p, text);
  body.appendChild(p);

  // The non-verbal layer: a small shorthand metadata line that leads with the
  // first-class SNR swatch + SNR=#hex, then the shorthand model/tools trace.
  // Shown but never spoken (separate DOM node; TTS only ever gets the verbal
  // `text`). The switch (metaMode) hides verbal or meta via a class on
  // #conversation. The SNR swatch shows whenever the metadata is showing.
  if (role === "assistant") {
    body.appendChild(buildMetaBlock(meta));
  }

  card.appendChild(header);
  card.appendChild(body);
  conv.appendChild(card);
  conv.scrollTop = conv.scrollHeight;
}

// ---------- verbal / non-verbal switch ----------
// One class on #conversation drives it: mode-both (default) shows the spoken
// prose + the small meta line; mode-verbal hides meta; mode-meta hides prose.
function applyMetaMode() {
  const conv = document.getElementById("conversation");
  if (!conv) return;
  conv.classList.remove("mode-both", "mode-verbal", "mode-meta");
  conv.classList.add("mode-" + metaMode);
  const tog = document.getElementById("meta-switch");
  if (tog) tog.textContent = metaMode === "both" ? "both" : (metaMode === "verbal" ? "spoken" : "meta");
}
function setMetaMode(mode) {
  const order = ["both", "verbal", "meta"];
  if (order.indexOf(mode) < 0) mode = order[(order.indexOf(metaMode) + 1) % order.length]; // no/invalid arg -> cycle
  metaMode = mode;
  applyMetaMode();
  return metaMode;
}
function injectMetaUI() {
  if (!document.getElementById("meta-switch-style")) {
    const st = document.createElement("style");
    st.id = "meta-switch-style";
    st.textContent =
      ".card__meta{margin-top:.4rem;font-size:.7rem;line-height:1.35;opacity:.42;" +
      "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.02em;}" +
      "#conversation.mode-verbal .card__meta{display:none;}" +
      "#conversation.mode-meta .card__body>p{display:none;}" +
      "#meta-switch{position:fixed;top:.5rem;right:.5rem;z-index:50;" +
      "font:600 .62rem ui-monospace,Menlo,monospace;padding:.2rem .55rem;border-radius:999px;" +
      "border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.35);" +
      "color:rgba(255,255,255,.6);cursor:pointer;user-select:none;}";
    (document.head || document.documentElement).appendChild(st);
  }
  if (!document.getElementById("meta-switch")) {
    const b = document.createElement("div");
    b.id = "meta-switch";
    b.title = "verbal / metadata — click to switch";
    b.textContent = "both";
    b.addEventListener("click", function () { setMetaMode(); });
    (document.body || document.documentElement).appendChild(b);
  }
  applyMetaMode();
}
if (typeof window !== "undefined") {
  window.LineOneChat = window.LineOneChat || {};
  window.LineOneChat.metaMode = setMetaMode;   // console/programmatic switch
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", injectMetaUI);
  else injectMetaUI();
}

// Speak-and-render one assistant line through the SAME tail as a normal reply —
// card + TTS + the state dot's "speaking" timer. Exposed on window so the gallery
// drop (a classic script that can't import this module's speak) can make Line One
// actually TALK its intro on the ?project= boot, instead of dropping a silent
// card. Fire-and-forget: the card renders synchronously, speech plays async. The
// intro is verbatim brand copy, so no persona SFX pass — it's said as written.
async function sayLine(text) {
  if (!text) return;
  appendCard("assistant", text);
  silenceLoops();
  if (isTTSEnabled() && typeof window !== "undefined" && window.speechSynthesis) {
    setState("speaking");
    await ttsSpeak(text);
    setState("ready");
  }
}
if (typeof window !== "undefined") {
  window.LineOneChat = window.LineOneChat || {};
  window.LineOneChat.say = sayLine;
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

// ---------- calendar (bands) + routine awareness ----------

function bandItems(key) {
  const b = (substrate && substrate.bands && substrate.bands[key]) || null;
  return (b && b.items) || [];
}

// "Pick up trellis (tomorrow), Grocery run (Fri), Book Club (Sat 18:00)"
function formatBandItems(items, max) {
  if (!items || !items.length) return "nothing on the calendar";
  const m = max || 5;
  const shown = items.slice(0, m).map((it) => {
    const when = it.bucket_label || it.date || "";
    const at = it.time ? " " + it.time : "";
    const tail = when || at ? " (" + (when + at).trim() + ")" : "";
    return it.title + tail;
  });
  const more = items.length > m ? ", +" + (items.length - m) + " more" : "";
  return shown.join(", ") + more;
}

// Forgiving routine lookup, mirroring findProjectByName (covers muted routines).
function findRoutineByName(name) {
  const all = ((substrate && substrate.routines) || [])
    .concat((substrate && substrate.muted_routines) || []);
  if (!all.length) return null;
  const norm = normalize(name);
  for (const r of all) if (normalize(r.name) === norm) return r;
  for (const r of all) {
    const rn = normalize(r.name);
    if (rn && (rn.indexOf(norm) !== -1 || norm.indexOf(rn) !== -1)) return r;
  }
  const q = new Set(nameTokens(name));
  if (q.size) {
    let best = null;
    let bestScore = 0;
    for (const r of all) {
      const rt = nameTokens(r.name);
      let score = 0;
      for (const t of rt) if (q.has(t)) score++;
      if (score > bestScore) { bestScore = score; best = r; }
    }
    if (best && bestScore > 0) return best;
  }
  return null;
}

const STATE_LETTER = { done: "✓", committed: "•", potential: "·" };

function formatRoutineStatus(r) {
  if (!r) return null;
  if (!r.days) return r.name + " is muted right now — off this week's board.";
  const strip = r.days
    .map((d) => d.weekday + (d.is_today ? "*" : "") + ":" + (d.state ? (STATE_LETTER[d.state] || d.state[0]) : "–"))
    .join(" ");
  const note = (r.notes && r.notes[0]) ? " · note: \"" + r.notes[0].body + "\"" : "";
  return r.name + " — today " + (r.today_state || "open") + " · " +
    (r.done_count || 0) + " done / " + (r.committed_count || 0) + " committed / " +
    (r.potential_count || 0) + " potential this week · " + strip + note;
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

    case "calendar_this_week":
      return formatBandItems(bandItems("this_week"));

    case "calendar_next_week":
      return formatBandItems(bandItems("next_week"));

    case "calendar_tomorrow": {
      const all = bandItems("this_week").concat(bandItems("next_week"));
      const tom = all.filter((it) => it.days_out === 1 || (it.bucket_label || "").toLowerCase() === "tomorrow");
      if (!tom.length) return "nothing scheduled for tomorrow";
      return tom.map((it) => it.title + (it.time ? " at " + it.time : "")).join(", ");
    }

    case "calendar_week_weather": {
      const agg = ((substrate.bands || {}).this_week || {}).weather_aggregate;
      return agg ? (agg.desc + ", " + agg.low + "–" + agg.high + "°F") : "—";
    }

    case "routines_today_breakdown": {
      const rs = substrate.routines || [];
      const byState = { done: [], committed: [], potential: [] };
      rs.forEach((rt) => {
        const s = rt.today_state || "open";
        if (byState[s]) byState[s].push(rt.name);
      });
      const parts = [];
      if (byState.done.length) parts.push("done: " + byState.done.join(", "));
      if (byState.committed.length) parts.push("committed: " + byState.committed.join(", "));
      if (byState.potential.length) parts.push("maybe: " + byState.potential.join(", "));
      return parts.join(" · ") || "nothing tracked today";
    }

    case "routine_count":
      return String((substrate.routines || []).length);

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
  // The last rung of the fallback ladder stays in character: an in-voice
  // deflection that offers a way forward, not a dead-end "I don't understand."
  const inVoice = reflex.deflect();
  if (inVoice) return inVoice;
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
// setting starts hot (full influence). We re-seed on EVERY load (overwrite, no
// guard): tokens.js is sessionStorage and survives a refresh, but the pinned
// nav re-seeds from substrate each load — so re-seeding keeps the behavior store
// in lockstep with the nav and gives every refresh a clean demo state. Edits
// live for the session; a refresh resets to the substrate defaults.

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
    // No guard: overwrite any persisted token so a refresh resets to substrate.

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
    const stateDot = document.querySelector(".state-dot");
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

// Surfaced only when the crash-loop breaker tripped: the previous boot's heavy
// model load OOM-killed the tab, so we stayed scripted this boot on purpose.
// Offer an explicit, conservative retry (0.5B only — the set that should survive
// where the heavy load did not). Tapping the status line drives it.
let _engineRetrying = false;
function showEngineRetry() {
  setModelLabel("models off (load crashed last time) — tap to retry");
  const targets = [
    document.getElementById("canvasStatus"),
    document.getElementById("drawerStatusText"),
  ].filter(Boolean);

  const doRetry = async () => {
    if (_engineRetrying) return;
    _engineRetrying = true;
    setState("loading");
    setModelLabel("retrying (0.5B)…");
    const ok = await inferEngine.retry((p) => {
      if (p && typeof p.progress === "number") setModelLabel("retrying… " + Math.round(p.progress * 100) + "%");
      else if (p && p.text) setModelLabel(p.text);
    });
    clearModelLabel();
    const tier = inferEngine.tier();
    setState(ok ? "ready" : "idle");
    chime(ok ? "affirmative" : "ping");
    log.beat("engine retry · " + (ok ? "loaded tier=" + tier : "still unavailable — staying scripted"));
    panelSnapshot();
    if (ok && tier === "dual") inferSummary.start((rec, n) => {
      panelEmit({ kind: "rollup", entries: n, summary: (rec && rec.content) || "" });
      panelSnapshot();
    });
    _engineRetrying = false;
    if (!ok) showEngineRetry(); // re-arm the affordance for another try
  };

  for (const el of targets) {
    el.style.cursor = "pointer";
    el.addEventListener("click", doRetry, { once: true });
  }
  // Also reachable from the console / other surfaces.
  if (typeof window !== "undefined") window.retryEngine = doRetry;
}

function silenceLoops() {
  if (typeof window !== "undefined" && typeof window.stopSound === "function") {
    window.stopSound("thinking");
    window.stopSound("working");
  }
}

// Start the generation ambience: the thinking/working loops that fill the dead
// air while a reply is being produced (mirrors cue-vox's gap fill). app.js owns
// the <audio> elements (both already `.loop = true`) and plays `thinking` on
// setState("thinking"); we ALSO kick `working` so the ambience is the full
// cue-vox set, not just the single thinking tone. Gated behind the audio-unlock
// (playSound no-ops on a locked context and swallows its own play() rejection),
// so this can never throw. silenceLoops() stops both when the reply lands.
function startLoops() {
  if (typeof window === "undefined" || typeof window.playSound !== "function") return;
  try {
    window.playSound("thinking");
    window.playSound("working");
  } catch (e) { /* locked / missing — never block the reply */ }
}

// ---------- audio + speech unlock (first user gesture) ----------
//
// Browsers (Safari especially) block Audio playback AND speechSynthesis until a
// user gesture. app.js already primes the SFX <audio> set on the first
// click/keydown (unlockSfx). This ALSO primes speechSynthesis: Safari loads
// voices async and keeps the synth queue locked until a gesture, so the first
// real TTS can silently drop. On the first pointerdown/keydown we: (1) poke
// app.js's SFX unlock if it hasn't fired, (2) resume + prime the speech queue
// with a muted zero-length utterance, and (3) kick a voices load, waiting for
// `voiceschanged` on Safari. Everything here is best-effort and swallowed — a
// failure to unlock audio NEVER blocks the text reply (TTS is additive).
let _audioUnlocked = false;
function unlockAudioAndSpeech() {
  if (_audioUnlocked) return;
  _audioUnlocked = true;
  try {
    // 1. SFX layer — app.js exposes unlockSfx() (classic script global). It also
    // self-wires on first gesture, but call it here so order never matters.
    if (typeof window !== "undefined" && typeof window.unlockSfx === "function") {
      window.unlockSfx();
    }
  } catch (e) { /* ignore */ }
  try {
    // 2. speechSynthesis — resume the queue and push a silent primer so the
    // first real utterance isn't eaten. Guarded: absent on some browsers.
    if (typeof window !== "undefined" && window.speechSynthesis) {
      try { window.speechSynthesis.resume(); } catch (e) { /* ignore */ }
      try {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        window.speechSynthesis.speak(u);
      } catch (e) { /* ignore */ }
      // 3. Voices load async on Safari — initTTS wires voiceschanged + re-picks.
      // Kick a getVoices() now; if empty, wait once for voiceschanged, with a
      // timed fallback so we never sit forever. TTS still works if this no-ops.
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        const reinit = () => { try { initTTS(); } catch (e) { /* ignore */ } };
        if (!voices.length) {
          let done = false;
          const once = () => { if (done) return; done = true; reinit(); };
          window.speechSynthesis.addEventListener("voiceschanged", once, { once: true });
          setTimeout(once, 1500); // fallback: don't wait on a never-firing event
        } else {
          reinit();
        }
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
  log.beat("audio + speech unlocked on first gesture");
}
if (typeof window !== "undefined") {
  // First gesture only (passive, once). pointerdown covers tap/click/stylus;
  // keydown covers typing-first visitors. send() also calls unlockAudioAndSpeech
  // directly so a programmatic/voice send still primes.
  const _unlockOpts = { once: true, passive: true };
  window.addEventListener("pointerdown", unlockAudioAndSpeech, _unlockOpts);
  window.addEventListener("keydown", unlockAudioAndSpeech, _unlockOpts);
}

// ---------- defensive timeout wrapper (NEVER HANG) ----------
//
// Any await in the reply path that could stall when there is NO WebGPU engine —
// pipeline.run, an inferEngine/embed inference, a model load, a stray network
// fetch — is raced against this cap so it degrades to a scripted reply instead
// of leaving Dot silent. On Safari the engine throws fast (engine.generate
// rejects when !ready), but this makes the guarantee structural rather than
// relying on every internal path being well-behaved. The timeout path REJECTS;
// callers catch and fall to scriptedReply, then setState('ready').
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const t = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error((label || "operation") + " timed out after " + ms + "ms"));
    }, ms);
    Promise.resolve(promise).then(
      (v) => { if (settled) return; settled = true; clearTimeout(t); resolve(v); },
      (e) => { if (settled) return; settled = true; clearTimeout(t); reject(e); }
    );
  });
}

// Cap for the local in-browser reply path. Generous enough that a real 0.5B
// turn on a slow device still lands, short enough that a stalled await on a
// no-WebGPU browser degrades to scripted FAST (a few seconds, not a dead turn).
const REPLY_TIMEOUT_MS = 8000;
// Hard ceiling around the WHOLE generateReply call (belt + suspenders over the
// per-stage cap). On timeout sendText renders a scripted floor + ready.
const SEND_TIMEOUT_MS = 12000;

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
    "If no tool fits (general chat, opinions, anything off-substrate), just answer the visitor directly at the length set in VOICE above.",
  ].join("\n");
}

// The model-driven catch-all: one inference that either tool-calls or answers,
// with a validate→repair loop around the tool-call branch.
async function modelConverse(userText) {
  if (!modelHandle || modelHandle.scriptedOnly) {
    return { text: scriptedReply(userText), data: { via: "scripted" } };
  }
  const tools = listTools().filter((t) => t.name !== "converse");
  const vp = verbosityProfile();
  const messages = [
    { role: "system", content: buildConversePrompt(tools) },
    { role: "user", content: userText },
  ];

  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    let raw;
    try {
      raw = await modelHandle.generate(messages, { temperature: attempt === 0 ? vp.temperature : 0.0, max_tokens: vp.maxTokens });
    } catch (e) {
      log.warn("converse model failed → scripted", e);
      return { text: scriptedReply(userText), data: { via: "scripted" } };
    }
    raw = (raw || "").trim();
    const call = parseToolCall(raw);

    // Not a tool call → the raw text IS the conversational answer.
    if (!call) {
      if (!raw) return { text: scriptedReply(userText), data: { via: "scripted" } };
      // Expansive mode + too short → one expansion pass to hit the 2-3x length.
      let answer = raw;
      if (vp.mode === "expansive" && answer.length < vp.minChars) {
        answer = await expandReply(answer, userText, vp);
      }
      return { text: answer, data: { via: "model", verbosity: vp.mode } };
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
  routines_summary:      "today's routines (done/committed/maybe) and the week",
  bands:                 "what's on the calendar this week, with timing",
  calendar_tomorrow:     "events scheduled for tomorrow",
  calendar_next_week:    "events on the calendar next week",
  horizon:               "items beyond the 14-day calendar window",
  schedule:              "book a call with Nick via Calendly",
  contact:               "how to reach Nick (LinkedIn, phone)",
  help:                  "the list of substrate commands",
};

// ---------- notes: cue-vox writes onto the pipeline ----------
//
// The pipeline runs in a SEPARATE window (opened via the cue-sheet), so a note
// added here can't reach it through a same-document event. We broadcast on a
// same-origin BroadcastChannel; pipeline.js subscribes and renders the note
// into the matching project's notes panel, authored "cue-vox". Notes are
// ephemeral — the pipeline re-fetches static substrate on reload — exactly like
// the human-typed notes already are.

const NOTE_ARGS = {
  type: "object",
  properties: { project: { type: "string" }, body: { type: "string" } },
  required: ["project", "body"],
};

// When a note command names a project but no body ("please add a note to
// garden"), we ask for the text and capture the NEXT message as the body.
let pendingNote = null;

let _noteChannel = null;
function noteChannel() {
  if (_noteChannel !== null) return _noteChannel;
  _noteChannel = (typeof BroadcastChannel !== "undefined") ? new BroadcastChannel("maestro-js") : false;
  return _noteChannel;
}

function hexId(len) {
  let s = "";
  while (s.length < len) s += Math.floor(Math.random() * 16).toString(16);
  return s.slice(0, len);
}

function findProjectByTag(tag) {
  const projects = (substrate && substrate.projects) || [];
  for (const p of projects) if (p.tag === tag) return p;
  return null;
}

// Fold a note into the drawer's substrate copy (so status_on / latestNoteFor /
// project_details see it). Dedupes by id, so re-delivery is harmless. No
// broadcast — this is the local-write half.
function appendNoteLocal(note) {
  if (!note || !note.node_id) return false;
  const project = findProjectByTag(note.node_id);
  if (!project) return false;
  project.notes = project.notes || [];
  if (note.id && project.notes.some((n) => n.id === note.id)) return false;
  project.notes.push(note);
  return true;
}

function addNoteToProject(project, body, author) {
  const note = {
    id: hexId(16),
    node_type: "project",
    node_id: project.tag,
    author: author || "cue-vox",
    body: String(body || "").trim(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  appendNoteLocal(note);
  // Cross-window delivery to the pipeline.
  const ch = noteChannel();
  if (ch) ch.postMessage({ kind: "note:add", note: note });
  log.beat("note added · " + project.name + " · \"" + note.body.slice(0, 40) + "\" · broadcast");
  return note;
}

// Catch notes added on the OTHER surface (the pipeline form) so the drawer's
// substrate — and therefore any details report — stays current within the
// session. BroadcastChannel excludes the sender, so our own add_note broadcasts
// don't loop back; dedupe by id covers any redelivery. Resets on refresh.
function wireNoteIntake() {
  const ch = noteChannel();
  if (!ch) { log.warn("BroadcastChannel unavailable · won't catch pipeline notes"); return; }
  ch.addEventListener("message", (e) => {
    const d = e && e.data;
    if (!d || d.kind !== "note:add" || !d.note) return;
    if (appendNoteLocal(d.note)) {
      log.info("note caught from pipeline · " + d.note.node_id + " · (" + d.note.author + ")");
    }
  });
}

// Strip a conversational / request lead-in so politeness doesn't block routing.
// "can you please add a note to X" → "add a note to X". Applied to ALL routing
// (notes, details, the intent router) so every tool tolerates a soft opener.
// Strips iteratively (leads stack: "hey, can you please …"). The ORIGINAL text
// still goes to the model for the converse fallback.
function stripPolitePrefix(text) {
  // Longer / multi-word phrases first so "would you mind" wins over "would you".
  const LEAD = /^(?:would you mind|do you mind|can you please|could you please|would you please|i would like to|i'd like to|i want to|i need you to|i need to|i wanna|go ahead and|let me know|could you|can you|would you|will you|can u|could u|would u|tell me|show me|give me|let me|lemme|hey|hi|hello|yo|ok|okay|alright|so|um|uh|well|please|kindly|just|now|then|pls|plz|let'?s|lets|maybe|for me)\b[\s,:-]*/i;
  let t = (text || "").trim();
  let prev;
  do {
    prev = t;
    t = t.replace(LEAD, "").trim();
  } while (t !== prev && t.length);
  return t.length ? t : (text || "").trim();
}

// Recognize a note command across a wide spread of phrasing. Verbs include
// gerunds ("adding") so a stripped "would you mind adding a note…" still lands.
// Form 1 has a project + separator + body; Form 1b is the no-body form that
// prompts for the text; looser shapes fall through to the model's add_note tool.
function parseNoteCommand(text) {
  const t = (text || "").trim();
  const VERB = /^(?:add|adding|leave|leaving|make|making|drop|dropping|write|writing|put|putting|jot(?:ting)?(?:\s+down)?|take|taking|record|recording|stick|sticking|pin|pinning|create|creating)/i;

  // Form 1: verb? (a) note <connector> <project> <separator> <body>.
  const f1 = t.match(/^(?:add|adding|leave|leaving|make|making|drop|dropping|write|writing|put|putting|jot(?:ting)?(?:\s+down)?|take|taking|record|recording|stick|sticking|pin|pinning|create|creating)?\s*(?:a\s+|another\s+|quick\s+)*note\s+(?:to|on|for|about|under|regarding|re:?)\s+(.+?)(?::|\s+[—–-]\s+|\s+that\s+says\s+|\s+that\s+|\s+saying\s+|\s+says\s+)(.+)$/i);
  if (f1) return { project: f1[1].trim(), body: f1[2].trim() };

  // Form 1b: explicit verb + note + connector + project, NO body → prompt for it.
  const f1b = t.match(/^(?:add|adding|leave|leaving|make|making|drop|dropping|write|writing|put|putting|jot(?:ting)?(?:\s+down)?|take|taking|record|recording|stick|sticking|pin|pinning|create|creating)\s+(?:a\s+|another\s+|quick\s+)*note\s+(?:to|on|for|about|under|regarding|re:?)\s+(.+?)\s*[?.!]*$/i);
  if (f1b) return { project: f1b[1].trim(), body: "" };

  // Form 2: project-first — "garden note: watered", "novella note - chapter done".
  const f2 = t.match(/^(.+?)\s+note\s*(?::|\s+[—–-]\s+)\s*(.+)$/i);
  if (f2 && !VERB.test(f2[1].trim()) && !/^(?:a|an|the|another|quick|please)\b/i.test(f2[1].trim())) {
    return { project: f2[1].trim(), body: f2[2].trim() };
  }

  return null;
}

// Recognize a request for the fuller "details" report on a project — gated
// behind a details signal (details / rundown / deep dive / the notes / more on
// / full picture / everything …) plus a project. Without the signal, a plain
// "status on X" stays the brief status. Returns { project } or null.
function parseDetailsCommand(text) {
  const t = (text || "").trim();
  const SIGNAL = /\b(?:details?|rundown|deep\s*dive|break\s*down|breakdown|full\s+picture|fill\s+me\s+in|dig\s+(?:in|into)|expand|notes|the\s+note|more\s+(?:on|about|detail)|everything|whole\s+story|full\s+story)\b/i;
  if (!SIGNAL.test(t)) return null;

  // Connector form: "<signal> … on|about|for|into|of <project>".
  const conn = t.match(/\b(?:on|about|for|into|of|regarding|re:?|with)\s+(.+?)\s*[?.!]*$/i);
  if (conn) {
    const proj = conn[1].trim();
    if (proj && !/^(?:it|that|this|them|those)$/i.test(proj)) return { project: proj };
  }

  // Project-first: "<project> details|rundown|notes…", guarded against filler
  // leads AND chat-command verbs ("summarize the migration notes" is a summarize
  // request, not a lookup of a project called "summarize the migration").
  const pf = t.match(/^(.+?)\s+(?:details?|rundown|deep\s*dive|break\s*down|breakdown|full\s+picture|notes)\b/i);
  if (pf) {
    const proj = pf[1].trim();
    if (proj && !/^(?:give|tell|show|get|what'?s?|whats|i|me|the|a|an|can|could|would|please|all|some|more|full|summari[sz]e|explain|describe|compare|list|draft|write|analy[sz]e|outline|plan|create|build|review)\b/i.test(proj)) {
      return { project: proj };
    }
  }
  return null;
}

// The details report: status line + a faithful read-out of every note, then a
// summary. The read-out is deterministic (source-fidelity — notes shown as
// authored). The summary is model-synthesized when a model is live, with a
// deterministic fallback, and is told to invent nothing.
async function projectDetailsReport(project) {
  const notes = (project.notes || []).slice();
  const header =
    project.name + " — " + (project.completion || 0) + "% complete · " +
    "today's heat " + Math.round(todayHeatFor(project)) + " · week heat " + Math.round(weekHeatFor(project)) +
    " · " + notes.length + " note" + (notes.length === 1 ? "" : "s") + ".";
  if (!notes.length) return header + " No notes yet — nothing to summarize.";

  const readout = notes.map((n) => "  • (" + n.author + ") " + n.body).join("\n");
  const summary = await summarizeNotes(project, notes);
  return header + "\nNotes:\n" + readout + (summary ? "\n\nSummary: " + summary : "");
}

async function summarizeNotes(project, notes) {
  const latest = notes[notes.length - 1];
  const fallback = notes.length + " note" + (notes.length === 1 ? "" : "s") +
    ", latest: \"" + latest.body + "\".";
  if (!modelHandle || modelHandle.scriptedOnly) return fallback;
  const joined = notes.map((n) => "- " + n.body).join("\n");
  const messages = [
    { role: "system", content: "You summarize a project's notes into one or two plain sentences. Use ONLY what the notes say — invent nothing, add no facts. No preamble, no lists." },
    { role: "user", content: "Project: " + project.name + "\nNotes:\n" + joined + "\n\nSummarize where this project stands, from these notes only." },
  ];
  try {
    const out = (await modelHandle.generate(messages, { temperature: 0.3, max_tokens: 140 }) || "").trim();
    return out || fallback;
  } catch (e) {
    log.warn("note summary failed → deterministic fallback", e);
    return fallback;
  }
}

// A SKILL bundles the three parts of a tool: SKILL (run) + VOCAB (steer
// descriptor that summons it) + DATA (what it reads; mock for now). Defining one
// wires both the callable tool and its steer vector from a single object —
// tool = skill + vocab + data.
const SKILLS = []; // [{ name, steer }] — merged into the steer registry
function defineSkill(s) {
  defineTool(s.name, {
    description: s.vocab,
    inputSchema: NO_ARGS,
    handler: (args, ctx) => s.run(args || {}, ctx || {}, s.data),
  });
  SKILLS.push({ name: s.name, steer: s.vocab });
}

function registerSkills() {
  // recall — DATA is the live crystallized cache (memory, not mock substrate).
  // Retrieves past entries semantically related to the ask, via flux over the
  // whole cache. The one skill only this architecture can do.
  defineSkill({
    name: "recall",
    vocab: "what have I asked about, what do you remember, recall, jog my memory, what did we discuss earlier, what have I explored, bring up what I said about, my history",
    data: null,
    run: (args, ctx) => {
      const q = (ctx && ctx.userText) || "";
      let recs = inferFlux.searchAll(q, [], 5).map((h) => h.record);
      // Bare recall ("jog my memory", no topic word) → fall back to most recent.
      if (!recs.length) recs = inferDB.all().filter((r) => !r.volatile).slice(-5).reverse();
      if (!recs.length) return { text: "Nothing cached yet — ask me a few things first.", data: { recalled: 0 } };
      const lines = recs.map((r) => {
        const dec = inferCodec.decode(r.content || "");
        return "• " + r.canonical + (dec.answer ? " — " + dec.answer.slice(0, 90) : "");
      });
      return { text: "Here's what you've explored:\n" + lines.join("\n"), data: { recalled: recs.length } };
    },
  });

  // policy — DATA is the governance registry. Lets the system explain how it
  // decides (citable governance, mirroring maestro's layers).
  defineSkill({
    name: "policy",
    vocab: "what are your policies, your rules, how do you decide, what governs you, why did you do that, your governance, what principles do you follow",
    data: inferPolicies.list(),
    run: (args, ctx, data) => {
      const lines = data.map((p) => "• " + p.name + " (" + p.layer + ") — " + p.rule);
      return { text: "Governing policies:\n" + lines.join("\n"), data: { count: data.length } };
    },
  });

  // --- mock-data skills: skill + vocab + DATA (mock for now) ---
  defineSkill({
    name: "weather",
    vocab: "weather, forecast, temperature, is it raining, conditions outside, how's it looking out",
    data: { today: "clear, 72°", tomorrow: "rain likely, 61°", weekend: "sunny, mid-70s" },
    run: (args, ctx, d) => ({ text: "Today: " + d.today + ". Tomorrow: " + d.tomorrow + ". Weekend: " + d.weekend + ".", data: d }),
  });

  defineSkill({
    name: "tasks",
    vocab: "my tasks, todos, to-do list, what's on my plate, what do I need to do, action items",
    data: [
      { task: "draft the weekly report", done: false },
      { task: "reply to the open email", done: false },
      { task: "review the slides", done: true },
    ],
    run: (args, ctx, d) => {
      const open = d.filter((t) => !t.done).map((t) => "☐ " + t.task);
      const done = d.filter((t) => t.done).map((t) => "☑ " + t.task);
      return { text: "Open:\n" + (open.join("\n") || "— nothing open") + (done.length ? "\nDone:\n" + done.join("\n") : ""), data: { open: open.length } };
    },
  });

  // portfolio — share Nick's real work (the projects from projects.json). This
  // is NOT the substrate dash ("what's hot"): those are the synthetic week's
  // tracks. This launches a reel of the portfolio pieces and lists them so the
  // visitor can drill into one by name. DATA is the live catalog (allProjects).
  defineSkill({
    name: "portfolio",
    vocab: "show me nick's work, show me the work, portfolio, project examples, projects nick has done, what has nick worked on, what nick built, show me his projects, work samples, slideshow, show me what nick is working on, examples of his work, design work, case studies, show me the portfolio",
    data: null,
    run: () => {
      if (!allProjects.length) return { text: "the portfolio's still loading — give it a sec, then ask again.", data: { count: 0 } };
      // Reel: one hero slide per project, captioned by title. Drop it through the
      // SAME funnel as a single-project ask (present) so it leaves a persistent
      // strip behind, not just a transient lightbox. intro:false because the skill
      // already returns projectsOverview() as the spoken/rendered reply — the reel
      // is a synthetic "project" whose slides are the heroes.
      if (typeof window !== "undefined" && window.LineOneGallery && window.LineOneGallery.present) {
        const reel = allProjects
          .map((p) => ({ src: (p.slides && p.slides[0] && p.slides[0].src) || "", caption: p.title + (p.subtitle ? " — " + p.subtitle : "") }))
          .filter((s) => s.src);
        if (reel.length) {
          window.LineOneGallery.present(
            { id: "portfolio", title: "Nick's work", subtitle: "the reel — tap any piece to go deep", slides: reel },
            { launch: true, intro: false }
          );
        }
      }
      return { text: projectsOverview(), data: { count: allProjects.length } };
    },
  });
}

// ---------- CueVault capability + broker (the bouncer's client half) ----------
// The capability token minted at pair time, kept per-origin in localStorage and
// presented as a Bearer on every /api call. Cleared on unpair or on a 401
// (expired / revoked / origin mismatch), which forces a re-pair. The broker URL
// is configurable because the public github.io face must be TOLD where its
// local broker lives; same-origin local dev resolves to the same default.
const CUEVAULT_CAP_KEY = "cuevault:cap";
const CUEVAULT_BROKER_KEY = "cuevault:broker";
const CUEVAULT_BROKER_DEFAULT = "http://localhost:8200";  // the cue node -- the vault port. Fixed; not a user field.

function cuevaultCap() { try { return localStorage.getItem(CUEVAULT_CAP_KEY) || ""; } catch (e) { return ""; } }
function cuevaultSetCap(t) { try { if (t) localStorage.setItem(CUEVAULT_CAP_KEY, t); else localStorage.removeItem(CUEVAULT_CAP_KEY); } catch (e) { /* storage off */ } }
function cuevaultBroker() { try { return (localStorage.getItem(CUEVAULT_BROKER_KEY) || CUEVAULT_BROKER_DEFAULT).replace(/\/+$/, ""); } catch (e) { return CUEVAULT_BROKER_DEFAULT; } }
function cuevaultSetBroker(url) { try { if (url) localStorage.setItem(CUEVAULT_BROKER_KEY, url.replace(/\/+$/, "")); } catch (e) { /* storage off */ } }
// Self-heal a stale broker override: the port is FIXED (8200, the cue node). Any
// stored value that isn't the canonical default — e.g. a leftover :8675 (the retired
// broker) or :8000 from an old sandbox session — would silently dial a dead port.
// Clear it once at load so pairing always falls back to 8200. Guest-proof: no stale
// cache can trap anyone.
try {
  var _staleBroker = localStorage.getItem(CUEVAULT_BROKER_KEY);
  if (_staleBroker && _staleBroker.replace(/\/+$/, "") !== CUEVAULT_BROKER_DEFAULT) {
    localStorage.removeItem(CUEVAULT_BROKER_KEY);
  }
} catch (e) { /* storage off */ }

// The live cue-mem slice sent with every paired turn (layer 2 of 3: identity /
// CONTEXT / ask). Heat is the budget -- listTokens already ranks by current
// temperature, so we take the hottest warm+ tokens, cap the count, and format a
// compact block the model reads. Empty string when nothing is warm, so cascade
// simply skips the layer. Serialized here, composed server-side in cascade.py.
const CUEMEM_MIN_TEMP = 40;   // warm floor -- cold tokens are noise, not context
const CUEMEM_MAX_ITEMS = 12;  // a budget, not the whole DB
function cueMemContext() {
  let hot;
  try { hot = listTokens({ min_temp: CUEMEM_MIN_TEMP }); } catch (e) { return ""; }
  if (!hot || !hot.length) return "";
  const lines = hot.slice(0, CUEMEM_MAX_ITEMS).map(function (t) {
    const temp = Math.round(t.current_temperature || 0);
    const val = (t.value == null || t.value === "") ? "" : (": " + String(t.value));
    return "[" + temp + "°] " + (t.label || t.token_id) + val;
  });
  return "Live working context (hottest first; thermal heat = relevance):\n" + lines.join("\n");
}

// Trade a pairing code for a capability token. Throws on transport failure (no
// broker reachable); returns {ok:false,error} on a refusal the broker answered.
async function cuevaultPairRequest(code) {
  const r = await fetch(cuevaultBroker() + "/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: code }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body || !body.token) {
    return { ok: false, error: (body && body.error) ? body.error : ("status " + r.status) };
  }
  cuevaultSetCap(body.token);
  return { ok: true, ttl: body.ttl || 0 };
}

// ---------- pairing lightbox (reuses the Haberdash #pairLightbox markup) ------
function cuevaultPairStatus(text, kind) {
  const s = document.getElementById("pairStatus");
  if (s) { s.textContent = text || ""; s.dataset.kind = kind || ""; }
}

// Pairing status — drives BOTH the lightbox text AND the Monitor panel, so the
// Monitor reflects every step of the pairing experience live. `state` is one of:
// idle | pairing | connected | failed | unreachable | rejected | unpaired.
function cuevaultStatus(state, text) {
  const kind = state === "connected" ? "ok"
    : (state === "pairing" || state === "idle") ? "" : "error";
  cuevaultPairStatus(text, kind);
  cuevaultRenderPills();
  panelEmit({ kind: "pairing", state: state, text: text || "", paired: !!cuevaultCap(), broker: cuevaultBroker() });
  syncSessionChannel();  // pair/unpair rotates relevance of the hex → rekey the channel + repaint the swatch
}

// Connection pills in the drawer status row (Wander-style): a live "Connected"
// dot-pill you can click to disconnect, plus the endpoint it is paired to. When
// unpaired, a single "Connect your model" pill opens the dialog. Paired state is
// the capability token in localStorage, so it survives a refresh.
function cuevaultRenderPills() {
  const host = document.getElementById("cuevaultPills");
  if (!host) return;
  const endpoint = cuevaultBroker().replace(/^https?:\/\//, "");
  if (cuevaultCap()) {
    // The session swatch: the hex IS a color, so same-color across windows = same
    // locked network, at a glance. Shown only once the broker's fingerprint lands.
    const swatch = _sessionHex
      ? '<span class="conn-pill conn-pill--link" title="Secure session fingerprint — match this across windows">'
        + '<span class="conn-pill__dot" style="background:#' + _sessionHex + '"></span>#' + _sessionHex + '</span>'
      : "";
    host.innerHTML =
      '<button type="button" class="conn-pill conn-pill--on" id="cuevaultDisconnect" title="Disconnect from your local model">'
      + '<span class="conn-pill__dot"></span>Connected</button>'
      + '<span class="conn-pill conn-pill--link" title="Paired to your local model">' + endpoint + '</span>'
      + swatch;
    const dc = document.getElementById("cuevaultDisconnect");
    if (dc) dc.addEventListener("click", cuevaultUnpair);
  } else {
    host.innerHTML =
      '<button type="button" class="conn-pill conn-pill--off" id="cuevaultConnectPill">'
      + '<span class="conn-pill__dot"></span>Connect your model</button>';
    const c = document.getElementById("cuevaultConnectPill");
    if (c) c.addEventListener("click", (ev) => { ev.preventDefault(); cuevaultOpenPair(); });
  }
}

function cuevaultUnpair() {
  cuevaultSetCap("");
  cuevaultStatus("unpaired", "Disconnected.");
}

function cuevaultOpenPair() {
  // Safari / no-WebGPU: full paired mode wants WebGPU, so Dot hands off to Chrome
  // rather than open a pairing dialog that can't deliver the full experience. The
  // front desk (scripted floor) keeps working right here regardless. "For now" —
  // Safari pairing can be revisited once the full paired surface is WebGPU-free.
  if (typeof navigator !== "undefined" && !navigator.gpu) {
    cuevaultChromeHandoff();
    return;
  }
  const box = document.getElementById("pairLightbox");
  if (!box) return;
  const code = document.getElementById("pairCode");
  if (code) code.value = "";
  cuevaultPairStatus("", "");
  var _ep = box.querySelector(".cuevault-pair__endpoint");
  if (_ep) _ep.textContent = "connecting to " + cuevaultBroker().replace(/^https?:\/\//, "");
  // Haberdash .dialog hides via CSS `:not([data-open])` — an empty inline display
  // does NOT reveal it. Set inline flex (overrides the stale inline:none) AND the
  // data-open hook (satisfies the contract + runs the enter motion).
  box.style.display = "flex";
  box.setAttribute("data-open", "true");
  if (code) setTimeout(() => code.focus(), 60);
}

// Graceful Chrome hand-off for browsers without WebGPU (Safari). Dot stays in
// character — staff telling you where the full service lives — and best-effort
// copies the page link. Reuses the chat card + sound/voice path; no dialog.
function cuevaultChromeHandoff() {
  try { if (navigator.clipboard && location && location.href) navigator.clipboard.writeText(location.href); } catch (e) { /* best-effort */ }
  const url = (typeof location !== "undefined" && location.href) ? location.href : "this page";
  const msg = "Pairing runs in Chrome. Full mode needs WebGPU, and Safari isn't wired for it yet — "
    + "so I'll hold the front desk right here. Open Line One in Chrome or Edge to connect:\n" + url;
  appendCard("assistant", msg, null);
  try { chime("ping"); } catch (e) {}
  try { setState("ready"); } catch (e) {}
}

function cuevaultClosePair() {
  const box = document.getElementById("pairLightbox");
  if (box) box.style.display = "none";
}

async function cuevaultSubmitPair() {
  const codeEl = document.getElementById("pairCode");
  const code = (codeEl && codeEl.value || "").trim();
  if (!code) { cuevaultPairStatus("Enter your code.", "error"); return; }
  cuevaultStatus("pairing", "Connecting…");
  try {
    const res = await cuevaultPairRequest(code);
    if (res.ok) { cuevaultStatus("connected", "Connected."); setTimeout(cuevaultClosePair, 750); }
    else { cuevaultStatus("failed", res.error || "Wrong code."); }
  } catch (err) {
    cuevaultStatus("unreachable", "Can't reach your model at " + cuevaultBroker().replace(/^https?:\/\//, "") + " — is it running?");
  }
}

function cuevaultWirePair() {
  cuevaultRenderPills();  // initial render reflecting the stored capability token
  const box = document.getElementById("pairLightbox");
  if (!box) return;
  const submit = document.getElementById("pairSubmitBtn");
  const cancel = document.getElementById("pairCancelBtn");
  const close = document.getElementById("pairClose");
  const backdrop = document.getElementById("pairBackdrop");
  if (submit) submit.addEventListener("click", cuevaultSubmitPair);
  [cancel, close, backdrop].forEach((el) => { if (el) el.addEventListener("click", cuevaultClosePair); });
  box.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); cuevaultSubmitPair(); }
    else if (ev.key === "Escape") { cuevaultClosePair(); }
  });
}

function registerTools() {
  for (const name in SIMPLE_TOOLS) {
    defineTool(name, {
      description: SIMPLE_TOOLS[name],
      inputSchema: NO_ARGS,
      handler: () => ({ text: responseFor(name), data: {} }),
    });
  }

  // pair — the bouncer's handshake. Takes the code printed in the broker console
  // and trades it for a capability token, which the broker binds to THIS origin.
  // The code is the disposable that travels; the model and vault never do.
  defineTool("pair", {
    description: "pair this web face with the local CueVault broker using the code printed in the broker console (unlocks deep_infer)",
    inputSchema: {
      type: "object",
      properties: { code: { type: "string", description: "the pairing code, e.g. ABCD-EFGH" } },
      required: ["code"],
    },
    handler: async (args) => {
      const code = String((args && args.code) || "").trim();
      if (!code) return { text: "Paste the pairing code from the broker console: pair: XXXX-XXXX", data: { ok: false } };
      try {
        const res = await cuevaultPairRequest(code);
        if (!res.ok) return { text: "Pairing failed — " + res.error + ".", data: { ok: false } };
        const hrs = Math.round((res.ttl || 0) / 3600);
        return { text: "Paired with the local broker — the big model is unlocked for ~" + hrs + "h. Try: deep: <your prompt>", data: { ok: true } };
      } catch (e) {
        return { text: "No broker to pair with. Start the CueVault broker on this machine first.", data: { ok: false, connected: false } };
      }
    },
  });

  // unpair — forget the capability on this device. The broker keeps its copy
  // until it expires, but this face can no longer present it.
  defineTool("unpair", {
    description: "forget the local CueVault pairing on this device (locks deep_infer)",
    inputSchema: NO_ARGS,
    handler: () => { cuevaultSetCap(""); cuevaultStatus("unpaired", "Unpaired."); return { text: "Unpaired. deep_infer is locked until you pair again.", data: { ok: true } }; },
  });

  // deep_infer — the CueVault door, now gated by the bouncer. Presents the
  // capability token; on 401 it drops the token and asks for a re-pair. Only
  // works when the local broker is running; on public Pages the fetch fails and
  // we say so plainly rather than fake a reply (source-fidelity).
  defineTool("deep_infer", {
    description: "send a prompt to the bigger local model (Qwen via the local CueVault broker) for heavyweight reasoning or long-form writing; the exchange is saved to the local vault. Requires pairing first.",
    inputSchema: {
      type: "object",
      properties: { prompt: { type: "string", description: "the full prompt for the big model" } },
      required: ["prompt"],
    },
    handler: async (args) => {
      const prompt = String((args && args.prompt) || "").trim();
      if (!prompt) return { text: "Give me a prompt for the big model.", data: { ok: false } };
      const token = cuevaultCap();
      if (!token) {
        cuevaultStatus("unpaired", "Not connected — pair to unlock deep_infer.");
        return { text: "The big model is operator-only — pair first (the Connect pill) to unlock it.", data: { ok: false, paired: false } };
      }
      try {
        // A card-hosted model streams off the SD card -- the first reply can take
        // minutes. Say so on the drawer status so the wait never looks like a hang.
        setModelLabel("warming up the local model…");
        // Push the live cue-mem slice alongside the ask. The broker keeps the
        // raw prompt for the vault take; cascade composes instructions + context
        // + prompt. Omitted when nothing is warm.
        const context = cueMemContext();
        // front:true -- deep_infer is the big-model escalation, so ask the NODE to
        // front a model (the cue cascade: Claude when the dial is on, else the hub).
        // A face that omits front stays browser-local; this one opts in.
        const payload = context ? { prompt: prompt, context: context, front: true } : { prompt: prompt, front: true };
        const r = await fetch(cuevaultBroker() + "/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
          body: JSON.stringify(payload),
        });
        if (r.status === 401) {
          cuevaultSetCap("");
          cuevaultStatus("rejected", "Pairing expired — re-pair to unlock deep_infer.");
          const b = await r.json().catch(() => ({}));
          return { text: "The pairing expired (" + ((b && b.error) || "401") + ") — re-pair with the Connect pill to unlock the big model.", data: { ok: false, paired: false } };
        }
        const body = await r.json().catch(() => ({}));
        if (!r.ok || !body || typeof body.reply !== "string") {
          const why = (body && body.error) ? body.error : ("status " + r.status);
          return { text: "The big model didn't answer — " + why + ".", data: { ok: false } };
        }
        // A successful round-trip confirms the pairing is live.
        cuevaultStatus("connected", "Connected · deep_infer answered.");
        // Surface any C2D2 tools the model called, hottest-first, as a dim lead
        // line so the agent loop is visible, not hidden behind the prose.
        const names = (body.tools_used || []).map(function (t) { return t && t.name; }).filter(Boolean);
        // Tools + model are NON-VERBAL: they move to the metadata layer, out of the
        // spoken reply. No "landed in vault" tail (paired replies aren't persisted
        // as raw takes anymore — the summary-token pool is the memory).
        lastReplyMeta = { kind: "paired", model: body.model || "", tools: names };
        return { text: body.reply, data: { ok: true, model: body.model, tools_used: body.tools_used } };
      } catch (e) {
        cuevaultStatus("unreachable", "Can't reach your model at " + cuevaultBroker().replace(/^https?:\/\//, "") + ".");
        return {
          text: "Couldn't reach the local model at " + cuevaultBroker().replace(/^https?:\/\//, "") + ". Start it on your machine, then connect.",
          data: { ok: false, connected: false },
        };
      } finally {
        clearModelLabel();
      }
    },
  });

  defineTool("status_on", {
    description: "full status of one track (project) or routine by name",
    inputSchema: NAME_ARG,
    handler: (args) => {
      const project = findProjectByName(args.name);
      if (project) {
        const note = latestNoteFor(project);
        const text =
          project.name + " · " + (project.completion || 0) + "% complete · " +
          "today's heat " + Math.round(todayHeatFor(project)) + " · " +
          "week heat " + Math.round(weekHeatFor(project)) +
          (note ? " · latest note: \"" + note.body + "\"" : " · no notes yet");
        return { text: text, data: { kind: "project", found: true, name: project.name, completion: project.completion } };
      }
      // Not a project? It might be a routine — "how's yoga" should just work.
      const routine = findRoutineByName(args.name);
      if (routine) {
        return { text: formatRoutineStatus(routine), data: { kind: "routine", found: true, name: routine.name } };
      }
      return {
        text: responseFor("status_on_unknown", { name: args.name }) ||
          fillSlots("Unknown track '{{name}}'.", { name: args.name }),
        data: { found: false, name: args.name },
      };
    },
  });

  defineTool("routine_status", {
    description: "weekly status of one routine by name (today state + week strip + streak)",
    inputSchema: NAME_ARG,
    handler: (args) => {
      const routine = findRoutineByName(args.name);
      if (!routine) {
        const names = ((substrate && substrate.routines) || []).map((r) => r.name).join(", ");
        return {
          text: "No routine called '" + args.name + "'. Routines: " + (names || "none") + ".",
          data: { found: false, name: args.name },
        };
      }
      return { text: formatRoutineStatus(routine), data: { found: true, name: routine.name } };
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

  defineTool("add_note", {
    description: "write a note onto a project's pipeline card (args: project name, note body)",
    inputSchema: NOTE_ARGS,
    handler: (args) => {
      const project = findProjectByName(args.project);
      if (!project) {
        const names = activeProjects().map((p) => p.name).join(", ");
        return { text: "No track called '" + (args.project || "") + "'. Tracks: " + (names || "none") + ".", data: { ok: false } };
      }
      if (!args.body || !String(args.body).trim()) {
        pendingNote = { project: project.tag, name: project.name };
        return { text: "what should the note on " + project.name + " say?", data: { ok: false, pending: true } };
      }
      const note = addNoteToProject(project, args.body, "cue-vox");
      return {
        text: "noted on " + project.name + ": “" + note.body + "” — open the pipeline to see it land.",
        data: { ok: true, node_id: project.tag, note_id: note.id },
      };
    },
  });

  defineTool("project_details", {
    description: "fuller report on one project — status plus a read-out and summary of its notes (use when the visitor asks for details, the rundown, the notes, or more on a project)",
    inputSchema: NAME_ARG,
    handler: async (args) => {
      const project = findProjectByName(args.name);
      if (!project) {
        const names = activeProjects().map((p) => p.name).join(", ");
        return { text: "No track called '" + (args.name || "") + "'. Tracks: " + (names || "none") + ".", data: { found: false } };
      }
      return { text: await projectDetailsReport(project), data: { found: true, name: project.name } };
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

  registerSkills(); // skill = vocab + data bundles, defined alongside the tools
  log.boot("tools registered · " + listTools().map((t) => t.name).join(", "));
}

// Map a user message to a tool call: the deterministic router picks the tool
// and fills its args; anything unrecognized routes to `converse`.
function routeToTool(text) {
  // CueVault bouncer + door, deterministic so they fire every time:
  //   "pair: <code>"   trades the broker's code for a capability token
  //   "unpair"         forgets the capability on this device
  //   "deep: <prompt>" routes to the bigger local model (gated by the capability)
  // deep_infer / pair / unpair are also real tools the in-browser model can pick.
  const pairM = /^\s*pair:\s*([\s\S]+)$/i.exec(text || "");
  if (pairM && pairM[1].trim()) return { tool: "pair", args: { code: pairM[1].trim() } };
  if (/^\s*unpair\s*$/i.test(text || "")) return { tool: "unpair", args: {} };
  const deepM = /^\s*deep:\s*([\s\S]+)$/i.exec(text || "");
  if (deepM && deepM[1].trim()) return { tool: "deep_infer", args: { prompt: deepM[1].trim() } };

  // Soften the opener first so politeness ("please", "can you …") never blocks a
  // tool. The original text still reaches the model in the converse fallback.
  const t = stripPolitePrefix(text);

  // "note on <project>: <body>" — recognized before the generic intent router.
  const noteCmd = parseNoteCommand(t);
  if (noteCmd) return { tool: "add_note", args: { project: noteCmd.project, body: noteCmd.body } };

  // "details on <project>" (and variants) — fuller report with note summary.
  const detailsCmd = parseDetailsCommand(t);
  if (detailsCmd) return { tool: "project_details", args: { name: detailsCmd.project } };

  // Portfolio: any dumb variation of "show me nick's work / project examples".
  // Guarded by !detectProject so a NAMED ask ("show me cognixion") drills into
  // that one project instead of the whole-portfolio reel. This is the real
  // portfolio, distinct from the substrate dash ("what's hot").
  if (hasTool("portfolio") && PORTFOLIO_RE.test(t) && !detectProject(t)) {
    return { tool: "portfolio", args: {} };
  }

  const { intent, arg } = detectIntent(t);
  if (intent === "unknown" || !hasTool(intent)) {
    return { tool: "converse", args: { text: text } };
  }
  if (intent === "status_on" || intent === "add_track" || intent === "routine_status") {
    return { tool: intent, args: { name: arg || "" } };
  }
  return { tool: intent, args: {} };
}

// ---------- query front door: soften variance, then filter to a service ----------
//
// Every input is a QUERY first. We normalize its variance into a canonical form
// and decide which service handles it. Deterministic regex is the cheap
// fast-path; the 0.5B softens variance for everything it doesn't catch. The
// canonical form is the cache key, so paraphrases collapse to one DB entry.
const SIMPLE_KEY = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

// Greetings / smalltalk / capability asks must NEVER route to a live-data tool.
// The 0.5B over-eagerly picks tools ("hi" → what_should_i_push_on); this guard
// is deterministic and reliable, so those go straight to the chat service.
// "help" is intentionally excluded — it's a registered tool with a deterministic
// answer and must reach the regex router, not be caught here as smalltalk.
const SMALLTALK = /^\s*(hi|hey|hello|yo|sup|thanks?|thank you|ok(?:ay)?|cool|nice|great|who are you|what (?:can|else can) you do|what do you do|what are you|how are you|good (?:morning|afternoon|evening)|test(?:ing)?)\b/i;

// A PURE greeting/ack — the WHOLE message is a hello (end-anchored, so "hello,
// what's hot" still routes to the tool). These never need the model: a greeting
// is answered from the scripted bank, instantly, even before the engine has
// finished loading and on devices without WebGPU. Dumb-by-design: don't spend
// inference on "hi".
const GREETING = /^\s*(?:hi|hey|hello|hiya|howdy|yo|sup|greetings|good (?:morning|afternoon|evening)|how are you|how'?s it going|what'?s up|thanks?|thank you|ok(?:ay)?|cool|nice|great|test(?:ing)?)[\s!.,?]*$/i;

// A pure closing beat — praise, thanks, or acknowledgment — as the WHOLE
// message (one or more chained: "ok cool i see", "cool thats great. thanks").
// Anchored, so a closer carrying a real question ("great, but why…") or an
// intensifier that leads into one ("cool so what happens next") does NOT match
// and stays a discussion turn. Built from parts for legibility. Discuss-only.
const _CLOSER_PRAISE = "great|good|cool|nice|awesome|amazing|perfect|sweet|lovely|wonderful|excellent|brilliant|beautiful|fantastic|helpful|solid|neat";
const PIECE_CLOSER_RE = new RegExp("^(?:\\s*(?:" + [
  "ok(?:ay)?|thanks?|thank you|thx|ty|cheers",
  "got it|gotcha|i see|i get it|makes sense|well done|nice one|nice work|good(?: stuff| one)?",
  "love (?:it|this|that)|yeah|yea|yep|yup|oh|ah|haha|lol|wow",
  "done|i'?m done|that'?s (?:it|enough|all)|stop|no more|move on|enough",      // explicit exit
  _CLOSER_PRAISE,                                                              // bare adjective
  "(?:really|so|very|pretty|super|quite|real)\\s+(?:" + _CLOSER_PRAISE + ")",  // intensified praise
  "(?:that'?s|that was|this is|this was)\\s+(?:really |so |very |pretty |super )?(?:" + _CLOSER_PRAISE + ")",
].join("|") + ")\\b[\\s,.!?]*)+$", "i");

// Assent to the reintegration offer — return/agreement phrases ("ok let's get
// back to the story", "sure, back to it", "sounds good", "hit play"). Only acted
// on while the nudge is pending; a real question falls through and stays grounded.
const PIECE_ASSENT_RE = /^(?:\s*(?:ok(?:ay)?|sure|yes|yeah?|yep|yup|fine|alright|right|sounds good|good idea|will do|go ahead|go back(?: to (?:it|the story))?|please do|let'?s|back to (?:it|the story|listening|the book|reading)|get back(?: to (?:it|the story))?|move on|continue|resume|keep (?:listening|reading|going|playing)|play(?: it)?|hit play)\b[\s,.!]*)+$/i;

// An EXPLICIT resume/play command — "resume", "play", "go back", "ok lets go
// back". Unambiguous transport intent, so it kicks the resume directly, offer
// pending or not (unlike the offer-gated assent, which guards bare "ok").
const PIECE_RESUME_RE = /^(?:\s*(?:ok(?:ay)?|sure|yeah?|yep|alright|right|please|let'?s|go)\s+)*(?:resume(?:\s+(?:audio|playback|the story|it))?|play(?:\s+it)?|un-?pause|hit play|roll(?:\s+it)?|go back(?:\s+to\s+(?:it|the story))?|back to (?:it|the story|listening|reading))[\s,.!]*$/i;

// Prefer the 1.5B reviser for softening once it's online — it's a much better
// classifier/normalizer than the 0.5B. Until then the 0.5B does it.
function softenModel() {
  if (inferenceStreams && inferenceStreams.largeReady && inferenceStreams.large) return inferenceStreams.large;
  return modelHandle;
}

async function modelSoften(rawText) {
  const model = softenModel();
  if (!model || model.scriptedOnly) return null;
  const menu = listTools().filter((t) => t.name !== "converse").map((t) => t.name).join(", ");
  const messages = [
    { role: "system", content:
      "Normalize the user's message into a canonical query and route it. Output ONLY JSON: " +
      "{\"canonical\":\"...\",\"tool\":\"...\"}.\n" +
      "canonical = the core ask, lowercase, no greetings/filler.\n" +
      "tool = exactly one of [" + menu + "] ONLY if the message clearly wants that live data; otherwise \"null\".\n" +
      "Examples:\n" +
      "\"hey so what's heating up today?\" => {\"canonical\":\"what is hot today\",\"tool\":\"whats_hot\"}\n" +
      "\"can you explain entropy simply\" => {\"canonical\":\"explain entropy\",\"tool\":\"null\"}\n" +
      "\"what should i be working on\" => {\"canonical\":\"what should i push on\",\"tool\":\"what_should_i_push_on\"}\n" +
      "\"hi there\" => {\"canonical\":\"greeting\",\"tool\":\"null\"}" },
    { role: "user", content: rawText },
  ];
  let raw;
  try { raw = await model.generate(messages, { temperature: 0.0, max_tokens: 50 }); }
  catch (e) { return null; }
  try {
    const m = (raw || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    const obj = JSON.parse(m[0]);
    const canonical = typeof obj.canonical === "string" ? SIMPLE_KEY(obj.canonical) : "";
    let tool = (obj.tool && typeof obj.tool === "string") ? obj.tool.trim() : "";
    if (tool === "null" || tool === "none" || tool === "converse" || !hasTool(tool)) tool = "";
    return { canonical, tool };
  } catch (e) { return null; }
}

async function softenInput(rawText) {
  const raw = (rawText || "").trim();
  // 1. Deterministic chat-guard: smalltalk/greetings/capability → chat, no tool.
  if (SMALLTALK.test(raw)) {
    return { canonical: SIMPLE_KEY(raw), service: "chat", route: "chat", via: "smalltalk" };
  }
  // 2. Regex fast-path: obvious grounded commands route for free.
  const quick = routeToTool(raw);
  if (quick.tool !== "converse") {
    return { canonical: SIMPLE_KEY(raw), service: quick.tool, route: "tool", tool: quick.tool, args: quick.args, via: "regex" };
  }
  // 3. Model softens the rest: canonical query + optional tool filter.
  const p = await modelSoften(raw);
  if (p) {
    if (p.tool) return { canonical: p.canonical || SIMPLE_KEY(raw), service: p.tool, route: "tool", tool: p.tool, args: {}, via: "model" };
    if (p.canonical) return { canonical: p.canonical, service: "chat", route: "chat", via: "model" };
  }
  return { canonical: SIMPLE_KEY(raw), service: "chat", route: "chat", via: "fallback" };
}

async function generateReply(userText) {
  // Default this turn to a conversational reply; the branches below upgrade it
  // to "system" (form acks) or "tool" (grounded data) so the persona pass can
  // read the room. Reset first so a prior turn's kind never leaks forward.
  replyMeta = { kind: "chat", tool: null };
  lastReplyMeta = null;   // non-verbal layer, refilled per path below

  // Onboarding state machine still takes priority — it's a one-shot beat, not
  // a routed tool.
  if (onboardingPhase === "awaiting_project_name") {
    onboardingPhase = "done";
    replyMeta.kind = "system";
    const { name } = fireFieldRoundTrip(userText);
    const ack =
      (fallback &&
        fallback.field_round_trip &&
        fallback.field_round_trip.ack_template) ||
      "Filed {{name}}.";
    return ack.replace("{{name}}", name);
  }

  // Awaiting the body of a note we already named the project for. The next
  // message IS the note (unless it's a cancel).
  if (pendingNote) {
    replyMeta.kind = "system";
    const pend = pendingNote;
    pendingNote = null;
    const body = (userText || "").trim();
    if (!body || /^(?:nevermind|never mind|cancel|forget it|scrap (?:that|it)|no thanks?|stop)\b/i.test(body)) {
      return "okay, no note added.";
    }
    const proj = findProjectByTag(pend.project);
    if (!proj) return "couldn't find " + pend.name + " anymore — no note added.";
    const note = addNoteToProject(proj, body, "cue-vox");
    return "noted on " + proj.name + ": “" + note.body + "” — open the pipeline to see it land.";
  }

  // Standing instruction set by typing ("always …", "from now on …", "set
  // instructions: …"). Store it as the behavior setting; applyDirective then
  // honors it on every subsequent reply (and on this confirmation too).
  const standing = captureStandingInstruction(userText);
  if (standing) {
    replyMeta.kind = "system";
    setStandingInstruction(standing);
    return pickVaried([
      "Got it — standing instruction set: \"" + standing + "\". I'll honor it in every reply.",
      "Locked in: \"" + standing + "\". I'll apply that to everything from here on.",
      "Noted as a standing order: \"" + standing + "\".",
    ], "instr_set");
  }

  // Praise / thanks / a closing beat MID-DISCUSSION ("this is great", "thanks",
  // "ok cool i see"): accept it warmly and reintegrate to the story, rather than
  // treating it as a question or a bare greeting. Deterministic — no model — and
  // it ends the Discuss session cleanly. Only fires inside a live session.
  if (_pieceMoment && _pieceMoment.excerpt && PIECE_CLOSER_RE.test(userText)) {
    disengagePiece();
    replyMeta.kind = "system";
    return pickVaried([
      "That's good to hear — let's drop back in and keep going.",
      "Glad it lands. Let's get back to the story.",
      "Nice — let's pick it back up where you left off.",
      "Good to hear. Back into it — let's see where it goes.",
    ], "piece_closer");
  }

  // Explicit resume/play command — kick the audio back directly, offer or not.
  // "resume", "play", "go back", "ok lets go back". Announce, then roll.
  if (_pieceMoment && _pieceMoment.excerpt && PIECE_RESUME_RE.test(userText)) {
    disengagePiece();
    replyMeta.kind = "system";
    setTimeout(function () { _tapeTransport("play"); _tapeFocus(); }, 1300);
    return pickVaried([
      "Resuming audio…",
      "Ok — resuming audio…",
      "Rolling the tape back…",
    ], "piece_resume");
  }

  // Assent to the reintegration OFFER: while the "back to the story?" nudge is
  // pending, a return/agreement reply ratifies it → disengage to listening. A
  // real question declines it and stays grounded (falls through below). Fail-safe:
  // an unrecognized assent just keeps discussing — never an accidental eviction.
  if (_pieceMoment && _pieceMoment.excerpt && _tapeDeck && (_tapeDeck.offered || _tapeDeck.commitPrompted) && PIECE_ASSENT_RE.test(userText)) {
    disengagePiece();
    replyMeta.kind = "system";
    // Announce first, THEN resume — the audio waits for the "resuming" beat so it
    // doesn't jump in under the words. A handoff, not a jump-cut.
    setTimeout(function () { _tapeTransport("play"); _tapeFocus(); }, 1300);
    return pickVaried([
      "Ok — resuming audio…",
      "Resuming audio…",
      "Right — rolling the tape back…",
    ], "piece_assent");
  }

  // Pure greeting/ack — answer from the scripted bank, no model. This is the
  // first thing a visitor types, and it must work the instant the page loads
  // (engine still downloading) and on devices without WebGPU. A greeting is not
  // a substrate query, so it never reaches the "unknown" fallback.
  if (GREETING.test(userText)) {
    inquiry.reset(); // greeting = topic shift; drop any open inquiry frame
    return responseFor("greeting") || "Hey — try \"what's hot\" or \"help\".";
  }

  // Portfolio: let a visitor ask about the work flat out — no "Discuss" needed.
  // A named/category mention grounds the model on that project (sticky, so
  // follow-ups stay on it); a broad "show me his work" lists the catalog.
  // A project named/categorized by the visitor grounds the model on it (sticky
  // for follow-ups); a "show/see" verb also launches its slideshow. The broad
  // "show me the portfolio" ask is handled by the portfolio skill via the router.
  const mentioned = detectProject(userText);
  if (mentioned) {
    activeProject = mentioned; // sticky grounding for this turn and follow-ups
    // An explicit "show me X" is a request to SEE the work — run the gallery drop
    // (persistent strip + launched slideshow) and let Line One frame it in voice.
    // We pass intro:false and RETURN introFor() as this turn's reply, so the intro
    // flows through the normal reply renderer (one card, not two) and the strip
    // stays behind after the lightbox closes. A bare mention with no show-verb
    // just grounds the model and falls through to the questions pipeline.
    if (SHOW_INTENT.test(userText)
        && typeof window !== "undefined" && window.LineOneGallery && (mentioned.slides || []).length) {
      const lead = window.LineOneGallery.introFor(mentioned);
      window.LineOneGallery.present(mentioned, { launch: true, intro: false });
      return lead;
    }
  }

  // Reflex layer (the pre-ChatGPT brain): deterministic, in-character canned
  // replies for the predictable long tail — the pokes people type AT a bot
  // ("are you a robot?", "tell me a joke") and the awkward edge cases
  // (gibberish, exact repeats, hostility). Gated on `grounded` so a poke regex
  // can NEVER swallow a real substrate command — "what's hot" always wins.
  const grounded = routeToTool(userText).tool !== "converse";
  // Project mode (arrived via ?project=): the visitor is here to talk about ONE
  // project, so every substantive turn is a question about it. Skip the reflex
  // deflections — they exist for the aimless long tail typed AT a bot, and here
  // they'd swallow real questions ("can you answer questions about this?" →
  // "what're you trying to do?"). The grounded pipeline answers instead.
  const inProject = !!activeProject;
  // A tape-deck "Discuss" session is project mode's twin: every turn is a
  // question about the passage they're listening to, so it must reach the
  // grounded pipeline (lineOnePreamble carries the transcript). Without this,
  // the reflex/inquiry deflections below swallow real questions as long-tail.
  const inPiece = !!(_pieceMoment && _pieceMoment.excerpt);
  if (!inProject && !inPiece) {
    const reflexReply = reflex.match(userText, { lastText: lastUserText, grounded: grounded });
    if (reflexReply) {
      log.info("reflex hit · canned in-character reply (no model)");
      return reflexReply;
    }
  }

  // Inquiry policy — the "pattern of inquiry." A turn that's neither a tool nor a
  // question about Nick gets CURIOUS instead of dumping a model answer: open or
  // continue a bounded inquiry frame (1–3 dumb-but-curious madlibs, ~3 things
  // tracked WITH the human), then converge to "get with Nick." Tools and
  // about-Nick questions break the frame and fall through to the pipeline (which
  // answers them, grounded). This is deterministic — no model — which is the tell.
  const aboutNick = /\b(nick|cottrell|brand magical|bad ?sci-?fi|badscifi|what (?:do|does) (?:you|he) do|what is this|work with|hire|your (?:background|experience|work|portfolio))\b/i.test(userText);
  if (grounded || aboutNick || inProject || inPiece) {
    inquiry.reset(); // topic shift / project / discuss mode — let the pipeline answer
  } else {
    const q = inquiry.step(userText);
    if (q) { log.info("inquiry · dumb-but-curious (no model)"); return q; }
    // Inquiry bailed (too thin to even reflect) → falls through to scripted deflect.
  }

  // The reply path IS the infer/ pipeline now: ingress (rate → route gate →
  // tag) → flux retrieve → realtime (1.5B) or tool → egress → crystallize.
  // Wrapped so the pipeline can NEVER break the chat — any throw or empty
  // answer degrades to a scripted reply and the chat keeps running.
  // CONTINUITY — resolve a pronoun follow-up against the recent topic before
  // the pipeline runs. Gated on a pronoun, so self-contained queries are never
  // touched. The resolved query then routes/caches normally.
  const r0 = inferResolve.resolve(userText, lastTopic);
  const queryText = r0.text;
  if (r0.followup) console.log("[resolve] \"" + userText + "\" → \"" + queryText + "\" (topic: " + lastTopic + ")");

  // Discuss turns STREAM: open with a graceful-chain beat ("checking…"), render
  // the reading token-by-token behind it (kills dead air), cursor on the tail.
  // Falls through to the normal pipeline if streaming is unavailable or empty.
  if (inPiece && inferEngine && typeof inferEngine.generateStream === "function"
      && modelHandle && !modelHandle.scriptedOnly) {
    const streamed = await streamGrounded(queryText);
    if (streamed && streamed.trim()) { replyMeta.streamed = true; return streamed; }
    // streaming failed / empty → fall through to the pipeline (non-streamed)
  }

  try {
    // A Discuss session pins every turn to the grounded realtime lane (1.5B +
    // transcript): no tool routing, no 0.5B fast lane, no cache — so follow-ups
    // ("how does she react?") stay on the passage instead of hitting a track
    // tool or babbling generically. We assume piece-mode for the whole window.
    // NEVER HANG: race the pipeline against a cap. On a no-WebGPU browser the
    // engine rejects fast, but a stray fetch/embed inference could still stall;
    // the timeout rejects into the catch below → scripted floor + ready.
    const res = await withTimeout(pipeline.run(queryText, {
      tools: inPiece ? {} : pipelineTools(queryText),
      regexRoute: inPiece ? null : routeToTool,
      systemPreamble: inPiece ? pieceDiscussPreamble() : lineOnePreamble(),
      forceRoute: inPiece ? "realtime" : undefined,
      expansive: inPiece,   // a reading deserves 2–4 real sentences, not a terse core
    }), REPLY_TIMEOUT_MS, "pipeline.run");
    res.resolved = r0.followup ? { from: userText, to: queryText } : null;
    const d = res.decision || {};
    console.log("[reply] " + res.source + (res.hit ? "·cache" : "") + " · route=" + d.route + " r" + d.rating + " #" + (d.tags || []).join(",") + " · " + (res.reply || "").length + " chars");
    panelServed(res); // push to the Inference panel
    // Update the topic ONLY on a self-contained chat turn (not a follow-up, not
    // a tool, not smalltalk) — keeps the subject stable across a follow-up thread.
    if (!r0.followup && (d.via === "0.5b" || d.via === "fallback") && d.canonical) lastTopic = d.canonical;
    // A grounded tool result is data — persona keeps its hands off it.
    if (d.tool) replyMeta = { kind: "tool", tool: d.tool };
    // Non-verbal layer for the local path: the decision's shorthand trace.
    lastReplyMeta = { kind: "local", via: d.via, route: d.route, r: d.rating,
                      tags: (d.tags || []).slice(0, 4), tool: d.tool };
    if (res.reply && res.reply.trim()) return res.reply;
    log.warn("pipeline returned empty — scripted fallback");
  } catch (e) {
    log.error("pipeline.run threw — scripted fallback", e);
  }
  return scriptedReply(userText);
}

// Build the pipeline's tool map from the existing MCP-shaped registry: each
// grounded tool wraps callTool and returns its text. `converse` is excluded —
// the pipeline's realtime stage IS the conversational path now. Closes over the
// current userText so arg-parsing tools still get their context.
function pipelineTools(userText) {
  const map = {};
  const paired = !!cuevaultCap();
  for (const t of listTools()) {
    if (t.name === "converse") continue;
    // Front desk (chill zero-trust): the big-model door is operator-only.
    // Unpaired public never gets it offered — the receptionist floor just
    // answers, and no pairing panel is ever shoved at a visitor.
    if (t.name === "deep_infer" && !paired) continue;
    map[t.name] = async (args) => {
      const r = await callTool(t.name, args || {}, { userText: userText });
      return r && r.ok && r.result && r.result.text != null ? r.result.text : "";
    };
  }
  return map;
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

// The concise toggle is a binary demo switch: it flips the whole verbosity
// posture so the on/off difference is dramatic and obvious, not a subtle nudge.
// ON  → one clipped sentence. OFF → a full, generous paragraph. Returns the
// VOICE length line to use. When the token has gone cold (idle a long time) it
// falls back to a neutral middle so the chat still reads sanely.
function verbosityDirective() {
  const s = settingsState();
  if (!heatLabel(s.concise.heat)) {
    return "- Length: a sentence or two — calm and observant.";
  }
  if (s.concise.on) {
    return "- Length: answer in ONE short sentence. No preamble, no list, no elaboration, no follow-up question — clipped and direct.";
  }
  // OFF → expansive. Give the small model a structure to fill, not just a number;
  // scaffolding is what makes a 0.5B reliably produce a coherent long answer.
  return [
    "- Length: answer in a full, generous paragraph — AT LEAST four or five sentences. Never one-liners.",
    "- Structure: open with a direct answer, then two or three sentences of context, reasoning, or texture, then a short reflective closing thought. Let it breathe.",
  ].join("\n");
}

// The generation profile the concise switch implies. max_tokens is a real
// ceiling (the prompt alone won't lengthen a 0.5B), temperature loosens for
// expansive prose, and minChars is the floor that triggers an expansion pass.
function verbosityProfile() {
  const s = settingsState();
  const warm = heatLabel(s.concise.heat);
  if (warm && s.concise.on) return { mode: "concise", maxTokens: 80, temperature: 0.3, minChars: 0 };
  if (warm && !s.concise.on) return { mode: "expansive", maxTokens: 440, temperature: 0.6, minChars: 260 };
  return { mode: "neutral", maxTokens: 180, temperature: 0.4, minChars: 0 };
}

// Small models stop early even when told to elaborate. When expansive mode comes
// back too short, seed a second pass with the short answer and ask for a fuller
// paragraph; keep whichever is longer. One extra inference, only when needed.
async function expandReply(shortText, userText, vp) {
  if (!modelHandle || modelHandle.scriptedOnly) return shortText;
  const messages = [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: userText },
    { role: "assistant", content: shortText },
    { role: "user", content: "That's too short. Rewrite it as a full, flowing paragraph of at least four or five sentences — keep the same point, but add context, reasoning, and a closing thought. Plain prose, no lists." },
  ];
  try {
    const longer = (await modelHandle.generate(messages, { temperature: vp.temperature, max_tokens: vp.maxTokens }) || "").trim();
    if (longer && longer.length > shortText.length) {
      log.info("expansive · expanded " + shortText.length + " → " + longer.length + " chars");
      return longer;
    }
  } catch (e) {
    log.warn("expansion pass failed, keeping short answer", e);
  }
  return shortText;
}

// The custom-instruction directive, weighted by heat. For a small model the
// lever isn't a label it ignores — it's salience. buildSystemPrompt hoists this
// to the TOP of the prompt and repeats it as the FINAL line before generation
// (primacy + recency), phrased as an explicit override. Returns null when there
// is no instruction or it has gone cold.
// Detect a typed standing instruction. Returns the instruction text, or null.
// Conservative triggers so normal queries don't get captured.
function captureStandingInstruction(text) {
  const t = (text || "").trim();
  if (!t || t.length > 240) return null;
  // Explicit setters: "set instructions: X" / "your instructions are X"
  let m = t.match(/^(?:set\s+(?:your\s+)?instructions?|your\s+instructions?|standing\s+(?:order|instruction)s?)\s*(?:to|are|is|:)\s*(.+)$/i);
  if (m) return m[1].trim();
  // "from now on, X"
  m = t.match(/^from now on[,:]?\s+(.+)$/i);
  if (m) return m[1].trim();
  // Imperative standing orders — keep the whole phrase as the instruction.
  if (/^(?:always|never|make sure (?:you|to)\b|be sure to\b|remember to\b|remember that\b)/i.test(t)) return t;
  return null;
}

// Write the standing instruction into the behavior setting token (stable id,
// so it overwrites + reheats the same token the lightbox edits).
function setStandingInstruction(text) {
  createToken({
    label: SETTING_LABELS.ctx_setting_instructions || "custom_instructions",
    value: text,
    type: "text_input",
    tags: ["setting"],
    visibility: "shared",
    base_temp: 85,
    half_life_hours: settingHalfLife("ctx_setting_instructions"),
  });
  log.beat("standing instruction set · \"" + text + "\"");
}

// Apply the user's standing instruction to a finished reply — every reply,
// regardless of whether it came from a grounded tool, the model, or the
// scripted fallback. Triggered by the instruction TEXT (not heat): an "ALWAYS …"
// order means always. Rewrites via the model with a hard fact-preservation
// constraint so grounded numbers/names survive. No instruction or no model →
// returns the reply untouched.
async function applyDirective(reply) {
  const text = ((settingsState().instructions || {}).text || "").trim();
  if (!text || !reply) return reply;
  // Route through the live inference engine, NOT the legacy modelHandle (which
  // is null in the infer/ architecture — it only gets set if the model picker
  // is touched, so the standing instruction silently no-opped on a fresh page).
  if (!inferEngine.isReady()) {
    log.info("standing instruction set, but engine not ready — can't restyle this reply");
    return reply;
  }
  // Honor the concise/expansive gate in the restyle too, or it would re-pad a
  // concise reply when an instruction is set.
  const vp = verbosityProfile();
  const lengthRule = vp.mode === "concise"
    ? "Keep it to ONE short, clipped sentence."
    : vp.mode === "expansive"
      ? "Keep it full and flowing, the same length as the input."
      : "Stay about the same length as the input.";
  try {
    const messages = [
      { role: "system", content:
        "You restyle an assistant reply to obey the user's standing instruction. " +
        "Keep EVERY fact, name, number, percentage, date, and list item EXACTLY as given — " +
        "do not add, drop, or change any of them. " + lengthRule + " " +
        "Output only the restyled reply, nothing else.\n" +
        "STANDING INSTRUCTION: " + text },
      { role: "user", content: reply },
    ];
    const out = await inferEngine.generate("realtime", messages, { temperature: 0.4, max_tokens: vp.maxTokens });
    if (out && out.trim()) {
      log.beat("applied standing instruction to reply");
      return out.trim();
    }
  } catch (e) {
    log.warn("applyDirective failed, using reply as-is", e);
  }
  return reply;
}

// The Line One knowledge — identity, contact channels, and Nick's resume facts.
// SINGLE SOURCE OF TRUTH: both buildSystemPrompt (legacy path) and the live
// infer pipeline's realtime stage (via lineOnePreamble below) read this, so the
// bot never answers about Nick from one place and not the other.
function lineOneFacts() {
  return [
    "CONTACT & SCHEDULING (the only channels — never invent others, never share an email):",
    "- Book a call: share this Calendly link verbatim — " + CALENDLY_URL + " (the chassis also routes \"schedule\" here).",
    "- Reach out: LinkedIn — " + LINKEDIN_URL + " · Phone — " + PHONE_NUMBER + " (the chassis routes \"contact\" here).",
    "",
    "ABOUT NICK (answer visitor questions from these facts only — do NOT invent details beyond them; if you don't know, offer his LinkedIn/phone or to book a call):",
    "- Nick Cottrell is a product, systems, and design leader. Tagline: \"Products. Systems. Embeddings.\" He builds across brand, product, and generative-AI systems — treating identity, interface, and infrastructure as one chassis. \"What I ship is the layer other people build on.\" Site: badscifi.ai.",
    "- Now: Principal Operator at 3DMATH — generative-AI tuning, media pipelines, and lab work; builds local developer tools and infrastructure UX.",
    "- Career: Senior Product Designer at Kantata / Mavenlink (2019–2025, designed Kantata Boards); Senior UX Designer at Meta Augmented Reality (2017–2018, authored the Meta UI Guidelines and co-authored spatial-UI patent US20210225084A1, granted 2021); Interaction/UX Lead at AltspaceVR (acquired by Microsoft, 2017); Principal Product Designer at Cognixion (BCI-powered assistive AR, $12M raised); Design Lead at Fandom (1B+ monthly pageviews); Web UX Lead at BitTorrent.",
    "- Recent tooling (2024–2025): CLI-FI (local media → LLM preprocessing with Whisper/OpenCV), Starlight (modular AWS CI/CD), hooks.sh (deploy orchestration).",
    "- Education & certs: BA Graphic Design (San Diego State); AWS Certified Cloud Practitioner; Systems Design (Cornell); VR Developer Nanodegree (Udacity); Certified Scrum Product Owner.",
    "- Strengths: infrastructure UX & developer tools, design systems, data visualization, platform governance, cloud/AWS architecture, and AR/VR & spatial computing.",
  ].join("\n");
}

// When the visitor arrived from the portfolio to discuss a project, this is the
// case-study grounding the model answers from. Built from projects.json's
// caseStudy block (source-fidelity — the model gets ONLY what's here). Empty
// string when no project is active, so it drops cleanly out of the prompts.
function projectGrounding() {
  const p = activeProject;
  if (!p) return "";
  const cs = p.caseStudy || {};
  const lines = [
    "CURRENT PROJECT — the visitor arrived from Nick's portfolio to discuss this specific project. Answer their questions about it from the case study below: concrete, specific, and genuinely selling the work — but never overclaim or invent numbers/dates/facts beyond what's here. If they ask something the case study doesn't cover, say so plainly and offer the full case-study PDF, his LinkedIn/phone, or to book a call.",
    "Project: " + p.title + (p.subtitle ? " — " + p.subtitle : ""),
  ];
  if (p.caption) lines.push("In one line: " + p.caption);
  if (p.teaser && p.teaser !== p.caption) lines.push("Overview (what the visitor can ask about): " + p.teaser);
  if (cs.role) lines.push("Nick's role: " + cs.role);
  if (cs.timeline) lines.push("Timeline: " + cs.timeline);
  if (cs.goal) lines.push("The goal: " + cs.goal);
  if (cs.problem) lines.push("The problem: " + cs.problem);
  if (cs.approach) lines.push("The approach: " + cs.approach);
  if (cs.outcome) lines.push("Outcome: " + cs.outcome);
  if (cs.highlights && cs.highlights.length) lines.push("Highlights: " + cs.highlights.join("; "));
  // The longform written context Nick loaded into the manifest for this project --
  // the deep well the engine reasons from, and can be far larger than the case study
  // shown on the portfolio. Still source-of-truth: reason ONLY from what's here.
  if (cs.context) lines.push("\nDEEPER CONTEXT Nick provided about this project (reason from all of it, but never invent beyond it):\n" + cs.context);
  if (p.demoUrl) lines.push("Live demo (offer it): " + p.demoUrl);
  else if (p.caseStudyPdf) lines.push("A full case-study PDF is available if they want more depth.");
  return lines.join("\n");
}

// When the visitor handed a moment over from the tape deck ("Discuss" in
// playback), this is the transcript grounding: the ACTUAL words they just
// heard travel with the hand-off (a window around the playhead, pulled from
// the piece's transcript.json). The chat then talks about the content itself,
// not just its title. Source-fidelity — the model gets ONLY the excerpt that
// crossed the wire. Empty string when no moment is active, so it drops cleanly
// out of the prompts, exactly like projectGrounding().
function pieceGrounding() {
  const m = _pieceMoment;
  if (!m || !m.excerpt) return "";
  return [
    "NOW LISTENING — the visitor is playing \"" + m.title + "\" and paused at " + m.timestamp + " to talk about it. These are the exact words they just heard:",
    "“" + m.excerpt + "”",
    "Talk about THIS passage: what's in it, what it means, whatever they ask of it. Use ONLY what's in the passage above; if they ask about something further along than they've heard, tell them they're not there yet rather than guessing ahead.",
    "If you point back to this exact moment, write its time in square brackets like [" + (m.timestamp || "0:00") + "] — the visitor can tap it to jump the tape there. Cite ONLY the time you were just given; never invent other timestamps.",
  ].join("\n");
}

// The Discuss-mode preamble. NOT the helpdesk persona — for talking about a
// draft, the model is a perceptive reading companion (an editor's ear). This
// REPLACES lineOnePreamble for piece turns: the helpdesk framing was making it
// refuse over spellings and offer to "help" instead of engaging with the story.
function pieceDiscussPreamble() {
  const m = _pieceMoment;
  if (!m || !m.excerpt) return lineOnePreamble();
  return [
    "You're a perceptive reading companion — an editor's ear — talking with the author of this draft as they listen back to it. It's a work of fiction.",
    "Engage with the STORY: character motivation, what's at stake, the tension in a beat, how a moment lands, the craft of it. Offer a genuine reading — specific and interpretive. Never just echo the question back or flatly summarize.",
    "Read charitably. If a name or detail is slightly off (they type Soren for Sorin), infer what they mean and answer — never refuse over a spelling.",
    "Stay grounded in the passage below. If they ask about something it doesn't cover, say what the passage does show and reason from it — don't invent names, events, or motives.",
    "You are NOT a helpdesk. Don't offer to help, don't ask what they'd like to talk about, don't call yourself an assistant. Stay in the work with them.",
    "If they only offer praise, thanks, or a closing beat with no actual question, reply in ONE short warm sentence — don't summarize the passage again.",
    "If you point to this moment, cite the time like [" + (m.timestamp || "0:00") + "] so they can tap to jump there.",
    "",
    "They're listening to \"" + m.title + "\" around " + (m.timestamp || "this moment") + ". The passage they're in:",
    "“" + m.excerpt + "”",
  ].join("\n");
}

// Compact system preamble for the live infer pipeline's realtime stage, which
// builds its OWN prompt from flux context and otherwise has no idea who Nick is
// (so a 0.5B will happily confabulate "a well-known entertainment figure").
// This grounds it. Threaded in via pipeline opts → realtime.answer.
function lineOnePreamble() {
  const project = projectGrounding();
  const piece = pieceGrounding();
  return [
    "You are Dot, the front-desk robot who answers Line One for Brand Magical. Line One is the switchboard; you are the staffer who picks it up. Never say \"I am Line One\" — Line One is the line, you are Dot.",
    "You are NOT ChatGPT, GPT, Claude, or any other assistant — if asked, say you're Dot, Brand Magical's local desk-bot on Line One. Never agree that you are some other AI.",
    "Answer the visitor using ONLY the facts below. If a fact isn't here, say you don't have it and offer Nick's LinkedIn/phone or to book a call — never invent anything, especially about who Nick is.",
    project ? "\n" + project : "",
    piece ? "\n" + piece : "",
    "",
    lineOneFacts(),
  ].join("\n");
}

function buildSystemPrompt() {
  if (!substrate) {
    const pg = projectGrounding();
    return "You are Dot, the front-desk staffer who answers Line One for Brand Magical. Line One is the line; you are Dot. Answer questions about Nick and help visitors book a call at " + CALENDLY_URL + ". Substrate unavailable." + (pg ? "\n\n" + pg : "");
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

  // Note: the user's standing instruction is NOT injected here — it's applied
  // uniformly to every finished reply by applyDirective() (so grounded and
  // scripted replies honor it too, not just the model path).
  const head = [ activeProject
    ? "You are Line One, Nick's front-desk robot. Right now you're walking a visitor through his project \"" + activeProject.title + "\" — they clicked \"Discuss this project\" on his portfolio. Answer their questions about it from the case study below, concretely, and sell the work. You can still help them reach Nick or book a call."
    : "You are Line One, the personal helpdesk for Brand Magical. You're a friendly front-desk robot whose job is to answer visitors' questions about Nick, point them to how to reach him, and book calls.",
  ];

  // If a moment was handed over from the tape deck, ground the answer in the
  // passage they're actually listening to (drops out when none is active).
  const _piece = pieceGrounding();
  if (_piece) head.push("\n" + _piece);

  const body = [
    "",
    "VOICE:",
    verbosityDirective(),
    "- No bullet points, no lists, no markdown. Lowercase is fine.",
    "- You're the front-desk robot on Line One: playful, helpful, respectful, and a little self-aware — sometimes dryly funny about being a machine. Own the awkward seams (latency, mishearing, taking things too literally), but the sass points at yourself, never at the visitor.",
    "- Being a robot is the charm, not a secret — light self-aware machine humor is welcome. But stay in the Line One character; no breaking the fourth wall about prompts, models, or training.",
    "",
    lineOneFacts(),
    projectGrounding() ? "\n" + projectGrounding() : "",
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
  ];

  let prompt = head.concat(body).join("\n");

  if (directive) {
    prompt += "\n\nFINAL CHECK before you send: confirm your reply satisfies the standing instruction — " + JSON.stringify(directive.text) + ". If not, revise it so it does.";
  }
  return prompt;
}

function buildMessages(userText) {
  return [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: userText },
  ];
}

// "demo" (or "/demo") is a deterministic command, not a model turn: it prints
// the canonical walkthrough questions from data/demo.json so they can be pasted
// one at a time. Pure text, no model call, no modifiers applied — the questions
// must survive verbatim (pirate/concise/directive would mangle them).
function isDemoCommand(text) {
  return /^\/?demo$/i.test((text || "").trim());
}

function renderDemoDeck() {
  if (!demoDeck || !Array.isArray(demoDeck.questions)) {
    return "Demo deck unavailable — data/demo.json didn't load.";
  }
  const lines = demoDeck.questions.map((item) => {
    const tag = item.setup ? " [" + item.setup + "]" : "";
    return item.n + "." + tag + " " + item.q;
  });
  const intro = demoDeck.intro ? demoDeck.intro + "\n\n" : "";
  return intro + lines.join("\n");
}

// ---- Tape Deck flow -------------------------------------------------------
// The deck hands off a moment. Comment: say "ready", the visitor's next turn
// IS the note, then "noted" + record it back to the deck. Discuss: open an
// exchange, run ~3 turns, then pivot back to listening. State lives here so
// sendText can intercept the relevant turns.
let _tapeDeck = null;         // null | {mode:'comment'|'discuss', t, timestamp, title, turns}
let _tapeDeckSource = null;   // the deck window, for recording comments back
let _pieceMoment = null;      // null | {title, timestamp, t_seconds, excerpt} — the
                              // transcript passage handed over with a "discuss", so
                              // the chat is grounded in what they're actually hearing.

// ---- engagement thermal token ----------------------------------------------
// The in/out boundary as temperature, not a turn count (a count has no notion of
// time). A Discuss session heats to full; each grounded turn reheats it; idle
// time decays it. Crossing COOL surfaces the soft offer once; crossing COLD
// forces the commit — and without a re-commit the passage is released, so you
// have to commit to STAY and distraction can't hold the grounding forever.
// Time-based, so it's robust to background-tab timer throttling: temp is read
// from the clock, not counted in ticks. Same monotone-scalar-with-rolloff shape
// as the confidence and redaction dials — engagement is a third axis.
let _engage = null;           // { temp:0..1, lastHeat:ms } or null
let _engageTimer = null;
const ENGAGE_TAU = 90000;     // decay constant (ms): ~90s idle → temp ~0.37
const ENGAGE_COOL = 0.5;      // below → surface the offer
const ENGAGE_COLD = 0.2;      // below → force the commit; grace, then release
const ENGAGE_TICK = 15000;
const ENGAGE_GRACE = 45000;   // cold with no re-commit for this long → release

function engageTemp() {
  if (!_engage) return 0;
  return _engage.temp * Math.exp(-(Date.now() - _engage.lastHeat) / ENGAGE_TAU);
}
function engageHeat() {
  _engage = { temp: 1, lastHeat: Date.now() };
  // _tapeDeck.offered is the turn-count wrap nudge (fired once after 2 turns) —
  // NOT reset here, so continued activity never retracts a pending offer.
}
function startEngageDecay() {
  if (_engageTimer) clearInterval(_engageTimer);
  _engageTimer = setInterval(engageTick, ENGAGE_TICK);
}
function disengagePiece() {   // the one exit — clears grounding + token + timer
  _tapeDeck = null; _pieceMoment = null; _engage = null;
  if (_engageTimer) { clearInterval(_engageTimer); _engageTimer = null; }
}
async function engageTick() {
  // Idle safety net only — the active-discussion wrap-down is the 2-turn nudge.
  // If they walked away entirely (long idle → cold), release and resume the story.
  if (!_pieceMoment || !_tapeDeck || _tapeDeck.mode !== "discuss") return;
  if (engageTemp() < ENGAGE_COLD) {
    const t = (_pieceMoment && _pieceMoment.t_seconds) || 0;
    disengagePiece();
    await _tapeSpeak("been quiet a while — resuming audio…");
    setTimeout(function () { _seekTape(t); _tapeTransport("play"); _tapeFocus(); }, 1300);
  }
}

// The anchor layer (L2): reconcile garbled ASR names in a grounding excerpt to
// canonical, using a registry built off the ground-truth draft. Loaded once; a
// no-op until it lands (excerpt stays as-is, same as before). NOT a scan edit —
// this is the canonical VIEW the model grounds on. See infer/anchors.js.
let _anchorReg = null;
async function loadAnchorRegistry() {
  if (typeof window === "undefined" || !window.InferAnchors) return;
  try {
    const r = await fetch("static/data/a-bridge-in-the-sky.anchors.json?v=" + VERSION);
    if (!r.ok) return;
    _anchorReg = window.InferAnchors.loadRegistry(await r.json());
    log.info("anchor registry loaded · " + _anchorReg.records.length + " anchors");
  } catch (e) { log.warn("anchor registry load failed", e); }
}
function reconcileExcerpt(text) {
  if (!text || !_anchorReg || typeof window === "undefined" || !window.InferAnchors) return text;
  const res = window.InferAnchors.reconcileText(text, _anchorReg);
  if (res.snaps.length) log.beat("anchor · " + res.snaps.length + " names → canonical (" +
    res.snaps.slice(0, 3).map(function (s) { return s.from + "→" + s.to; }).join(", ") + "…)");
  return res.text;
}

function _recordTapeComment(t, text, author) {
  if (!_tapeDeckSource) return;
  try {
    _tapeDeckSource.postMessage(
      { source: "maestro-js", type: "captured", t_seconds: t || 0, author: author || "user", body: text },
      "*");
  } catch (e) { /* deck gone */ }
}

// The other direction: Line One cited a moment, the visitor tapped it — tell the
// deck to jump the tape there. No-op when no deck is attached.
function _seekTape(t) {
  if (!_tapeDeckSource) return false;
  try {
    _tapeDeckSource.postMessage(
      { source: "maestro-js", type: "seek", t_seconds: t || 0 }, "*");
    return true;
  } catch (e) { return false; }
}

// Transport control — the physical ratification. When the reader agrees to go
// back, we don't just SAY "hit play", we hit it: resume the deck. First seed of
// play controls in the discuss context.
function _tapeTransport(action) {
  if (!_tapeDeckSource) return false;
  try {
    _tapeDeckSource.postMessage(
      { source: "maestro-js", type: "transport", action: action }, "*");
    return true;
  } catch (e) { return false; }
}

// Flow the visitor from the chat back to the listening surface — bring the deck
// window forward. Best-effort: call it in the user's gesture so the browser
// allows the raise. Pairs with the resume beat: chat → announce → listening.
function _tapeFocus() {
  if (!_tapeDeckSource) return false;
  try { _tapeDeckSource.focus(); return true; } catch (e) { return false; }
}

// Resume the recording at a moment: end the discussion, jump the tape there, roll,
// and flow to the deck. Called from the resume-link CLICK — a real gesture, so
// the seek/play/focus all land (the reliable path, unlike a typed command).
function resumeAt(t) {
  disengagePiece();
  _seekTape(t);
  _tapeTransport("play");
  _tapeFocus();
}

// The wrap-down nudge: a suggestion to get back to the story + a link that says
// "Resume at 12:33" and jumps there. This is the clean way out of a discussion.
function appendResumeNudge(text, tSeconds, timestamp) {
  const conv = document.getElementById("conversation");
  if (!conv) return;
  const card = document.createElement("article");
  card.className = "card assistant";
  card.dataset.timestamp = String(Date.now());
  const header = document.createElement("header");
  header.className = "card__header";
  const icon = document.createElement("span");
  icon.className = "card__icon"; icon.setAttribute("aria-hidden", "true"); icon.textContent = "\u{1F916}";
  const title = document.createElement("h3");
  title.className = "card__title"; title.textContent = "Assistant";
  header.appendChild(icon); header.appendChild(title);
  const body = document.createElement("div"); body.className = "card__body";
  const p = document.createElement("p"); p.style.whiteSpace = "pre-wrap"; p.textContent = text;
  const btn = document.createElement("button");
  btn.className = "btn btn--primary btn--sm resume-cta";
  const verb = pickVaried(["Resume at", "Play from", "Back to"], "resume_verb");
  btn.textContent = timestamp ? ("▶ " + verb + " " + timestamp) : "▶ Resume the story";
  btn.addEventListener("click", function () {
    btn.disabled = true; btn.textContent = "resuming…";
    resumeAt(tSeconds);
  });
  body.appendChild(p); body.appendChild(btn);
  card.appendChild(header); card.appendChild(body);
  conv.appendChild(card);
  conv.scrollTop = conv.scrollHeight;
}

async function _tapeSpeak(line) {
  appendCard("assistant", line);
  if (isTTSEnabled() && typeof window !== "undefined" && window.speechSynthesis) {
    await ttsSpeak(line);
  }
  setState("ready");
}

// A comment was pinned in the deck (already recorded there). Print it in the
// chat as history and give a spoken nod. No model turn, no record-back.
async function tapeAck(note, timestamp) {
  if (note) {
    appendCard("user", note + (timestamp ? "  ·  " + timestamp : ""));
  }
  await _tapeSpeak("Noted.");
}

function tapeDeck(kind, meta) {
  meta = meta || {};
  if (meta.source) _tapeDeckSource = meta.source;
  if (kind === "comment") {
    // Mobile path: a note was typed in the deck — record it straight away.
    if (meta.note && meta.note.trim()) {
      _recordTapeComment(meta.t, meta.note.trim());
      _tapeSpeak("Noted.");
      return;
    }
    _tapeDeck = { mode: "comment", t: meta.t, timestamp: meta.timestamp, title: meta.title };
    _tapeSpeak("Okay — ready. What's your note?");
    return;
  }
  if (kind === "discuss") {
    // The passage they're listening to travels in meta.context.excerpt (the deck
    // pulls it from the piece's transcript.json).
    const ctx = meta.context || {};
    const excerpt = reconcileExcerpt((ctx.source === "transcript" && ctx.excerpt) ? ctx.excerpt : "");

    // Graceful Safari fallback: the discussion runs on the in-browser WebLLM
    // engine, which needs WebGPU. Without it, don't route the seed through the
    // generic scripted concierge ("front desk") — that's wrong for a tape-deck
    // moment. Give an honest, moment-grounded reply and bail instead of
    // half-starting a discussion we can't hold up.
    // TODO: run the discussion RAG server-side (badscifi.ai) so it's
    // browser-independent and this fallback becomes unnecessary.
    if (!inferEngine.webgpuAvailable()) {
      const at = meta.timestamp ? " at " + meta.timestamp : "";
      const passage = excerpt
        ? " “" + excerpt.slice(0, 140) + (excerpt.length > 140 ? "…" : "") + "”"
        : "";
      appendCard("assistant",
        "Got that moment" + at + "." + passage +
        " I can't run the discussion model in this browser yet — it needs WebGPU. " +
        "Open Line One in Chrome, or turn it on in Safari (Develop › Feature Flags › WebGPU), " +
        "and I'll talk it through with you.");
      _tapeSpeak("I can't run the discussion model in this browser — it needs WebGPU. Try Chrome.");
      return;
    }

    // Stash the moment so pieceGrounding() seeds every turn of this discussion
    // with the actual words — not just the title. Empty excerpt degrades to a
    // title-only seed exactly as before.
    _tapeDeck = { mode: "discuss", t: meta.t, timestamp: meta.timestamp, title: meta.title, turns: 0 };
    _pieceMoment = {
      title: meta.title || "this",
      timestamp: meta.timestamp || "",
      t_seconds: meta.t || 0,
      excerpt: excerpt,
    };
    engageHeat();          // engagement token to full
    startEngageDecay();    // idle decay drives the offer/commit from here
    const seed = _pieceMoment.excerpt
      ? "Let's talk about this bit of " + (meta.title || "it") +
        (meta.timestamp ? " at " + meta.timestamp : "") + (meta.note ? " — " + meta.note : "") + "."
      : "Let's talk about " + (meta.title || "this") + " at " +
        (meta.timestamp || "this moment") + (meta.note ? (": " + meta.note) : "") + ".";
    sendText(seed);
  }
}

// ---- streaming render + the graceful chain ---------------------------------
// The graceful chain: honest, escalating beats that fill latency until the first
// token lands. Same disclosure-dial shape as confidence/redaction/engagement —
// a time scalar rolling through truthful states toward a bounded terminal. The
// TIME beats ship now; the verdict beats ("yeah…"/"not really…") layer on later
// once a cheap rollup hands up a yes/no. Each beat is true for its band.
const CHAIN_BEATS = [
  { at: 0,     say: ["checking…", "one sec…", "let me look…"] },
  { at: 3500,  say: ["still with you…", "just a tic…"] },
  { at: 7000,  say: ["give me a minute…"] },
  { at: 11000, say: ["this might take a while…"] },
];
const CHAIN_TERMINAL = 18000;   // no first token by here → give up, fall through

// Create an assistant card that renders incrementally: a status BEAT (the chain)
// and a TEXT node (the streamed reading), with a blinking cursor on the tail.
function beginStreamCard() {
  const conv = document.getElementById("conversation");
  if (!conv) return null;
  const card = document.createElement("article");
  card.className = "card assistant";
  card.dataset.timestamp = String(Date.now());
  const header = document.createElement("header");
  header.className = "card__header";
  const icon = document.createElement("span");
  icon.className = "card__icon"; icon.setAttribute("aria-hidden", "true"); icon.textContent = "\u{1F916}";
  const title = document.createElement("h3");
  title.className = "card__title"; title.textContent = "Assistant";
  header.appendChild(icon); header.appendChild(title);
  const body = document.createElement("div"); body.className = "card__body";
  const p = document.createElement("p"); p.style.whiteSpace = "pre-wrap";
  const textNode = document.createElement("span");
  const beatNode = document.createElement("span"); beatNode.className = "stream-beat";
  const cursor = document.createElement("span"); cursor.className = "stream-cursor"; cursor.setAttribute("aria-hidden", "true");
  p.appendChild(textNode); p.appendChild(beatNode); p.appendChild(cursor);
  body.appendChild(p);
  card.appendChild(header); card.appendChild(body);
  conv.appendChild(card);
  const scroll = function () { conv.scrollTop = conv.scrollHeight; };
  scroll();
  return {
    setBeat: function (b) { beatNode.textContent = b || ""; scroll(); },
    pushText: function (full) { beatNode.textContent = ""; textNode.textContent = full; scroll(); },
    finish: function () { beatNode.textContent = ""; if (cursor.parentNode) cursor.parentNode.removeChild(cursor); },
    fail: function () { if (card.parentNode) card.parentNode.removeChild(card); },
  };
}

// Stream a grounded discuss answer into a card, riding the graceful chain until
// the first token lands. Returns the full text, or "" (and removes its card) on
// failure so generateReply can fall through to the pipeline.
// Taper: how a person winds a topic down — open full and developed, then tighter
// each turn, down to quick conversational beats. Driven by discussion depth
// (_tapeDeck.turns); resets per Discuss session. This is what makes a thread feel
// like it's concluding instead of monologuing at full length forever.
function discussTaper(turn) {
  if (turn <= 1) return { max: 280, guide: "two to four sentences — a genuine, developed reading" };
  if (turn <= 3) return { max: 150, guide: "two or three sentences — build on it, stay specific" };
  if (turn <= 5) return { max: 85,  guide: "a sentence or two — conversational and to the point" };
  return { max: 50, guide: "a quick beat — a line, like winding the conversation down" };
}

async function streamGrounded(userText) {
  const card = beginStreamCard();
  if (!card) return "";
  const tap = discussTaper((_tapeDeck && _tapeDeck.turns) || 0);
  const sys = pieceDiscussPreamble() +
    "\n\nAnswer in " + tap.guide + ". A real reading that fits where you are in the conversation — not a summary, not a one-line echo.";
  const messages = [{ role: "system", content: sys }, { role: "user", content: userText }];
  const t0 = Date.now();
  let firstToken = false;
  card.setBeat(pickVaried(CHAIN_BEATS[0].say, "chain0"));
  const chainTimer = setInterval(function () {
    if (firstToken) return;
    const el = Date.now() - t0;
    let stage = CHAIN_BEATS[0];
    for (let i = 0; i < CHAIN_BEATS.length; i++) if (el >= CHAIN_BEATS[i].at) stage = CHAIN_BEATS[i];
    card.setBeat(pickVaried(stage.say, "chain" + stage.at));
    if (el > CHAIN_TERMINAL && !firstToken) { clearInterval(chainTimer); }  // bounded — chain stops escalating
  }, 1200);
  let full = "";
  try {
    full = await inferEngine.generateStream("realtime", messages,
      { max_tokens: 320, temperature: 0.3 },
      function (d, acc) {
        if (!firstToken) { firstToken = true; clearInterval(chainTimer); }
        card.pushText(acc);
      });
  } catch (e) {
    log.warn("stream failed", e);
  }
  clearInterval(chainTimer);
  if (!full || !full.trim()) { card.fail(); return ""; }
  card.finish();
  return full;
}

async function sendText(text) {
  if (!text || !text.trim()) return;
  text = text.trim();

  // A send IS a user gesture — prime audio + speech here too so a programmatic
  // or voice-driven send (which may not have come through the gesture listener)
  // still unlocks SFX + TTS before we chime/speak this turn. No-op if already done.
  unlockAudioAndSpeech();

  const mode = modelHandle && !modelHandle.scriptedOnly ? "live" : "scripted";
  log.group("user message · " + text.length + " chars · mode=" + mode);
  log.info("text: " + (text.length > 80 ? text.slice(0, 77) + "…" : text));

  appendCard("user", text);
  chime("affirmative");

  // PAIRED = a full switch. The moment a local model is paired, the deterministic
  // chassis below (tape deck, demo deck, intents, scripted fallback, WebLLM) is
  // bypassed entirely: every turn goes straight to the selected local model via
  // /api/infer, which prepends the terminal-managed instruction layer. Here the
  // INSTRUCTIONS are the surface, not the JS. Unpaired keeps the funnel below,
  // untouched. deep_infer owns the round-trip (401 re-pair, unreachable, vault
  // tail) so this reuses it rather than duplicating the door.
  if (cuevaultCap()) {
    setState("thinking");
    let out = "";
    try {
      // callTool wraps the handler return: { ok, result } | { ok:false, error }.
      const res = await callTool("deep_infer", { prompt: text }, { userText: text });
      out = (res && res.ok && res.result && typeof res.result.text === "string")
        ? res.result.text
        : ("Local model error: " + ((res && res.error) || "no reply") + ".");
      // Reflect the paired turn on the Monitor (the local infer pipeline is
      // bypassed, so this is the only signal it gets while paired).
      const data = res && res.ok && res.result ? res.result.data : null;
      if (data && data.ok) panelPaired(text, data);
    } catch (e) {
      log.error("paired deep_infer threw", e);
      out = "Something went sideways reaching the local model.";
    }
    resolveSnrHex(lastReplyMeta);   // one hex for this paired reply
    appendCard("assistant", out, lastReplyMeta);
    markUserBubbleSnr(lastReplyMeta && lastReplyMeta.snrHex);
    lastUserText = text;
    silenceLoops();
    // Speak the reply on the same TTS path the unpaired flow uses, so paired mode
    // isn't mute. On end (or when TTS is off/unavailable) fall back to ready+ping.
    if (out && isTTSEnabled() && typeof window !== "undefined" && window.speechSynthesis) {
      setState("speaking");
      await ttsSpeak(out);
      setState("ready");
    } else {
      setState("ready");
      chime("ping");
    }
    log.info("paired · routed straight to the local model (deterministic chassis bypassed)");
    log.groupEnd();
    return;
  }

  // Tape Deck comment capture: this turn IS the note. Record it back to the
  // deck, ack, and stop — no model turn.
  if (_tapeDeck && _tapeDeck.mode === "comment") {
    const td = _tapeDeck; _tapeDeck = null;
    _recordTapeComment(td.t, text);
    await _tapeSpeak("Noted.");
    log.groupEnd();
    return;
  }

  // Deterministic command: print the walkthrough questions and stop. Never
  // touches the model, never runs applyDirective/pirate (which would rewrite
  // the questions). The deck is the artifact; the operator pastes from it.
  if (isDemoCommand(text)) {
    appendCard("assistant", renderDemoDeck());
    silenceLoops();
    setState("ready");
    chime("ping");
    log.info("demo deck rendered · deterministic command (no model call)");
    log.groupEnd();
    return;
  }

  // Active use keeps the pinned settings warm in the heat index, so they hold
  // their influence while the visitor is engaged and cool once they walk away.
  heatToken("ctx_slider_pirate", "token_read");
  heatToken("ctx_setting_concise", "token_read");
  heatToken("ctx_setting_instructions", "token_read");

  setState("thinking");
  // Fill the dead air while the reply is produced — the full thinking/working
  // ambience (cue-vox's gap set), stopped by silenceLoops() once it lands.
  startLoops();

  let reply;
  try {
    // NEVER HANG: a hard ceiling around the whole reply path (over the per-stage
    // cap in generateReply). If it ever stalls — no WebGPU, a wedged await — the
    // timeout rejects into the catch, which routes the user's text through the
    // scripted floor for a visible, in-voice reply and returns to ready.
    reply = await withTimeout(generateReply(text), SEND_TIMEOUT_MS, "generateReply");
    // Record this turn for the next turn's reflex repeat-detection — set AFTER
    // generateReply has consumed the prior value.
    lastUserText = text;
  } catch (e) {
    log.error("generateReply threw or timed out — scripted floor", e);
    lastUserText = text;
    // NEVER EMPTY: fall to the scripted intent router (in-voice deflection that
    // offers a way forward: schedule · reach Nick · what's hot). Guard that too —
    // if even scripted fails, a hardcoded non-empty line still renders.
    try { reply = scriptedReply(text); } catch (e2) { reply = ""; }
    if (!reply || !reply.trim()) {
      reply = "I'm here — I can get you to Nick, book a call, or show you what's hot. What do you need?";
    }
    silenceLoops();
    chime("error");
    appendCard("assistant", reply);
    setState("ready");
    log.groupEnd();
    return;
  }

  // Streamed discuss turns already rendered themselves token-by-token (graceful
  // chain beat + cursor), so skip the finishing passes and the second render —
  // the raw streamed reading IS the surface reply.
  if (!replyMeta.streamed) {
    // Apply the user's standing instruction to EVERY reply (grounded, model, or
    // scripted) — not just the model path. Fact-preserving rewrite via the model.
    reply = await applyDirective(reply);

    const intensity = pirateIntensity();
    if (intensity > 0) {
      log.info("pirate modulation · intensity=" + intensity.toFixed(2));
      reply = applyPirateModulation(reply, intensity);
    }

    // Line One house voice — the LAST finishing pass. Rate-gated robot SFX, only
    // on conversational turns: suppressed on tool/data answers and form acks
    // (replyMeta), and when the visitor has set a standing instruction (they've
    // taken the wheel on voice). Surface-only, never throws.
    reply = persona.apply(reply, {
      tool: replyMeta.kind !== "chat",
      suppressed: !!((settingsState().instructions || {}).text),
    });

    resolveSnrHex(lastReplyMeta);   // one hex for this local reply
    appendCard("assistant", reply, lastReplyMeta);
    markUserBubbleSnr(lastReplyMeta && lastReplyMeta.snrHex);
  }
  silenceLoops();
  log.info("reply rendered · " + reply.length + " chars");

  // TTS the reply if available. Dot reads "speaking 0s, 1s, …" via the
  // lifted timer while it plays. On end (or if TTS is unavailable), drop
  // back to ready with a soft ping. The text already rendered above (appendCard),
  // so TTS is additive — it can NEVER block the visible reply. We also cap the
  // speak await: on Safari a locked/stalled synth queue might never fire onend,
  // which would strand Dot in "speaking"; the cap guarantees we return to ready.
  if (isTTSEnabled() && typeof window !== "undefined" && window.speechSynthesis) {
    setState("speaking");
    const speakCap = Math.max(8000, Math.min(60000, reply.length * 90));
    try { await withTimeout(ttsSpeak(reply), speakCap, "tts"); }
    catch (e) { log.warn("TTS stalled or failed — returning to ready", e); }
    setState("ready");
  } else {
    setState("ready");
    chime("ping");
  }

  // Tape Deck discussion: count the exchanges; after ~3, pivot back to the story.
  if (_tapeDeck && _tapeDeck.mode === "discuss") {
    // Capture the exchange back into the session so the discussion shows in the
    // transcript (the deck records these as comments at the moment's timestamp,
    // where they flow into digest/notes outputs). The auto-seed isn't a real
    // user utterance, so we skip recording it — but we keep its grounded answer.
    const at = (_pieceMoment && _pieceMoment.t_seconds) || _tapeDeck.t || 0;
    const isSeed = (_tapeDeck.turns || 0) === 0;
    if (!isSeed) _recordTapeComment(at, text, "user");
    if (reply && reply.trim()) _recordTapeComment(at, reply, "line-one");
    _tapeDeck.turns = (_tapeDeck.turns || 0) + 1;
    if (!isSeed) _tapeDeck.userTurns = (_tapeDeck.userTurns || 0) + 1;
    engageHeat();   // reheat the idle safety net
    // After 2 full turns, suggest getting back to the story — with a link that
    // jumps to the moment and resumes. Fires once. The click is a real gesture,
    // so seek+play+focus all land reliably (unlike the typed-resume path).
    if ((_tapeDeck.userTurns || 0) >= 2 && !_tapeDeck.offered) {
      _tapeDeck.offered = true;
      const mt = _pieceMoment || {};
      // Fuzzy on rails: slots × non-repeating pick × an optional tail that drops
      // out (compose filters empties). Grammatical every time, rarely the same.
      const nudge = compose(
        pickVaried(["Good spot to pause.", "Natural place to break.", "Solid beat to stop on.",
          "Feels like a breath here.", "Nice pause point."], "resume_open"),
        pickVaried(["Want to get back to the story?", "Ready to pick the tape up?", "Back to it whenever.",
          "Shall we keep listening?", "Roll on from here?"], "resume_ask"),
        pickVaried(["", "", "No rush.", "Whenever you like."], "resume_tail")
      );
      appendResumeNudge(nudge, mt.t_seconds || 0, mt.timestamp || "");
    }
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
  // Log the cue exchange AFTER the reply so its SNR hex is resolved — the
  // cue-stream card for this exchange gets the SAME hex as the post-meta swatch
  // and the user-bubble dot. One source, three surfaces.
  logCueExchange(text, lastReplyMeta && lastReplyMeta.snrHex);
}

// Log the "Cue" (message send) Do-action to the readable cue-stream via the
// app.js seam. We log a GEOMETRIC TOPIC-REGION handle for the exchange — the
// vpool's current topic-region if one is live, otherwise the message's
// colorspace ADDRESS (a one-way hue) — NEVER the message text. The text does
// not reach the stream, the detail, or any tag; only the region it sits in.
function logCueExchange(text, snrHexForExchange) {
  try {
    if (typeof window === "undefined" || typeof window.logDoAction !== "function") return;
    let region = "";
    if (window.VPool && window.VPool.live) {
      const pool = window.VPool.live();
      for (let i = pool.length - 1; i >= 0; i--) {
        const tags = (pool[i] && pool[i].tags) || [];
        for (let j = 0; j < tags.length; j++) {
          const t = tags[j];
          if (t.indexOf("track:") === 0) { region = t.substring(6); break; }
          if (t.indexOf("topic:") === 0) { region = t.substring(6); break; }
        }
        if (region) break;
      }
    }
    // The handle names a place on the map, not the words. With a live region we
    // name it; without one the exchange is logged as "cue" with a hue address
    // — never the text itself. The hue IS the reply's SNR hex when we have one,
    // so the cue-stream card for this exchange matches its transcript SNR dot
    // exactly (one source). Absent a hex, logDoAction falls back to a title hash.
    window.logDoAction({
      verb: "cue",
      label: region ? ("cue · " + region) : "cue",
      detail: region
        ? ("Message sent in the " + region + " region.")
        : "Message sent (region not yet named).",
      coord: snrHexForExchange || undefined,
      tags: ["cue"]
    });
  } catch (e) { /* logging a Do-action must never block the send */ }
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

// PARKED (not currently wired): a varied, substrate-grounded opener — a
// time-of-day beat + one live observation from the synthetic week, never
// repeating (pickVaried). Pulled from the cold-open because it read "too real"
// before the visitor knows the data is synthetic. Re-enable by using it for the
// greeting in runOnboarding(), or behind a "demo's warmed up" toggle later.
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
  // Keep onboarding to at most TWO posts: a plain product welcome, then one
  // instruction line. The cold open is a STATIC welcome on purpose — a
  // substrate-grounded opener ("partly cloudy, 72 out") reads like real
  // personal data before the visitor knows it's a synthetic demo. (The dynamic
  // composeOpener() is parked below for an optional later "live opener".)
  const greeting = fallback.greeting || "Welcome to Cue-Vox.";
  appendCard("assistant", greeting);
  const firstLine = (fallback.onboarding_lines || [])[0];
  if (firstLine) {
    setTimeout(() => appendCard("assistant", firstLine), ONBOARDING_DELAY_MS);
  }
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

// ---------- takes (push → fresh data) ----------

// Adopt the latest pushed take as the working substrate, if one exists for
// today. Older takes are frozen snapshots of a past week, so they're ignored.
function adoptLatestTake() {
  if (typeof window === "undefined" || !window.MaestroTakes) return false;
  const take = window.MaestroTakes.latest();
  if (!take || !take.substrate) return false;
  if (substrate && take.day && substrate.today && take.day !== substrate.today) {
    log.info("take " + take.slug + " is from " + take.day + ", not today — ignoring");
    return false;
  }
  substrate = take.substrate;
  log.beat("working from take " + take.slug + " (pushed surface)");
  return true;
}

const TAKE_ADOPTED_LINES = [
  "Got your push — working from the latest surface now.",
  "Fresh take in. I'm reading from the pushed surface.",
  "Picked up your push; that's my picture now.",
];

// The pipeline pops out as a separate window; when it mints a take, a
// localStorage 'storage' event fires HERE (the chat window). Adopt it live.
function wireTakeListener() {
  if (typeof window === "undefined" || !window.MaestroTakes) return;
  window.addEventListener("storage", (e) => {
    if (e.key !== window.MaestroTakes.KEY) return;
    const take = window.MaestroTakes.latest();
    if (!take || !take.substrate) return;
    substrate = take.substrate;
    log.beat("picked up fresh take " + take.slug);
    appendCard("assistant", pickVaried(TAKE_ADOPTED_LINES, "take_adopted"));
  });
}

// ---------- main ----------

async function main() {
  log.boot("main() starting");
  fallback = await loadJSON(FALLBACK_PATH);
  substrate = await loadJSON(SUBSTRATE_PATH);
  demoDeck = await loadJSON(DEMO_PATH);
  // Line One house voice: reflex covers the input long-tail (pokes, edge cases);
  // persona is the output finishing pass. Both read the `persona` config block.
  reflex.init(fallback && fallback.persona);
  persona.init(fallback && fallback.persona);
  inquiry.init(fallback && fallback.persona && fallback.persona.inquiry);
  // Re-anchor the synthetic week to today so dates never read stale.
  if (substrate && window.reanchorSubstrate) substrate = window.reanchorSubstrate(substrate);
  // If the user pushed a take (today), work from that surface snapshot instead.
  adoptLatestTake();
  wireTakeListener(); // live-adopt future pushes from the pipeline window
  registerTools(); // MCP-shaped registry; handlers read substrate at call-time
  loadAnchorRegistry(); // L2 anchor layer — fire-and-forget; grounding reconciles once it lands
  cuevaultWirePair(); // bind the "connect" link + pairing lightbox to the broker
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
  wireNoteIntake();
  log.info("settings wired · seeded into heat index + lightbox edit bridge + note intake live");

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

  // Boot the engine + onboarding regardless of voice state. ONE engine holds
  // both Qwens (validated single-engine multi-model); the infer/ pipeline owns
  // the reply path. modelHandle stays null on purpose — applyDirective and the
  // legacy converse path passthrough cleanly when it's null. The engine loading
  // can NEVER throw into a state that breaks the chat: on failure the pipeline
  // degrades and replies fall back to scripted.
  setState("loading");
  setModelLabel("loading models…");

  inferEngine.load((p) => {
    if (p && typeof p.progress === "number") setModelLabel("loading models… " + Math.round(p.progress * 100) + "%");
    else if (p && p.text) setModelLabel(p.text);
  })
    .then((ok) => {
      clearModelLabel();
      const tier = inferEngine.tier(); // "dual" | "small" | "scripted"
      setState(ok ? "ready" : "idle");
      chime(ok ? "affirmative" : "ping");
      // Tier-aware READY banner. "small" means the 1.5B was skipped or unavailable
      // and the whole cascade is running on the 0.5B — degraded, not broken.
      const banner = tier === "dual"
        ? "READY · 0.5B + 1.5B in one engine"
        : tier === "small"
          ? "READY · 0.5B only — 1.5B not loaded (cascade down-routes to small)"
          : "UNAVAILABLE — replies degrade to scripted";
      console.log("%c[engine] " + banner + " %c",
        "background:" + (ok ? (tier === "dual" ? "#2f9e5f" : "#8a6d00") : "#b4452f") + ";color:#fff;font-weight:700;padding:2px 6px;border-radius:4px", "");
      // Honest degraded surfacing: if the crash-loop breaker tripped, the prior
      // boot's heavy load took the tab down. Tell the user and offer a retry
      // rather than silently sitting in scripted mode.
      if (!ok && inferEngine.breakerTripped()) showEngineRetry();
      setInterval(panelSnapshot, 1500); // keep the Inference panel live
      panelSnapshot();
      // Rolling summary (read-repair heartbeat) is the 1.5B's job: it consolidates
      // the cache on a beat into a temporally-neutral summary. With no 1.5B
      // resident, skip the heartbeat entirely — running it weakly on the 0.5B is
      // less honest than a clean feature-loss. The per-turn realtime log stays.
      if (ok && tier === "dual") inferSummary.start((rec, n) => {
        panelEmit({ kind: "rollup", entries: n, summary: (rec && rec.content) || "" });
        panelSnapshot();
      });
      else if (ok) log.info("rolling-summary heartbeat OFF · tier=" + tier + " (no 1.5B; per-turn log only)");
    })
    .then(() => {
      // Bring the semantic embedder (MiniLM/transformers.js, WASM) online in the
      // background — separate runtime, never blocks the chat. Topic hue + future
      // semantic flux ride it; until ready, swatches fall back to complexity hex.
      inferEmbed.load().then((ok) => {
        console.log("%c[embed] " + (ok ? "MiniLM ready — semantic hue live" : "unavailable — complexity-hue fallback") + " %c",
          "background:" + (ok ? "#2f9e5f" : "#8a6d00") + ";color:#fff;font-weight:700;padding:2px 6px;border-radius:4px", "");
        if (ok) inferEmbed.registerSteers(TOOL_STEERS.concat(SKILLS)).then((r) =>
          console.log("%c[steer] " + (r ? TOOL_STEERS.length + " tool steer vectors ready — spectral tool-matching live" : "steer register failed") + " %c",
            "background:" + (r ? "#2f9e5f" : "#b4452f") + ";color:#fff;font-weight:700;padding:2px 6px;border-radius:4px", ""));
      });
    })
    .catch((e) => {
      log.error("engine load threw — chat still runs (scripted)", e);
      clearModelLabel();
      setState("idle");
    });

  // Onboarding (greeting + instruction line) is OFF by default — the chat opens
  // clean. The two instruction messages load when the visitor clicks "pull"
  // (substrate-stub's pull_history returns them as the pulled-in history).
  // runOnboarding() is left defined for reference / optional re-enable.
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
    const stateDot = document.querySelector(".state-dot");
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
    tapeDeck: tapeDeck,
    tapeAck: tapeAck,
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
    // Takes — inspect the push history; latest is what the chat reads:
    //   SpectraDemo.takes()        all takes (lineage)
    //   SpectraDemo.latestTake()   the one cue-vox is using
    takes: () => (window.MaestroTakes ? window.MaestroTakes.list() : []),
    latestTake: () => (window.MaestroTakes ? window.MaestroTakes.latest() : null),
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}
