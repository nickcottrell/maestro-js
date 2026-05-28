# spectra-demo — Contracts v0.2.0

**Posture (per pin 2026-05-28 20:35):** v1 is demo-first. Defer all abuse-hardening (session timer, rate limits, constitutional stress-testing). Kill-switch is the defense — the demo isn't publicized. Compute hole is already plugged because everything runs client-side (WebLLM in the visitor's browser).

**Architecture principle (per pin 20:39):** the JS substrate is a **scale model, not a mockup**. Real token objects with heat, decay, visibility, and a context buffer that summarizes when full. Vocabulary locked to the real substrate — same field names, no inventions, no skips. The JS port doubles as a spec-by-example. If they drift, the demo stops telling the same story.

**Compute (per pin 20:36):** all inference runs client-side via WebLLM. No server, no hosted API key, no abuse surface. Model tuning over infra hardening. Fake-bake carries scripted beats.

---

## What this is

The spectra-demo IS the cue-vox UI shipped publicly. Lift the actual cue-vox templates, lift the actual pipeline dashboard, replace the Flask/Socket.IO backend with a client-side substrate stub that returns synthetic data from a static JSON. Visitors see exactly what runs locally on maestro, with a synthetic week behind it.

---

## File ownership (v0.2.0)

| Owner | Owns (writes) | Reads only |
|---|---|---|
| **Ninja A** (shell lift + stub layer + theme snapshot + deploy) | `index.html` (lifted from cue-vox), `static/css/*` (lifted from cue-vox), `static/css/spectra-theme.css` (snapshot), `static/js/app.js` (lifted from cue-vox with backend stubs), `static/js/substrate-stub.js` (NEW — fakes Socket.IO + Flask endpoints), `static/sounds/*` (if any), `.github/workflows/pages.yml` | `CONTRACTS.md`, `data/substrate.json`, `static/js/tokens.js` |
| **Ninja B** (tokens rewrite + WebLLM + drawer wiring) | `static/js/tokens.js` (NEW schema), `static/js/webllm-loader.js`, `static/js/drawer-chat.js` (NEW — wires existing cue-vox drawer to the substrate-stub + WebLLM), `data/scripted-fallback.json` | `CONTRACTS.md`, `data/substrate.json`, `static/js/app.js` (to know what hooks exist) |
| **Ninja C** (pipeline lift + substrate reshape + cue-sheets) | `pipeline.html` (lifted from pipeline dashboard), `static/css/pipeline.css` (lifted), `static/js/pipeline.js` (lifted with backend stubs), `data/substrate.json` (reshape to real schema), `data/cuesheets.json` (NEW — synthetic manifest with Pipeline cue-sheet) | `CONTRACTS.md`, `static/js/tokens.js` |
| **Foreagent** | `CONTRACTS.md` only | — |

No file edited by more than one owner.

---

## Lift sources (the spine of the work)

Every file in this column is lifted from a maestro file in the right column. Lift = copy verbatim, then surgically replace backend dependencies (Socket.IO, fetch calls, Jinja templating) with the static-substrate equivalent.

| Lifted target (spectra-demo) | Source (maestro) | Owner |
|---|---|---|
| `index.html` | `/Users/nickcottrell/maestro/tools/cue-vox/templates/index.html` | A |
| `static/css/style.css` | `/Users/nickcottrell/maestro/tools/cue-vox/static/css/style.css` | A |
| `static/css/cue-vox-theme.css` | `/Users/nickcottrell/maestro/tools/cue-vox/static/css/cue-vox-theme.css` | A |
| `static/css/vx-glyphs.css` | `/Users/nickcottrell/maestro/tools/cue-vox/static/css/vx-glyphs.css` | A |
| `static/css/spectra-theme.css` | live snapshot of `https://zf8klzvd4k.execute-api.us-east-2.amazonaws.com/prod` | A |
| `static/js/app.js` | `/Users/nickcottrell/maestro/tools/cue-vox/static/js/app.js` (5536 lines — lift with stubs) | A |
| `pipeline.html` | `/Users/nickcottrell/maestro/tools/pipeline/web/templates/dashboard.html` (de-Jinja → static) | C |
| `static/css/pipeline.css` | `/Users/nickcottrell/maestro/tools/pipeline/web/static/pipeline.css` | C |
| `static/js/pipeline.js` | `/Users/nickcottrell/maestro/tools/pipeline/web/static/pipeline.js` (with backend stubs) | C |

