// log.js — branded console logging for spectra-demo.
//
// Each module gets a colored prefix and a small structured API. The first
// import fires a one-time startup banner so visitors who open DevTools see
// the chassis announce itself — the console is part of the demo, not a
// hidden channel.
//
// Usage (modules):
//   import { make } from "./log.js";
//   const log = make("tokens");
//   log.boot("loaded");
//
// Usage (classic scripts, after this module evaluates):
//   const log = window.SpectraLog.make("substrate-stub");
//   log.info("ready");

const BRAND_BG = "#0f2d3d";
const BRAND_FG = "#7fd4ff";
const BRAND_MUTED = "#9bb";

// Per-module color from the VRGB wheel — each module gets its own hue so
// related lines cluster visually in the console.
const PALETTE = {
  "tokens":         { bg: "#268FD8", fg: "#fff" }, // blue
  "webllm":         { bg: "#7CC242", fg: "#fff" }, // green
  "drawer":         { bg: "#E8A33B", fg: "#fff" }, // amber
  "pipeline":       { bg: "#B85FD6", fg: "#fff" }, // violet
  "substrate-stub": { bg: "#51D6BE", fg: "#073" }, // teal
  "demo":           { bg: BRAND_BG,  fg: BRAND_FG },
};

const TAG_STYLE = "padding:1px 8px; border-radius:3px; font-weight:600; font-family:ui-monospace, SFMono-Regular, Menlo, monospace;";

function styleFor(name) {
  const c = PALETTE[name] || { bg: "#666", fg: "#fff" };
  return `${TAG_STYLE} background:${c.bg}; color:${c.fg};`;
}

function tag(name) {
  // pad short names so all prefixes align in the console
  const padded = name.length < 14 ? (name + "              ").slice(0, 14) : name;
  return ` ${padded} `;
}

let bannerFired = false;

function fireBanner() {
  if (bannerFired) return;
  bannerFired = true;

  const wrap = `background:${BRAND_BG}; color:${BRAND_FG}; padding:6px 14px; font-family:ui-monospace, monospace; font-weight:700;`;
  const sub  = `background:${BRAND_BG}; color:${BRAND_MUTED}; padding:4px 14px 6px; font-family:ui-monospace, monospace; font-size:11px;`;

  console.log(
    "%c spectra-demo \n%c chassis · synthetic substrate · client-side WebLLM ",
    wrap + "font-size:16px;",
    sub
  );
  console.log(
    "%c the console is part of the demo. each module logs its own beat. ",
    `color:${BRAND_MUTED}; padding:2px 14px 6px; font-family:ui-monospace, monospace; font-size:11px;`
  );
}

export function make(name) {
  fireBanner();
  const style = styleFor(name);
  const prefix = tag(name);

  const fmt = (icon) => [`%c${prefix}%c ${icon}`, style, ""];

  return {
    // boot lines for module init — visually emphasized with ▶
    boot: (msg, ...rest) => {
      const [a, b, c] = fmt("▶");
      console.log(a, b, c, msg, ...rest);
    },
    // normal info trace
    info: (msg, ...rest) => {
      const [a, b, c] = fmt("·");
      console.log(a, b, c, msg, ...rest);
    },
    // explicit beat — for things visitors should see
    beat: (msg, ...rest) => {
      const [a, b, c] = fmt("◆");
      console.log(a, b, c, msg, ...rest);
    },
    warn: (msg, ...rest) => {
      console.warn(`%c${prefix}`, style, "⚠", msg, ...rest);
    },
    error: (msg, ...rest) => {
      console.error(`%c${prefix}`, style, "✕", msg, ...rest);
    },
    group: (msg) => {
      console.group(`%c${prefix}`, style, "▼", msg);
    },
    groupEnd: () => console.groupEnd(),
    table: (data) => console.table(data),
  };
}

// Classic-script bridge: substrate-stub.js and pipeline.js are loaded as
// non-module scripts. Expose make() on window so they can grab a logger.
if (typeof window !== "undefined") {
  window.SpectraLog = { make };
  // Fire the banner immediately when log.js is loaded as a module, so even
  // if no other module is imported the banner still prints.
  fireBanner();
}
