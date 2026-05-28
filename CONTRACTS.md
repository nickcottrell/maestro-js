# spectra-demo — Contracts

**Status:** v0, pre-fan-out. This is the hard interface between the three swarm slices. Files listed under "owns" may only be edited by that owner. Files under "reads" may be read but not modified.

---

## File ownership

| Owner | Owns (writes) | Reads only |
|---|---|---|
| **Ninja A** (shell + gov + deploy) | `index.html`, `src/chassis.css`, `src/haberdash-compact.css`, `src/presence.js`, `docs/policies/*`, `.github/workflows/pages.yml`, `README.md` | `CONTRACTS.md` |
| **Ninja B** (chat + tokens + model) | `src/tokens.js`, `src/chat.js`, `src/webllm-loader.js`, `src/scripted-fallback.json`, `src/pirate-slider.js` | `CONTRACTS.md`, `src/substrate.json` |
| **Ninja C** (substrate + pipeline) | `src/substrate.json`, `src/pipeline.js`, `src/seeds/*` | `CONTRACTS.md`, `src/tokens.js` |
| **Foreagent** | `CONTRACTS.md`, the initial scaffold | — |

No file is edited by more than one owner. Period.

---

## Contract 1: `src/substrate.json`

Single root file. Hydrated once on page load. Lifted as a subset of the live pipeline payload shape so the render code from cue-vox can run unmodified.

### Shape

```jsonc
{
  "today": {
    "iso": "2026-05-27",
    "label": "Wednesday, May 27",
    "weather": { "emoji": "⛅", "high_f": 72, "low_f": 54, "desc": "partly cloudy" }
  },
  "ambient_line": "Mid-week mid-state — three projects warm, routines holding, one band drifting.",
  "today_notes": [
    { "id": "note-001", "body": "...", "author": "user" }
  ],
  "active_tracks": [
    {
      "tag": "deep-work",
      "name": "Deep Work",
      "hex": "#268FD8",
      "completion": 45,
      "heat_histogram": [
        { "weekday": "Mon", "iso": "2026-05-25", "heat": 30, "is_today": false },
        { "weekday": "Tue", "iso": "2026-05-26", "heat": 50, "is_today": false },
        { "weekday": "Wed", "iso": "2026-05-27", "heat": 75, "is_today": true }
      ],
      "notes": [
        { "id": "n-101", "body": "Focused block held this morning.", "author": "synthetic" }
      ]
    }
  ],
  "muted_tracks": [],
  "routines": [
    {
      "id": "r-yoga",
      "name": "Yoga",
      "hex": "#51D682",
      "today_state": "committed",
      "done_count": 2,
      "committed_count": 1,
      "potential_count": 1,
      "days": [
        { "weekday": "Mon", "day_num": 25, "iso": "2026-05-25", "state": "done", "is_today": false },
        { "weekday": "Tue", "day_num": 26, "iso": "2026-05-26", "state": "done", "is_today": false },
        { "weekday": "Wed", "day_num": 27, "iso": "2026-05-27", "state": "committed", "is_today": true }
      ],
      "notes": []
    }
  ],
  "muted_routines": [],
  "bands": {
    "this_week": [ { "id": "b-001", "title": "...", "iso": "2026-05-29" } ],
    "next_week": [],
    "sooner": [],
    "later": []
  },
  "moved_lines": [],
  "horizon": [
    { "title": "...", "iso": "2026-06-10" }
  ]
}
```

### Rules
- Persona is synthetic. Generic healthy week. No Nick data.
- `today` is mid-week Wednesday — populated state, things in motion, one drift signal.
- `active_tracks` count: 3–4. Enough to feel lived-in, not a wall.
- `routines` count: 2–3.
- Every track has at least one note. Notes read like real people wrote them.
- Hex values use the VRGB hue wheel (lifted from the live system).
- All ISO dates anchored to the same week (`2026-05-25` Monday → `2026-05-31` Sunday).

---

## Contract 2: `data-cue-*` DOM hooks

The chassis shell (Ninja A) ships HTML with every hook present. Renderers (Ninja B for chat, Ninja C for pipeline) populate the hooks at runtime via DOM query. Nothing in JS queries by class or structural path.

### Required hooks on `index.html`

**Top-level surfaces:**
```html
<main data-cue-surface="pipeline">…</main>
<aside data-cue-surface="chat">…</aside>
```

**Pipeline subtree (Ninja C populates):**
```
[data-cue-surface="pipeline"]
  [data-cue-region="today"]               <!-- header card -->
    [data-cue-slot="today-label"]
    [data-cue-slot="ambient"]
    [data-cue-slot="weather"]
    [data-cue-slot="moved"]
    [data-cue-notes][data-node-type="date"][data-node-id="<iso>"]
      [data-notes-list]
  [data-cue-region="tracks"]              <!-- projects card -->
    [data-cue-slot="tracks-list"]
      [data-track-tag="…"][data-track-name="…"]
        [data-track-name-display]
        [data-cue-slot="track-heatbars"]
        input[type=range][data-track-tag="…"]
        [data-notes-count]
        [data-cue-notes][data-node-type="project"][data-node-id="<tag>"]
          [data-notes-list]
  [data-cue-region="routines"]
    [data-cue-slot="routines-list"]
      [data-routine-id="…"]
        [data-cue-slot="routine-dots"]
          [data-routine-dot][data-routine-id="…"][data-date="<iso>"][data-state="…"]
        [data-cue-notes][data-node-type="routine"][data-node-id="<id>"]
  [data-cue-region="bands"]
    [data-cue-slot="band"][data-band="this-week|next-week|sooner|later"]
  [data-cue-region="horizon"]
    [data-cue-slot="horizon-list"]
```

