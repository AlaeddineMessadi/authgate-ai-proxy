// ═════════════════════════════════════════════════════════════════════════════
// TOKEN USAGE TRACKING
//
// Tracks input/output token usage per request, per model, and over time.
// Persists to disk so stats survive restarts.
// ═════════════════════════════════════════════════════════════════════════════

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { CONFIG_DIR } from "./constants.mjs";

const USAGE_FILE = join(CONFIG_DIR, "usage.json");
const FLUSH_INTERVAL_MS = 10_000; // flush to disk every 10s

// ── Data structure ───────────────────────────────────────────────────────────
//
// {
//   totals: { input: 0, output: 0, requests: 0 },
//   models: {
//     "claude-opus-4-6": { input: 0, output: 0, requests: 0 },
//     ...
//   },
//   timeline: [
//     { ts: "2026-02-17T18:00:00Z", model: "...", provider: "...", input: 100, output: 50 },
//     ...
//   ]
// }

let data = { totals: { input: 0, output: 0, requests: 0 }, models: {}, timeline: [] };
let dirty = false;

// ── Load / save ──────────────────────────────────────────────────────────────

export function load() {
  try {
    if (existsSync(USAGE_FILE)) {
      const raw = readFileSync(USAGE_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      // Merge with defaults in case file is from older version
      data = {
        totals: { input: 0, output: 0, requests: 0, ...parsed.totals },
        models: parsed.models || {},
        timeline: parsed.timeline || [],
      };
    }
  } catch {
    // Corrupted file — start fresh
  }
}

function save() {
  if (!dirty) return;
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(USAGE_FILE, JSON.stringify(data, null, 2), "utf-8");
    dirty = false;
  } catch {
    // Best-effort — don't crash the proxy
  }
}

// Load on import
load();

// Periodic flush
setInterval(save, FLUSH_INTERVAL_MS).unref();

// Flush on exit
process.on("exit", save);
process.on("SIGINT", () => { save(); process.exit(0); });
process.on("SIGTERM", () => { save(); process.exit(0); });

// ── Record usage ─────────────────────────────────────────────────────────────

/**
 * Record token usage for a single request.
 * @param {string} model    — model ID (e.g. "claude-opus-4-6")
 * @param {string} provider — "anthropic" | "google" | "openai"
 * @param {number} input    — input token count
 * @param {number} output   — output token count
 */
export function recordUsage(model, provider, input, output) {
  const inp = input || 0;
  const out = output || 0;
  if (inp === 0 && out === 0) return; // nothing to record

  // Totals
  data.totals.input += inp;
  data.totals.output += out;
  data.totals.requests += 1;

  // Per model
  if (!data.models[model]) {
    data.models[model] = { input: 0, output: 0, requests: 0, provider };
  }
  data.models[model].input += inp;
  data.models[model].output += out;
  data.models[model].requests += 1;

  // Timeline entry
  data.timeline.push({
    ts: new Date().toISOString(),
    model,
    provider,
    input: inp,
    output: out,
  });

  // Cap timeline to last 10,000 entries to prevent unbounded growth
  if (data.timeline.length > 10_000) {
    data.timeline = data.timeline.slice(-10_000);
  }

  dirty = true;
}

// ── Query usage ──────────────────────────────────────────────────────────────

/**
 * Get full usage data.
 * @param {object} opts
 * @param {string} [opts.since]  — ISO timestamp; only include timeline entries after this
 * @param {string} [opts.model]  — filter timeline to a specific model
 * @returns {object}
 */
export function getUsage(opts = {}) {
  let timeline = data.timeline;

  if (opts.since) {
    const sinceTs = new Date(opts.since).getTime();
    timeline = timeline.filter((e) => new Date(e.ts).getTime() >= sinceTs);
  }
  if (opts.model) {
    timeline = timeline.filter((e) => e.model === opts.model);
  }

  // Compute filtered totals from timeline if any filter is active
  if (opts.since || opts.model) {
    const filtered = { input: 0, output: 0, requests: 0 };
    const filteredModels = {};
    for (const e of timeline) {
      filtered.input += e.input;
      filtered.output += e.output;
      filtered.requests += 1;
      if (!filteredModels[e.model]) {
        filteredModels[e.model] = { input: 0, output: 0, requests: 0, provider: e.provider };
      }
      filteredModels[e.model].input += e.input;
      filteredModels[e.model].output += e.output;
      filteredModels[e.model].requests += 1;
    }
    return { totals: filtered, models: filteredModels, timeline, allTime: data.totals };
  }

  return { totals: data.totals, models: data.models, timeline };
}

/**
 * Reset all usage data.
 */
export function resetUsage() {
  data = { totals: { input: 0, output: 0, requests: 0 }, models: {}, timeline: [] };
  dirty = true;
  save();
}
