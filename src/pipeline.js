// pipeline.js -- render substrate.json into the pipeline DOM hooks.
// OWNER: Ninja C. Only manipulates DOM inside [data-cue-surface="pipeline"].
// Reads tokens.js for slider-modulated state if relevant; never writes tokens.
//
// Composition: each render* function owns one region. hydrate() orchestrates.
// All hook queries are scoped to the pipeline surface root.

const SURFACE_SELECTOR = '[data-cue-surface="pipeline"]';

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const key in attrs) {
      const val = attrs[key];
      if (val === null || val === undefined || val === false) continue;
      if (key === "text") {
        node.textContent = val;
      } else if (key === "html") {
        node.innerHTML = val;
      } else if (key.startsWith("on") && typeof val === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else {
        node.setAttribute(key, val === true ? "" : String(val));
      }
    }
  }
  if (children) {
    for (const child of children) {
      if (child == null) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function svgEl(tag, attrs) {
  const ns = "http://www.w3.org/2000/svg";
  const node = document.createElementNS(ns, tag);
  if (attrs) {
    for (const key in attrs) {
      const val = attrs[key];
      if (val === null || val === undefined || val === false) continue;
      node.setAttribute(key, String(val));
    }
  }
  return node;
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function slugify(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "untitled";
}

// ---------------------------------------------------------------------------
// Notes block (shared between date / project / routine surfaces)
// ---------------------------------------------------------------------------

function renderNotesItems(listEl, notes) {
  clear(listEl);
  for (const n of notes) {
    const li = el("li", { class: "pipeline-notes__item", "data-note-id": n.id }, [
      el("span", { class: "pipeline-notes__body", text: n.body }),
      el("span", { class: "pipeline-notes__author-tag", text: " (" + n.author + ")" }),
    ]);
    listEl.appendChild(li);
  }
}

function fillNotesBlock(block, notes, nodeId) {
  if (!block) return;
  if (nodeId !== undefined) block.setAttribute("data-node-id", nodeId);
  const list = block.querySelector("[data-notes-list]");
  if (list) renderNotesItems(list, notes || []);
}

function buildNotesBlock(nodeType, nodeId, notes) {
  const block = el("div", {
    "data-cue-notes": true,
    "data-node-type": nodeType,
    "data-node-id": nodeId,
    class: "pipeline-notes",
  }, [
    el("ul", { class: "pipeline-notes__list", "data-notes-list": true }),
  ]);
  fillNotesBlock(block, notes);
  return block;
}

// ---------------------------------------------------------------------------
// Today header card
// ---------------------------------------------------------------------------

function renderToday(root, substrate) {
  const today = substrate.today || {};
  const labelEl = root.querySelector('[data-cue-slot="today-label"]');
  if (labelEl) labelEl.textContent = today.label || "—";

  const ambientEl = root.querySelector('[data-cue-slot="ambient"]');
  if (ambientEl) ambientEl.textContent = substrate.ambient_line || "";

  const weatherEl = root.querySelector('[data-cue-slot="weather"]');
  if (weatherEl) {
    clear(weatherEl);
    const w = today.weather;
    if (w) {
      weatherEl.appendChild(el("span", { class: "weather__emoji", text: w.emoji || "" }));
      weatherEl.appendChild(document.createTextNode(" "));
      weatherEl.appendChild(el("span", { class: "weather__temps", text: w.high_f + "° / " + w.low_f + "°" }));
      weatherEl.appendChild(document.createTextNode(" "));
      weatherEl.appendChild(el("span", { class: "weather__desc", text: w.desc || "" }));
    } else {
      weatherEl.textContent = "—";
    }
  }

  // Today notes block: set data-node-id to today's ISO, fill the list.
  const notesBlock = root.querySelector('[data-cue-notes][data-node-type="date"]');
  fillNotesBlock(notesBlock, substrate.today_notes || [], today.iso || "");

  // Reset moved lines from any prior render.
  const movedEl = root.querySelector('[data-cue-slot="moved"]');
  if (movedEl) clear(movedEl);
}

// ---------------------------------------------------------------------------
// Heat histogram SVG — lifted from tools/pipeline/web/templates/dashboard.html
// ---------------------------------------------------------------------------

function renderHeatbars(slot, bars, hex) {
  clear(slot);
  if (!bars || !bars.length) return;
  const maxHeat = Math.max(1, ...bars.map(b => b.heat || 0));
  const barW = 8;
  const slotW = 100 / bars.length;

  const svg = svgEl("svg", {
    class: "pipeline-track__heatbars",
    viewBox: "0 0 100 24",
    preserveAspectRatio: "none",
    "aria-hidden": "true",
  });
  svg.appendChild(svgEl("line", {
    x1: 0, y1: 23.5, x2: 100, y2: 23.5,
    stroke: "currentColor", "stroke-opacity": 0.18, "stroke-width": 0.5,
  }));

  bars.forEach((b, i) => {
    const heat = b.heat || 0;
    const ratio = heat > 0 ? heat / maxHeat : 0;
    const h = ratio > 0 ? ratio * 21 : 1;
    const x = (i * slotW) + ((slotW - barW) / 2);
    const rect = svgEl("rect", {
      x, y: 23 - h, width: barW, height: h,
      fill: hex,
      "fill-opacity": b.is_today ? 0.95 : 0.65,
    });
    if (b.is_today) {
      rect.setAttribute("stroke", hex);
      rect.setAttribute("stroke-width", "1");
    }
    const title = svgEl("title", {});
    title.textContent = b.weekday + " " + b.iso + " -- depth " + Math.round(heat) + (b.is_today ? " (today)" : "");
    rect.appendChild(title);
    svg.appendChild(rect);
  });

  slot.appendChild(svg);
}

// ---------------------------------------------------------------------------
// Track tile (single project row, used for initial render + field round-trip)
// ---------------------------------------------------------------------------

// Track snapshots: the last committed completion value per tag. Delta math
// reads from here, then writes the new value back after emitting the line.
const TRACK_SNAPSHOTS = new Map();

function buildTrackTile(track) {
  const tile = el("li", {
    class: "pipeline-track",
    "data-track-tag": track.tag,
    "data-track-name": track.name,
    style: "--track-color: " + track.hex + ";",
  });

  const heatSlot = el("span", {
    class: "pipeline-track__sparkline-slot",
    "data-cue-slot": "track-heatbars",
  });
  renderHeatbars(heatSlot, track.heat_histogram || [], track.hex);

  const slider = el("input", {
    type: "range", min: 0, max: 100, step: 5,
    value: track.completion,
    class: "pipeline-track__input",
    "data-track-tag": track.tag,
    "aria-label": "Completion for " + track.name,
  });

  const noteCount = track.notes ? track.notes.length : 0;
  const badge = el("span", {
    class: "pipeline-track__notes-count",
    "data-notes-count": true,
    title: noteCount + (noteCount === 1 ? " note" : " notes"),
    text: noteCount + (noteCount === 1 ? " note" : " notes"),
  });

  const row = el("div", { class: "pipeline-track__row" }, [
    el("span", { class: "pipeline-track__color-dot", "aria-hidden": "true", style: "background:" + track.hex }),
    el("span", { class: "pipeline-track__name", "data-track-name-display": true, text: track.name }),
    heatSlot,
    el("label", { class: "pipeline-track__slider" }, [slider]),
    badge,
  ]);

  tile.appendChild(row);
  tile.appendChild(buildNotesBlock("project", track.tag, track.notes || []));

  TRACK_SNAPSHOTS.set(track.tag, track.completion);
  return tile;
}

function renderTracks(root, substrate) {
  const listEl = root.querySelector('[data-cue-slot="tracks-list"]');
  if (!listEl) return;
  clear(listEl);
  for (const track of substrate.active_tracks || []) {
    listEl.appendChild(buildTrackTile(track));
  }
}

// ---------------------------------------------------------------------------
// Routines
// ---------------------------------------------------------------------------

function buildRoutineTile(routine) {
  const tile = el("li", {
    class: "pipeline-routine",
    "data-routine-id": routine.id,
    style: "--routine-color: " + routine.hex + ";",
  });

  const dotsSlot = el("div", {
    class: "pipeline-routine__dots",
    "data-cue-slot": "routine-dots",
  });

  for (const day of routine.days || []) {
    const cell = el("span", { class: "pipeline-routine__day-cell" }, [
      el("span", { class: "pipeline-routine__weekday", text: day.weekday + " " + day.day_num }),
      el("span", {
        class: "pipeline-routine__dot" + (day.is_today ? " pipeline-routine__dot--today" : ""),
        "data-routine-dot": true,
        "data-routine-id": routine.id,
        "data-date": day.iso,
        "data-state": day.state || "",
        title: day.weekday + " " + day.day_num + (day.state ? " — " + day.state : " — (none)"),
        "aria-label": routine.name + " on " + day.weekday + " " + day.day_num
          + (day.state ? ": " + day.state : ""),
      }),
    ]);
    dotsSlot.appendChild(cell);
  }

  const noteCount = routine.notes ? routine.notes.length : 0;
  const counts = el("span", {
    class: "pipeline-routine__counts",
    text: "done " + (routine.done_count || 0)
      + " / committed " + (routine.committed_count || 0)
      + " / potential " + (routine.potential_count || 0),
  });

  const row = el("div", { class: "pipeline-routine__row" }, [
    el("span", { class: "pipeline-routine__color-dot", "aria-hidden": "true", style: "background:" + routine.hex }),
    el("span", { class: "pipeline-routine__name", text: routine.name }),
    dotsSlot,
    counts,
    el("span", {
      class: "pipeline-routine__notes-count",
      "data-notes-count": true,
      text: noteCount + (noteCount === 1 ? " note" : " notes"),
    }),
  ]);

  tile.appendChild(row);
  tile.appendChild(buildNotesBlock("routine", routine.id, routine.notes || []));
  return tile;
}

function renderRoutines(root, substrate) {
  const listEl = root.querySelector('[data-cue-slot="routines-list"]');
  if (!listEl) return;
  clear(listEl);
  for (const routine of substrate.routines || []) {
    listEl.appendChild(buildRoutineTile(routine));
  }
}

// ---------------------------------------------------------------------------
// Bands (this_week / next_week / sooner / later)
// ---------------------------------------------------------------------------

const BAND_LABELS = {
  "this-week": "This week",
  "next-week": "Next week",
  "sooner": "Sooner",
  "later": "Later",
};

const BAND_KEY_MAP = {
  "this-week": "this_week",
  "next-week": "next_week",
  "sooner": "sooner",
  "later": "later",
};

function renderBands(root, substrate) {
  const blocks = root.querySelectorAll('[data-cue-slot="band"]');
  blocks.forEach(block => {
    const band = block.getAttribute("data-band");
    const items = (substrate.bands && substrate.bands[BAND_KEY_MAP[band]]) || [];
    clear(block);
    block.appendChild(el("h3", { class: "band__title", text: BAND_LABELS[band] || band }));
    const ul = el("ul", { class: "band__list" });
    if (items.length === 0) {
      ul.appendChild(el("li", { class: "band__empty", text: "(empty)" }));
    } else {
      for (const item of items) {
        const li = el("li", { class: "band__item", "data-band-id": item.id }, [
          el("span", { class: "band__item-title", text: item.title }),
          item.iso ? el("span", { class: "band__item-iso", text: " — " + item.iso }) : null,
        ]);
        ul.appendChild(li);
      }
    }
    block.appendChild(ul);
  });
}

// ---------------------------------------------------------------------------
// Horizon
// ---------------------------------------------------------------------------

function renderHorizon(root, substrate) {
  const listEl = root.querySelector('[data-cue-slot="horizon-list"]');
  if (!listEl) return;
  clear(listEl);
  for (const item of substrate.horizon || []) {
    const li = el("li", { class: "horizon__item" }, [
      el("span", { class: "horizon__title", text: item.title }),
      item.iso ? el("span", { class: "horizon__iso", text: " — " + item.iso }) : null,
    ]);
    listEl.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// Moved lines (delta beat on slider input)
// ---------------------------------------------------------------------------

function prependMovedLine(root, line) {
  const movedEl = root.querySelector('[data-cue-slot="moved"]');
  if (!movedEl) return;
  const li = el("li", { class: "moved-list__item", text: line });
  movedEl.insertBefore(li, movedEl.firstChild);
  // Trim to last 10 to keep the strip readable.
  while (movedEl.children.length > 10) {
    movedEl.removeChild(movedEl.lastChild);
  }
}

function wireSliderDeltas(root) {
  root.addEventListener("input", (event) => {
    const target = event.target;
    if (!target || target.tagName !== "INPUT") return;
    const tag = target.getAttribute("data-track-tag");
    if (!tag) return;

    const newVal = Number(target.value);
    const prev = TRACK_SNAPSHOTS.has(tag) ? TRACK_SNAPSHOTS.get(tag) : newVal;
    // Commit the write BEFORE emitting the delta line (per task spec).
    TRACK_SNAPSHOTS.set(tag, newVal);

    const delta = newVal - prev;
    if (delta === 0) return;
    const sign = delta > 0 ? "+" : "";
    prependMovedLine(root, "~ " + tag + " " + sign + delta + "%");
  });
}

// ---------------------------------------------------------------------------
// Field round-trip: a new track tile from the chat surface
// ---------------------------------------------------------------------------

function todayISO() {
  // Anchored to substrate's "today"; falls back to runtime date.
  const main = document.querySelector(SURFACE_SELECTOR);
  const dateBlock = main && main.querySelector('[data-cue-notes][data-node-type="date"]');
  if (dateBlock) {
    const iso = dateBlock.getAttribute("data-node-id");
    if (iso) return iso;
  }
  return new Date().toISOString().slice(0, 10);
}

function syntheticHistogramOneBarToday(iso) {
  // Wednesday week scaffold matching the substrate. We don't know which
  // weekday the runtime caller hits, so we anchor today as the only lit bar.
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  // Compute the Monday of the week containing the given ISO.
  const todayDate = new Date(iso + "T00:00:00");
  const dow = (todayDate.getDay() + 6) % 7; // 0 = Mon
  const monday = new Date(todayDate);
  monday.setDate(todayDate.getDate() - dow);

  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const dayIso = d.toISOString().slice(0, 10);
    out.push({
      weekday: days[i],
      iso: dayIso,
      heat: dayIso === iso ? 40 : 0,
      is_today: dayIso === iso,
    });
  }
  return out;
}

function wireFieldRoundTrip(root) {
  document.addEventListener("cue:field-round-trip", (event) => {
    const detail = event.detail || {};
    const name = detail.name;
    const hex = detail.hex || "#999999";
    if (!name) return;

    const tag = slugify(name);
    const listEl = root.querySelector('[data-cue-slot="tracks-list"]');
    if (!listEl) return;

    // If a tile with this tag already exists, leave it alone -- no duplicates.
    if (listEl.querySelector('[data-track-tag="' + tag + '"]')) return;

    const iso = todayISO();
    const track = {
      tag,
      name,
      hex,
      completion: 0,
      heat_histogram: syntheticHistogramOneBarToday(iso),
      notes: [],
    };
    listEl.appendChild(buildTrackTile(track));
  });
}

// ---------------------------------------------------------------------------
// Hydrate
// ---------------------------------------------------------------------------

async function hydrate() {
  const root = document.querySelector(SURFACE_SELECTOR);
  if (!root) return;

  let substrate;
  try {
    const res = await fetch("./src/substrate.json", { cache: "no-store" });
    substrate = await res.json();
  } catch (err) {
    console.error("[pipeline] failed to load substrate.json", err);
    return;
  }

  renderToday(root, substrate);
  renderTracks(root, substrate);
  renderRoutines(root, substrate);
  renderBands(root, substrate);
  renderHorizon(root, substrate);

  // Seed any pre-existing moved_lines (typically empty per contract).
  for (const line of (substrate.moved_lines || []).slice().reverse()) {
    prependMovedLine(root, line);
  }

  wireSliderDeltas(root);
  wireFieldRoundTrip(root);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", hydrate);
} else {
  hydrate();
}
