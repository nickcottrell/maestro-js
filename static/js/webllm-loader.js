// webllm-loader.js — dual-model loader for in-browser inference.
//
// Two variants: Qwen 0.5B (default, ~350 MB / ~60 s) and Qwen 1.5B (~1 GB / ~3 min).
// Persists the user's choice to localStorage so reloads keep the same model.
//
// Per pin 2026-05-28 20:35 the 3-cap compute guard (session timer / message
// cap / daily ceiling) is DEFERRED. Kill-switch is the defense. This file
// loads the model and exposes generate(); it does not gate usage.
//
// Graceful failure: if WebGPU or the WebLLM ESM import is unavailable, we
// surface a .scriptedOnly = true sentinel object. The drawer-chat layer
// then falls through to scripted fallback for every reply.

import { make as makeLog } from "./log.js";
const log = makeLog("webllm");

const STORAGE_KEY = "maestro-js:model-variant";
const WEBLLM_ESM = "https://esm.run/@mlc-ai/web-llm";

log.boot("loader ready · WebGPU " + (typeof navigator !== "undefined" && navigator.gpu ? "available" : "UNAVAILABLE — will fall back to scripted mode"));

const VARIANTS = {
  "qwen-0.5b": {
    id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
    label: "Qwen 0.5B (small, ~350 MB / ~60 s)",
  },
  "qwen-1.5b": {
    id: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
    label: "Qwen 1.5B (sharper, ~1 GB / ~3 min)",
  },
};

const DEFAULT_VARIANT = "qwen-0.5b";

let activeEngine = null;     // the WebLLM MLCEngine instance, when loaded
let activeVariant = null;    // string key from VARIANTS
let webllmModule = null;     // cached ESM module after first import
let statusEl = null;
let pickerEl = null;

// ---------- variant memory ----------

export function rememberedVariant() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && VARIANTS[v]) return v;
  } catch (e) { /* ignore */ }
  return DEFAULT_VARIANT;
}

function rememberVariant(v) {
  try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* ignore */ }
}

// ---------- environment probe ----------

function webgpuAvailable() {
  if (typeof navigator === "undefined") return false;
  return Boolean(navigator.gpu);
}

async function importWebLLM() {
  if (webllmModule) return webllmModule;
  webllmModule = await import(WEBLLM_ESM);
  return webllmModule;
}

// ---------- handle returned to callers ----------

function scriptedOnlyHandle(reason) {
  return {
    scriptedOnly: true,
    reason: reason || "webllm unavailable",
    generate: async (_prompt) => {
      throw new Error("[webllm-loader] generate() unavailable in scripted-only mode");
    },
    unload: async () => { /* no-op */ },
  };
}

function liveHandle(engine, variant) {
  // Serialize ALL generate() calls through this handle. One WebGPU engine can't
  // run two inferences at once — soften, converse, and the revision loop all
  // share this engine, so concurrent calls would error (and fall to scripted).
  // The queue makes them wait their turn instead of colliding.
  let queue = Promise.resolve();

  function runGenerate(input, opts) {
    return (async () => {
      if (!engine) throw new Error("[webllm-loader] engine not loaded");
      const gStart = Date.now();
      const messages = typeof input === "string"
        ? [{ role: "user", content: input }]
        : input;
      const sysChars = (messages.find((m) => m.role === "system") || {}).content
        ? (messages.find((m) => m.role === "system").content || "").length
        : 0;
      const userChars = (messages.find((m) => m.role === "user") || {}).content
        ? (messages.find((m) => m.role === "user").content || "").length
        : 0;
      const params = Object.assign({
        messages: messages,
        stream: false,
        temperature: 0.4,
        max_tokens: 200,
      }, opts || {});
      log.info("generate · sys " + sysChars + " chars · user " + userChars + " chars · temp=" + params.temperature + " · max=" + params.max_tokens + " · " + variant);
      try {
        const reply = await engine.chat.completions.create(params);
        const text = reply && reply.choices && reply.choices[0]
          ? (reply.choices[0].message.content || "")
          : "";
        const usage = reply && reply.usage ? reply.usage : null;
        log.info(
          "generate ok · " + text.length + " chars · " + (Date.now() - gStart) + "ms" +
          (usage ? " · tokens in=" + (usage.prompt_tokens || "?") + " out=" + (usage.completion_tokens || "?") : "")
        );
        return text;
      } catch (e) {
        log.error("generate failed", e);
        throw e;
      }
    })();
  }

  return {
    scriptedOnly: false,
    variant: variant,
    // generate(input, opts?)
    //   input: string  -> wrapped as a single user message (legacy)
    //          messages -> [{ role, content }, ...] passed through
    //   opts.temperature, opts.max_tokens, opts.top_p, opts.stop — sampling
    // Calls are queued (see above) so two never run on the engine at once.
    generate: (input, opts) => {
      const p = queue.then(() => runGenerate(input, opts));
      queue = p.then(() => {}, () => {}); // advance the queue regardless of outcome
      return p;
    },
    unload: async () => unloadModel(),
  };
}

