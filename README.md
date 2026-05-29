# maestro-js

A browser-only demo of the cue-vox chassis — the same two-pane shape that runs
in production, shrunk to a synthetic week and a small client-side model. No
backend, no build step, no real data. The chassis IS the demo: not a screenshot
tour, not a marketing page.

**Live demo:** <https://nickcottrell.github.io/maestro-js/>

> **Repo status:** private for now, going public soon. The live link above is
> the canonical way to try it until the source opens up.

---

## What it is

A two-pane chassis running entirely in your browser:

- **Pipeline** (main surface) — Today, Projects, Routines, Bands, Horizon,
  rendered from a synthetic flat-file substrate (`data/substrate.json`).
- **Chat** (drawer) — open-model conversation that runs client-side. Default
  0.5B Qwen via WebLLM, with a 1.5B variant as a tunable upgrade. Compute is
  guarded by caps; when a cap trips it falls back to a scripted corpus.
- **Thermal tokens** — the half-life decay primitive, shared across both
  surfaces, stored per-tab.
- **Vector intents + steering** — substrate-grounded intents fire before the
  model; sliders are the dispatch, not a hidden tuning knob.
- **Voice** — optional push-to-talk + TTS, gated behind a one-time unlock.
  TTS uses Microsoft's free Edge neural voices (default British `Sonia`) via a
  tiny no-key proxy (`tts-proxy/`); it falls back to the browser's built-in
  voice if the proxy is unreachable.
- **Presence dot** — one pulsing-dot primitive, multi-source, replacing the
  spinner/avatar split.

It connects to **Spectra** for its visual theme — `static/css/spectra-theme.css`
is a build-time snapshot of the live Spectra VRGB token set. That's the only
sense in which this is a "Spectra" demo: it wears Spectra's theme, it is not
Spectra itself.

Everything production cue-vox does on a much larger substrate, this does on a
small one. The point is the *shape* of the chassis, not the specifics of any
particular week.

---

## Limitations

This is a demo. It is deliberately bounded, and honest about it:

- **Synthetic data only.** The substrate is a hand-authored week designed to
  read like a real one without being any specific person's. Nothing you see is
  real, and no real user data ever lands here.
- **Tiny client-side model.** Chat runs a 0.5B–1.5B Qwen in WebGPU. Expect
  short, sometimes shallow replies — this demonstrates the *integration shape*,
  not frontier model quality. Many "responses" are substrate-grounded intents
  or a scripted fallback, not live inference.
- **First load is heavy.** The model weights download from a public CDN on first
  use (hundreds of MB) and need a **WebGPU-capable browser** (recent
  Chrome/Edge; Safari is spotty). Without WebGPU, chat degrades to the scripted
  fallback.
- **Nothing persists off-device.** Thermal tokens live in `sessionStorage` and
  die on tab close. A few preferences (model size, daily-call counter, voice
  opt-in) live in `localStorage` and clear with site data. There is no account,
  no sync, no server-side state.
- **No real integrations.** The Socket.IO / Flask backend that production uses
  is replaced by a client-side stub (`static/js/substrate-stub.js`) that fakes
  the endpoints from static JSON. The one genuine outbound call is optional:
  if you enable voice, the assistant's reply text is sent to the edge-tts proxy
  (`tts-proxy/`, deployed to Deno) which relays it to Microsoft's free neural
  voice endpoint and streams audio back. No key, no account; disable voice and
  there is zero outbound beyond static asset GETs and the model-weight download.
- **Frozen theme.** The Spectra theme is snapshotted at build time, so it won't
  track live Spectra theme changes.

---

## Run locally

The site is static. From the repo root:

```
python3 serve.py        # serves with no-store cache headers (recommended)
# or
python3 -m http.server 8000
```

then open <http://localhost:8000>. No build step, no package manager, no
toolchain.

Opening `index.html` directly via `file://` mostly works, but ES module imports
are stricter under file URLs — use the local server for the smoother path.

---

## Repo layout

```
index.html                         shell / entry
pipeline.html                      pipeline surface
serve.py                           dev server, no-store cache headers
static/
  css/
    spectra-theme.css              build-time snapshot of the Spectra theme
    cue-vox-theme.css              base cue-vox theme
    pipeline.css                   pipeline surface styles
    style.css                      shell chrome + layout
    vx-glyphs.css                  glyph set
  js/
    app.js                         shell (lifted from cue-vox, backend stubbed)
    substrate-stub.js              fakes Socket.IO + Flask endpoints
    tokens.js                      thermal token API
    pipeline.js                    pipeline renderer
    drawer-chat.js                 chat drawer surface
    webllm-loader.js               client-side model loader
    voice.js                       push-to-talk + TTS
    log.js                         branded console logging
  sounds/                          UI + voice cue audio
data/
  substrate.json                   synthetic week
  cuesheets.json                   cuesheet fixtures
  scripted-fallback.json           cap-trip / no-WebGPU corpus
docs/policies/                     governance ladder, mirrored at demo scale
tts-proxy/                         free edge-tts proxy (Deno) -- neural voices
.github/workflows/pages.yml        static deploy to GitHub Pages
CONTRACTS.md                       swarm interface contract
```

---

## Trust model

- **Local-only persistence.** `sessionStorage` for thermal tokens (dies on tab
  close); `localStorage` for bounded, clearable preferences.
- **Synthetic persona only.** No real user data, ever.
- **No telemetry, no remote write.** Outbound is limited to static asset GETs,
  the opt-in WebLLM weight download from a public CDN, and — only if voice is
  enabled — reply text sent to the edge-tts proxy for synthesis. Nothing is
  logged or persisted server-side; the proxy holds no key and no account.
- **Constitution → doctrine → statute → regulation.** The full governance ladder
  is mirrored at demo scale under `docs/policies/`. Not skipping the ladder is
  the load-bearing move.

For the per-axiom specifics see `docs/policies/constitutional-foundation.md`.

---

## Conventions

- **Separation of concerns.** Semantic HTML, no inline styles, no
  class-as-presentation.
- **Reusable / composable elements.** 3DMATH philosophy — components, not
  one-off blocks.
- **Haberdash design system** under the Spectra theme snapshot.
- **No emojis** in source files unless deliberately part of a payload.
