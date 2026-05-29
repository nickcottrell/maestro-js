// tools.js — the MCP-shaped tool registry. Pure protocol: no substrate, no
// DOM, no model. This is the same contract the real maestro MCP servers
// (jeff, legacy) expose — name, description, inputSchema, and a result — so the
// demo is a faithful spec-by-example of how the whole system tool-calls.
//
// A "server" (drawer-chat.js) registers domain tools with defineTool(); the
// router and (later) the model call them through callTool(), which validates
// args against the tool's inputSchema before the handler ever runs. The model
// can therefore only pick a tool and fill declared args — it can't free-write
// facts. That's tool-calling enforced in JS, even with a tiny model.
//
// Public API:
//   defineTool(name, { description, inputSchema, handler })
//   listTools()                 -> [{ name, description, inputSchema }]
//   hasTool(name)               -> bool
//   getTool(name)               -> spec | undefined
//   callTool(name, args, ctx)   -> Promise<{ ok, result } | { ok:false, error }>

import { make as makeLog } from "./log.js";
const log = makeLog("tools");

const _tools = new Map();

export function defineTool(name, spec) {
  if (!name || !spec || typeof spec.handler !== "function") {
    log.warn("defineTool · ignored invalid tool '" + name + "'");
    return;
  }
  _tools.set(name, {
    description: spec.description || "",
    inputSchema: spec.inputSchema || { type: "object", properties: {}, required: [] },
    handler: spec.handler,
  });
}

export function hasTool(name) {
  return _tools.has(name);
}

export function getTool(name) {
  return _tools.get(name);
}

// MCP-shaped advertisement: exactly what you'd send a model in a tools list.
export function listTools() {
  const out = [];
  for (const [name, t] of _tools) {
    out.push({ name: name, description: t.description, inputSchema: t.inputSchema });
  }
  return out;
}

// Minimal JSON-Schema validation: required props present, light type coercion,
// unknown props dropped. Enough to enforce the contract without a schema lib.
function validateArgs(args, schema) {
  const out = {};
  const props = (schema && schema.properties) || {};
  const required = (schema && schema.required) || [];

  for (const key of required) {
    const v = args ? args[key] : undefined;
    if (v == null || (typeof v === "string" && v.trim() === "")) {
      return { ok: false, error: "missing required arg '" + key + "'" };
    }
  }
  for (const key in props) {
    if (args == null || args[key] == null) continue;
    const want = props[key].type;
    let val = args[key];
    if (want === "string") val = String(val);
    else if (want === "number") {
      val = Number(val);
      if (Number.isNaN(val)) return { ok: false, error: "arg '" + key + "' must be a number" };
    } else if (want === "boolean") {
      val = val === true || val === "true";
    }
    out[key] = val;
  }
  return { ok: true, args: out };
}

// Dry-run validation without executing — used by the model tool-calling loop
// to check (and repair) a proposed call before it runs. Returns the same shape
// as the internal validator: { ok, args } | { ok:false, error }.
export function validate(name, args) {
  const t = _tools.get(name);
  if (!t) return { ok: false, error: "unknown tool: " + name };
  return validateArgs(args || {}, t.inputSchema);
}

export async function callTool(name, args, ctx) {
  const t = _tools.get(name);
  if (!t) {
    log.warn("callTool · unknown tool '" + name + "'");
    return { ok: false, error: "unknown tool: " + name };
  }
  const v = validateArgs(args || {}, t.inputSchema);
  if (!v.ok) {
    log.warn("callTool · " + name + " · invalid args · " + v.error);
    return { ok: false, error: v.error };
  }
  try {
    const result = await t.handler(v.args, ctx || {});
    log.info("callTool · " + name + " · ok");
    return { ok: true, result: result };
  } catch (e) {
    const msg = (e && e.message) || String(e);
    log.warn("callTool · " + name + " · handler threw · " + msg);
    return { ok: false, error: msg };
  }
}

log.boot("tool registry ready · defineTool / listTools / callTool");