// ---------- core load/unload ----------

export async function loadModel(variant, onProgress) {
  const key = VARIANTS[variant] ? variant : DEFAULT_VARIANT;
  const v = VARIANTS[key];

  if (!webgpuAvailable()) {
    setStatus("scripted mode — webgpu unavailable");
    log.warn("WebGPU unavailable in this browser — staying scripted");
    return scriptedOnlyHandle("no webgpu");
  }

  log.beat("loadModel · " + v.label);
  setStatus("loading " + v.label + "…");

  let mod;
  const importStart = Date.now();
  try {
    mod = await importWebLLM();
    log.info("imported WebLLM ESM in " + (Date.now() - importStart) + "ms · exports: " + Object.keys(mod).filter(k => /Engine|MLC/.test(k)).join(", "));
  } catch (e) {
    log.error("failed to import WebLLM ESM", e);
    setStatus("scripted mode — could not load WebLLM");
    return scriptedOnlyHandle("import failed");
  }

  // Tear down any prior engine first.
  await unloadModel();

  try {
    let lastPctLogged = -10;
    const initProgressCallback = (report) => {
      const text = (report && (report.text || report.progress)) || "loading…";
      setStatus(text);
      if (typeof onProgress === "function") onProgress(report);
      // Throttle progress logs to every ~10% so the console stays readable.
      if (report && typeof report.progress === "number") {
        const pct = Math.round(report.progress * 100);
        if (pct >= lastPctLogged + 10) {
          lastPctLogged = pct;
          log.info("progress " + pct + "% · " + (report.text || ""));
        }
      }
    };
    const loadStart = Date.now();
    let engine, apiUsed;
    if (typeof mod.CreateMLCEngine === "function") {
      apiUsed = "CreateMLCEngine (modern)";
      log.info("using modern factory API · model " + v.id);
      engine = await mod.CreateMLCEngine(v.id, { initProgressCallback });
    } else if (typeof mod.MLCEngine === "function") {
      apiUsed = "new MLCEngine + reload (legacy)";
      log.info("using legacy constructor API · model " + v.id);
      engine = new mod.MLCEngine();
      if (typeof engine.setInitProgressCallback === "function") {
        engine.setInitProgressCallback(initProgressCallback);
      }
      await engine.reload(v.id);
    } else {
      throw new Error("WebLLM module has no MLCEngine or CreateMLCEngine export");
    }
    activeEngine = engine;
    activeVariant = key;
    rememberVariant(key);
    setStatus("ready — " + v.label);
    log.beat("ready · " + v.label + " · loaded in " + ((Date.now() - loadStart) / 1000).toFixed(1) + "s via " + apiUsed);
    return liveHandle(engine, key);
  } catch (e) {
    log.error("load failed for " + v.id, e);
    setStatus("scripted mode — model load failed (" + (e && e.message ? e.message : "unknown") + ")");
    return scriptedOnlyHandle("load failed: " + (e && e.message ? e.message : ""));
  }
}

// ---------- independent instances (dual-resident cascade) ----------

// loadInstance() loads a model WITHOUT touching the singleton activeEngine the
// demo chassis uses. This is what makes a two-model cascade possible: the
// runtime-lab holds a 0.5B handle AND a 1.5B handle resident at the same time,
// each with its own generate()/unload(). The demo's loadModel() path is
// unchanged. Memory cost is real (~350 MB + ~1 GB) — this is a local test rig,
// not the shipped demo.
function instanceHandle(engine, key) {
  return {
    scriptedOnly: false,
    variant: key,
    generate: async (input, opts) => {
      if (!engine) throw new Error("[webllm-loader] instance engine not loaded");
      const gStart = Date.now();
      const messages = typeof input === "string"
        ? [{ role: "user", content: input }]
        : input;
      const params = Object.assign({
        messages: messages,
        stream: false,
        temperature: 0.4,
        max_tokens: 200,
      }, opts || {});
      const reply = await engine.chat.completions.create(params);
      const text = reply && reply.choices && reply.choices[0]
        ? (reply.choices[0].message.content || "")
        : "";
      log.info("instance generate · " + key + " · " + text.length + " chars · " + (Date.now() - gStart) + "ms");
      return text;
    },
    // Unloads ONLY this engine, never the demo's singleton.
    unload: async () => {
      if (engine && typeof engine.unload === "function") {
        try { await engine.unload(); } catch (e) { /* ignore */ }
      }
    },
  };
}

