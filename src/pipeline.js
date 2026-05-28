// pipeline.js — render substrate.json into the pipeline DOM hooks.
// OWNER: Ninja C. Only manipulates DOM inside [data-cue-surface="pipeline"].
// Reads tokens.js for slider-modulated state if relevant; never writes tokens.

// STUB — Ninja C implements:
// - fetch substrate.json, hydrate the surface on DOMContentLoaded
// - render today, ambient, weather, moved lines, today_notes
// - render active_tracks with heatbars + completion sliders + notes
// - render routines with day-state dots + notes
// - render bands (this_week / next_week / sooner / later)
// - render horizon list
// - field round-trip: user-named project tile from chat lands here as a new track
// - delta computation on slider input (re-renders the "moved" section)