**Chat subtree (Ninja B populates):**
```
[data-cue-surface="chat"]
  [data-cue-region="messages"]
    [data-cue-slot="message-list"]
  [data-cue-region="input"]
    [data-cue-slot="text-input"]
    [data-cue-slot="slider-pirate"]
      input[type=range][data-cue-slider="pirate"]
  [data-cue-region="status"]
    [data-cue-slot="model-state"]     <!-- "loading" / "ready" / "fallback" / "pretending" -->
    [data-cue-slot="presence-dot"]    <!-- one primitive, multi-source -->
```

### Rule
Renderer JS only manipulates content inside its own `[data-cue-surface="…"]` subtree. Cross-surface DOM mutation is forbidden — communicate via `tokens.js`.

---

## Contract 3: `src/tokens.js`

Ninja B owns the implementation. Ninja C and Ninja A consume only the exported API. The API surface below is FROZEN — implementation can change, signatures cannot.

### Storage
- `sessionStorage` keyed `spectra-demo:tokens` — cleared on tab close.
- Decay runs on read; nothing persists temperature snapshots.
- No filesystem, no visibility tiers, no verification challenges, no heat zones.

### Exported API

```js
// Create a token. Returns the token object.
export function createToken({ label, value, tags = [], baseTemp = 60, halfLifeMinutes = 6 })
  // halfLifeMinutes default = 6 → meaningful cooling visible inside the 5-min session

// Get a token by id. Computes current temperature on read.
export function getToken(id) // → { id, label, value, tags, currentTemp, baseTemp, halfLifeMinutes, createdAt }

// List tokens, optionally filtered.
export function listTokens({ tag, minTemp } = {}) // → token[]

// Bump a token's temperature back to its baseTemp.
export function heatToken(id, reason = "explicit_reference")

// Decay curve (exposed for renderers): tempAtAge(baseTemp, ageMinutes, halfLifeMinutes)
export function tempAtAge(baseTemp, ageMinutes, halfLifeMinutes)
```

### Decay math
Standard half-life: `temp = baseTemp * 0.5 ** (ageMinutes / halfLifeMinutes)`. Floor at 0. Read-time only, no background timers.

### Slider integration
Slider value pins to a thermal token. Spec:
- Token label: `slider:<name>` (e.g. `slider:pirate`).
- Value: `{ position: 0..100, semantic: "low|mid|high" }`.
- `baseTemp: 80`, `halfLifeMinutes: 3` — pirate dialect cools off if user ignores the slider for ~3 min.
- Slider write commits **before** any consumer reads. Use `createToken` synchronously on `input` event.

---

## Compute caps (all enforced in `chat.js`)

Three-cap stack. When any cap trips, fall back to scripted mode (a complete experience, not a failure):
1. **Session timer** — 5 min from first message → reset.
2. **Per-session chat cap** — 10 user messages → scripted only.
3. **Global daily ceiling** — counter in localStorage; default 200 calls/day → scripted only when hit.

Scripted fallback corpus: `src/scripted-fallback.json`. Ninja B authors. Should cover the canonical demo path end-to-end.

---

## Model size: tunable, not picked

Ninja B implements **both** Qwen variants and exposes a picker in the chat surface:

| Variant | Approx download | Approx wait on 50 Mbps |
|---|---|---|
| Qwen 0.5B (q4) | ~350 MB | ~60 s |
| Qwen 1.5B (q4) | ~1.0 GB | ~3 min |

UI: a small selector near `[data-cue-slot="model-state"]`. Default to **0.5B** (faster onramp). User can switch — switch triggers a fresh download with a visible progress indicator. Stored choice in `localStorage` so reload remembers.

Principle: **faster ≠ better**. The chassis surfaces the tradeoff, the user decides. Same posture as the talk-like-a-pirate slider — the input IS the dispatch, not a hidden tuning knob.

The "pretending to do this now" declaration applies in both modes — the lesser model is intentionally obvious; the bigger model is honest about its own limits.

---

## Governance compact mirror (Ninja A)

`docs/policies/` carries a compact version of the maestro doctrine ladder:
- `constitutional-foundation.md` — same axioms, shorter prose.
- `doctrines/` — at least 2: `dumb-by-design.md`, `data-sensitivity.md` (demo-scope: "this is a synthetic-only surface; nothing real ever lands here").
- `statutes/` — at least 1: `local-only-persistence.md` ("no network call writes user data anywhere").
- `regulations/` — at least 1: `scripted-fallback.md` (governs the cap → fallback behavior).

The ladder is the differentiator. Not skipping it is the load-bearing move.

---

## Versioning

Bump `VERSION` in this file when any contract surface changes. Each ninja checks the version at the top of their work session.

**Current: `v0.1.0` — pre-fan-out**
