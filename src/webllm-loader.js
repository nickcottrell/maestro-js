// webllm-loader.js — dual-model loader with progress + picker UI.
// OWNER: Ninja B.
//
// Backend: @mlc-ai/web-llm via ESM CDN. If the CDN import fails or the model
// fails to initialize in this browser, the loader rejects loudly — chat.js
// catches and flips to scripted fallback. The chassis is honest about state.

const STORAGE_KEY = "spectra-demo:model-variant";
const WEBLLM_CDN = "https://esm.run/@mlc-ai/web-llm";

export const MODEL_VARIANTS = {
  "qwen-0.5b": {
    id: "qwen-0.5b",
    label: "Qwen 0.5B (q4)",
    // MLC model id, lifted from the public WebLLM prebuilt list.
    mlcModel: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
    approxMb: 350,
    approxSeconds: 60
  },
  "qwen-1.5b": {
    id: "qwen-1.5b",
    label: "Qwen 1.5B (q4)",
    mlcModel: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
    approxMb: 1000,
    approxSeconds: 180
  }
};

export const DEFAULT_VARIANT = "qwen-0.5b";

let _engine = null;
let _currentVariant = null;

export function getPreferredVariant() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && MODEL_VARIANTS[v]) return v;
  } catch { /* private mode */ }
  return DEFAULT_VARIANT;
}

export function setPreferredVariant(variant) {
  if (!MODEL_VARIANTS[variant]) return;
  try { localStorage.setItem(STORAGE_KEY, variant); } catch { /* private mode */ }
}

export async function loadModel(variant, onProgress) {
  const spec = MODEL_VARIANTS[variant];
  if (!spec) throw new Error("unknown variant: " + variant);

  // Unload any previous engine so switching forces a fresh download.
  await unloadModel();

  const webllm = await import(WEBLLM_CDN);

  const initProgressCallback = (report) => {
    if (!onProgress) return;
    // WebLLM progress.report = { progress: 0..1, timeElapsed, text }.
    const pct = typeof report.progress === "number" ? Math.round(report.progress * 100) : null;
    onProgress({
      pct,
      mb_loaded: pct != null ? Math.round((pct / 100) * spec.approxMb) : null,
      mb_total: spec.approxMb,
      text: report.text || ""
    });
  };

  const engine = await webllm.CreateMLCEngine(spec.mlcModel, { initProgressCallback });
  _engine = engine;
  _currentVariant = variant;

  return {
    variant,
    spec,
    async chat(messages, opts = {}) {
      const resp = await engine.chat.completions.create({
        messages,
        temperature: opts.temperature ?? 0.7,
        max_tokens: opts.maxTokens ?? 200
      });
      return resp.choices?.[0]?.message?.content ?? "";
    }
  };
}

export async function unloadModel() {
  if (_engine && typeof _engine.unload === "function") {
    try { await _engine.unload(); } catch { /* ignore */ }
  }
  _engine = null;
  _currentVariant = null;
}

export function getCurrentVariant() {
  return _currentVariant;
}

// Mount the picker UI inside [data-cue-slot="model-state"].
// onVariantChange(variant) is called when the user switches.
export function mountModelPicker(slot, onVariantChange) {
  if (!slot) return null;

  // Picker wraps a native <select>. Two states sit alongside: variant chooser +
  // a status line. We append rather than replace so model-state text can be
  // set independently by chat.js.
  const wrap = document.createElement("span");
  wrap.className = "model-picker";

  const select = document.createElement("select");
  select.setAttribute("aria-label", "model variant");
  select.dataset.cuePicker = "model-variant";
  for (const key of Object.keys(MODEL_VARIANTS)) {
    const spec = MODEL_VARIANTS[key];
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = spec.label + " (~" + spec.approxMb + " MB, ~" + spec.approxSeconds + "s)";
    select.appendChild(opt);
  }
  select.value = getPreferredVariant();

  select.addEventListener("change", () => {
    setPreferredVariant(select.value);
    if (typeof onVariantChange === "function") onVariantChange(select.value);
  });

  wrap.appendChild(select);
  slot.appendChild(wrap);

  return { select, setVariant: (v) => { select.value = v; } };
}