export async function loadInstance(variant, onProgress) {
  const key = VARIANTS[variant] ? variant : DEFAULT_VARIANT;
  const v = VARIANTS[key];

  if (!webgpuAvailable()) {
    log.warn("loadInstance · WebGPU unavailable — returning scripted-only handle for " + key);
    return scriptedOnlyHandle("no webgpu");
  }

  log.beat("loadInstance · " + v.label);
  let mod;
  try {
    mod = await importWebLLM();
  } catch (e) {
    log.error("loadInstance · failed to import WebLLM ESM", e);
    return scriptedOnlyHandle("import failed");
  }

  try {
    const initProgressCallback = (report) => {
      if (typeof onProgress === "function") onProgress(report);
    };
    const loadStart = Date.now();
    let engine;
    if (typeof mod.CreateMLCEngine === "function") {
      engine = await mod.CreateMLCEngine(v.id, { initProgressCallback });
    } else if (typeof mod.MLCEngine === "function") {
      engine = new mod.MLCEngine();
      if (typeof engine.setInitProgressCallback === "function") {
        engine.setInitProgressCallback(initProgressCallback);
      }
      await engine.reload(v.id);
    } else {
      throw new Error("WebLLM module has no MLCEngine or CreateMLCEngine export");
    }
    log.beat("loadInstance ready · " + v.label + " · " + ((Date.now() - loadStart) / 1000).toFixed(1) + "s");
    return instanceHandle(engine, key);
  } catch (e) {
    log.error("loadInstance · load failed for " + v.id, e);
    return scriptedOnlyHandle("load failed: " + (e && e.message ? e.message : ""));
  }
}

export async function unloadModel() {
  if (activeEngine && typeof activeEngine.unload === "function") {
    try { await activeEngine.unload(); } catch (e) { /* ignore */ }
  }
  activeEngine = null;
  activeVariant = null;
}

// ---------- UI: small picker + status string ----------

function setStatus(msg) {
  if (statusEl) statusEl.textContent = msg;
}

export function mountModelPicker(targetEl) {
  if (!targetEl) return;
  // Clean reusable mount.
  targetEl.innerHTML = "";

  const wrap = document.createElement("div");
  wrap.className = "model-picker";

  const label = document.createElement("label");
  label.className = "model-picker__label";
  label.textContent = "Model:";
  label.setAttribute("for", "model-picker-select");

  const select = document.createElement("select");
  select.id = "model-picker-select";
  select.className = "model-picker__select";

  for (const k in VARIANTS) {
    const opt = document.createElement("option");
    opt.value = k;
    opt.textContent = VARIANTS[k].label;
    select.appendChild(opt);
  }

  const current = rememberedVariant();
  select.value = current;

  const status = document.createElement("span");
  status.className = "model-picker__status";
  status.textContent = webgpuAvailable() ? "idle" : "scripted mode — no webgpu";
  statusEl = status;
  pickerEl = select;

  // Fire a CustomEvent so drawer-chat can pick up the new handle and rebind.
  select.addEventListener("change", async () => {
    const newKey = select.value;
    rememberVariant(newKey);
    const handle = await loadModel(newKey);
    targetEl.dispatchEvent(
      new CustomEvent("cue:model-loaded", {
        detail: { variant: newKey, handle: handle },
        bubbles: true,
      })
    );
  });

  wrap.appendChild(label);
  wrap.appendChild(select);
  wrap.appendChild(status);
  targetEl.appendChild(wrap);

  return { select, status };
}

// Convenience global so the lifted app.js / debug console can poke at it.
if (typeof window !== "undefined") {
  window.SpectraModel = {
    loadModel,
    unloadModel,
    mountModelPicker,
    rememberedVariant,
  };
}