Lifts preserve the file's existing class names, IDs, and DOM structure verbatim. The cue-vox shell already has its hooks; we don't invent new ones. Renderers and behavior modules query the EXISTING hooks (`#drawer`, `#cuesheetToggle`, `#cuesheetPanel`, `#pinnedTokens`, etc.) — not a new `data-cue-*` manifest.

---

## Contract 1: `data/substrate.json` — real schema, synthetic content

**Shape is FROZEN to the live `ctx_pipeline_view.metadata.structured` schema.** Top-level keys:

```jsonc
{
  "today": "2026-05-27",                    // ISO date — synthetic mid-week Wed
  "today_label": "Wednesday, May 27",
  "weather_today": { "high_f": 72, "low_f": 54, "desc": "partly cloudy" },
  "ambient": "Mid-week mid-state — three projects warm, routines holding, one band drifting.",
  "what_moved": [],
  "youre_holding": [
    { "label": "pipeline_view", "summary": "...", "temperature": 85.0, "token_id": "ctx_pipeline_view" }
  ],
  "projects": [
    {
      "tag": "deep-work",
      "name": "Deep Work",
      "completion": 45,
      "muted": false,
      "hex": "#268FD8",
      "heat_histogram": [
        { "iso": "2026-05-25", "weekday": "Mon", "heat": 30.0, "is_today": false },
        { "iso": "2026-05-26", "weekday": "Tue", "heat": 50.0, "is_today": false },
        { "iso": "2026-05-27", "weekday": "Wed", "heat": 75.0, "is_today": true },
        { "iso": "2026-05-28", "weekday": "Thu", "heat": 0.0, "is_today": false },
        { "iso": "2026-05-29", "weekday": "Fri", "heat": 0.0, "is_today": false },
        { "iso": "2026-05-30", "weekday": "Sat", "heat": 0.0, "is_today": false },
        { "iso": "2026-05-31", "weekday": "Sun", "heat": 0.0, "is_today": false }
      ],
      "notes": [
        {
          "id": "abc123def456",
          "node_type": "project",
          "node_id": "deep-work",
          "author": "cue-vox",
          "body": "Focused block held this morning.",
          "created_at": "2026-05-27T10:00:00+00:00",
          "updated_at": "2026-05-27T10:00:00+00:00"
        }
      ]
    }
  ],
  "bands": {
    "this_week": { "label": "This Week", "item_count": 3, "weather_aggregate": {...}, "items": [...] },
    "next_week": { "label": "Next Week", "item_count": 5, "weather_aggregate": {...}, "items": [...] },
    "near":      { "label": "Sooner",    "item_count": 7, "weather_aggregate": {...}, "items": [...] },
    "mid":       { "label": "Later",     "item_count": 10, "weather_aggregate": null, "items": [...] }
  },
  "dateless": [],
  "routines": [
    {
      "id": "r-yoga-uuid",
      "name": "Yoga",
      "today_state": "committed",
      "done_count": 2,
      "committed_count": 1,
      "potential_count": 1,
      "days": [
        { "iso": "2026-05-25", "weekday": "Mon", "is_today": false, "state": "done" },
        // ... 7 entries
      ],
      "notes": [...]
    }
  ],
  "muted_routines": [{ "id": "...", "name": "..." }],
  "sections": {
    "routines":        { "hash": "<hex16>", "summary": "N routine(s)" },
    "projects/active": { "hash": "<hex16>", "summary": "N active project(s)" },
    "projects/muted":  { "hash": "<hex16>", "summary": "N muted project(s)" },
    "bands":           { "hash": "<hex16>", "summary": "N band(s)" },
    "horizon":         { "hash": "<hex16>", "summary": "N horizon item(s)" },
    "notes-per-node":  { "hash": "<hex16>", "summary": "N node(s) with notes", "per_node": { "project:<tag>": "<hex16>" } }
  },
  "sections_root": "<hex16>"
}
```

**Rules:**
- Field names are EXACTLY as above. No `baseTemp` (use `base_temp`). No `sooner`/`later` (use `near`/`mid`). Vocabulary lock per pin 20:39.
- Hashes can be `"0000000000000000"` placeholders — they exist so the lifted dashboard doesn't NaN-out on hash checks. Content does not need to be real.
- Persona stays from swarm-1: 4 projects (Deep Work, Garden Rebuild, Novella Draft, Book Club Host), 3 routines (Yoga, Morning Walk, Family Dinner), generic healthy week, no Nick data.
- **Anchor date: Wednesday 2026-05-27.** Week 2026-05-25 → 2026-05-31.

A complete-and-stripped reference exists at the live token `ctx_pipeline_view.metadata.structured` — Ninja C reads it as the shape template and rebuilds with synthetic content.

---

## Contract 2: `static/js/tokens.js` — scale-model cue-mem port

Owns: Ninja B. Implements the **real cue-mem schema**, not a shorthand.

### Token object (FROZEN)
```js
{
  token_id: "ctx_<label>_<unix_ms>",        // not "id"
  type: "text",                              // "text" | "yes_no_response" | "scalar_param" | "document"
  label: "...",
  value: ...,                                // string | object | array
  temperature: 75,                           // current (server-side semantic; we recompute on read)
  base_temp: 75,                             // not "baseTemp"
  half_life_hours: 6,                        // not "halfLifeMinutes" — keep the schema name; map to minutes for demo-scale half-lives where needed via the value field
  visibility: "shared",                      // "global" | "shared" | "private"
  heat_zone: "/spectra-demo",                // stub for the demo
  tags: ["..."],
  created_at: "ISO-8601",                    // not unix ms
  status: "active",                          // "active" | "expired"
  current_temperature: 75.0,                 // computed on read
  thermal_status: "hot",                     // "hot" | "warm" | "cool" | "cold"
  metadata: {}                               // free-form
}
```

### Exported API
```js
export function createToken({ label, value, type = "text", tags = [], visibility = "shared",
                              base_temp = 60, half_life_hours = 6, metadata = {} }) // → token
export function getToken(token_id)                                                   // → token | null
export function listTokens({ tag, min_temp, visibility } = {})                       // → token[]
export function heatToken(token_id, reason = "explicit_reference")                   // → token | null
export function expireToken(token_id)                                                // status → "expired"
export function tempAtAge(base_temp, age_seconds, half_life_hours)                   // decay math
```

### Decay (read-time only)
Half-life curve: `current_temperature = base_temp * 0.5 ** (age_seconds / (half_life_hours * 3600))`. Floor 0. `thermal_status` bins: hot (≥66), warm (33–66), cool (10–33), cold (<10).

### Context buffer (NEW per pin 20:39)
A second stored object: `spectra-demo:context-buffer`, capped at N tokens (default 40). When the buffer overflows, the OLDEST cool/cold tokens are compacted into a summary token (label `ctx_buffer_summary_<ts>`, type `document`) and the originals expire. The summary itself ages normally. Exported:
```js
export function pushBuffer(token_id)               // adds to ordered buffer
export function compactBufferIfFull()              // returns summary token if compaction fired
export function bufferState()                      // { count, capacity, hottest, coldest }
```

### Storage
- `sessionStorage["spectra-demo:tokens"]` — token map keyed by `token_id`. Dies on tab close.
- `sessionStorage["spectra-demo:context-buffer"]` — ordered list of `token_id`s.

### Slider token shape
Slider value is a real cue-mem `scalar_param` token. Re-using the live shape:
```js
{
  token_id: "ctx_slider_pirate_<ts>",
  type: "scalar_param",
  label: "slider:pirate",
  value: { slider: 70, hex: "#...", hsl: [...], semantic: "mid|high|..." },
  base_temp: 80,
  half_life_hours: 0.05,   // 3 minutes in hours — demo-scale
  visibility: "private",
  tags: ["slider", "slider:pirate"],
  ...
}
```

**Slider writes are SYNCHRONOUS on `input` event** — must commit before any downstream read.

---

## Contract 3: backend stub layer (Ninja A's load-bearing module)

`static/js/substrate-stub.js` runs BEFORE `app.js` and `pipeline.js` load, and shimming-replaces the network calls those modules make:

1. **Fake Socket.IO.** Stub `window.io()` to return an object with `.emit(event, data, cb?)`, `.on(event, handler)`, `.connect()`, `.disconnect()`. Event handling is synchronous in-memory: known events return canned responses derived from `data/substrate.json` + `data/cuesheets.json`. Unknown events log to console and no-op.

2. **Fake `fetch()` to backend endpoints.** Intercept any fetch to paths cue-vox uses: `/api/cuesheet/launch`, `/api/recognize`, `/api/speak`, `/api/c2d2/status`, `/api/chip/op`, etc. Return synthetic JSON. Anything not stubbed → real network (so CDN scripts still load).

3. **Cue-sheet listing.** When `app.js` emits `request_cuesheets` (or however it requests them), return the contents of `data/cuesheets.json` — which includes the Pipeline cue-sheet pointing at `./pipeline.html` with panel size `width: 440, height: 956`.

4. **Pinned tokens seed.** Surface the tokens already in the substrate's `youre_holding[]` via the stub layer so the `pinnedTokens` nav renders on load.

Ninja A studies `app.js` to enumerate the events/endpoints that need stubs. Document the inventory in a comment block at the top of `substrate-stub.js`.

---

## Contract 4: `pipeline.html` lift

Ninja C lifts `tools/pipeline/web/templates/dashboard.html` → `pipeline.html`. Replace every `{{ var }}` and `{% block %}` with either:
- A literal value pulled from the substrate at build/static-time, OR
- An empty placeholder element with a known ID/data-attr that `pipeline.js` populates on load.

`pipeline.js` fetches `data/substrate.json` on load and renders into the lifted dashboard's existing hooks (`data-track-tag`, `data-routine-id`, etc.). Lift `tools/pipeline/web/static/pipeline.js` as the base; replace its `/api/*` calls with substrate reads.

**Pipeline cue-sheet config (in `data/cuesheets.json`):**
```json
{
  "tag": "pipeline",
  "name": "Pipeline",
  "icon": "📥",
  "description": "This week's projects, the next 60 days of commitments, and today's view of each window.",
  "panel": {
    "url": "./pipeline.html",
    "width": 440,
    "height": 956,
    "title": "Pipeline"
  }
}
```

Matches the live pin at `chip-blue/vault-pipeline/cue-sheet.yaml`.

---

## Spectra theme: snapshot

Per pin (13:33), theme is snapshotted not live. Ninja A captures:
1. `curl 'https://zf8klzvd4k.execute-api.us-east-2.amazonaws.com/prod/api/node?node_id=haberdash-ui-theme'` → JSON
2. `curl 'https://...prod/api/generate?d1_hsl=...&d2_lab=...&...'` (using the VRGB values from step 1) → CSS tokens + rules

Save the result CSS as `static/css/spectra-theme.css`. Replace the inline `<script>` theme-loader in `index.html` with a static `<link rel="stylesheet" href="/static/css/spectra-theme.css">`. The theme is locked at whatever your local cue-vox is shipping right now — exactly the dogfood beat.

If the AWS endpoint isn't reachable from the build environment, fall back to: lift `cue-vox-theme.css` verbatim as the static fallback (it's the same dogfood, less current).

---

## Voice: stripped (per pin 13:33)

- Strip Whisper/MediaRecorder code paths from `app.js` (or stub them to no-op).
- Replace the "Hold SPACE to talk" instructions with "Type in the drawer to chat".
- Keep the state-dot visual primitive (it serves other purposes).

---

## Compute caps: removed (per pin 20:35)

- Drop the 3-cap session-timer/message-cap/daily-ceiling guard.
- Drop the scripted-fallback corpus's `cap_messages` block (or keep it dormant in the JSON).
- Kill-switch IS the defense: the user can take the demo offline.

---

## Governance (carries forward from swarm-1)

`docs/policies/` ladder stays:
- `constitutional-foundation.md`
- `doctrines/dumb-by-design.md`, `doctrines/data-sensitivity.md`
- `statutes/local-only-persistence.md`
- `regulations/scripted-fallback.md`

Ninja A may refine these to remove references to the deferred compute caps if needed, but the ladder structure stays.

---

## Versioning

**Current: `v0.2.0` — scale-model lift posture.**

Bump on any contract surface change. Each ninja checks version at session start.
