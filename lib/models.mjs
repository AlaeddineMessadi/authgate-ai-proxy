// ═════════════════════════════════════════════════════════════════════════════
// PROVIDER DETECTION & MODEL DEFINITIONS
// ═════════════════════════════════════════════════════════════════════════════

import { GOOGLE_DEFAULT_PROJECT_ID } from "./constants.mjs";

export function detectProvider(model) {
  if (!model) return "anthropic";
  const m = model.toLowerCase();
  // Google Antigravity models
  if (m.startsWith("antigravity-") || m.startsWith("gemini-")) return "google";
  // OpenAI Codex / GPT models
  if (m.startsWith("gpt-") || m.includes("codex") || m.startsWith("openai/")) return "openai";
  // Default to Anthropic
  return "anthropic";
}

/**
 * Determine whether a model should use Antigravity routing (daily endpoint +
 * Antigravity UA) vs Gemini CLI routing (prod endpoint + CLI headers).
 *
 * Antigravity models: antigravity-* prefix, Claude models via Google, Gemini 3
 * Gemini CLI models: gemini-2.x, gemini-3-*-preview (bare gemini- prefix)
 */
export function isAntigravityModel(model) {
  if (!model) return false;
  const m = model.toLowerCase();
  if (m.startsWith("antigravity-")) return true;
  // Claude models via Google always use Antigravity
  if (m.includes("claude")) return true;
  return false;
}

/**
 * Resolve an Antigravity model name to the actual API model name.
 *
 * Two routing paths:
 * - Antigravity (daily endpoint): gemini-3-flash, gemini-3-pro-low, claude-sonnet-4-5, etc.
 * - Gemini CLI (prod endpoint): gemini-3-flash-preview, gemini-3-pro-preview, gemini-2.5-pro, etc.
 *
 * For Antigravity path:
 *   antigravity-gemini-3-pro  → gemini-3-pro-low  (pro needs tier suffix, default: low)
 *   antigravity-gemini-3-flash → gemini-3-flash    (flash uses bare name + thinkingLevel param)
 *   antigravity-claude-sonnet-4-5 → claude-sonnet-4-5
 *
 * For Gemini CLI path:
 *   gemini-3-pro-preview → gemini-3-pro-preview (as-is)
 *   gemini-3-flash-preview → gemini-3-flash-preview (as-is)
 *   gemini-2.5-pro → gemini-2.5-pro (as-is)
 */
export function resolveGoogleModel(model) {
  let m = model || "gemini-2.5-pro";
  // Strip provider prefix
  if (m.startsWith("antigravity-")) m = m.slice("antigravity-".length);

  // Gemini API-only alias; current cloudcode endpoint accepts preview model id
  if (m === "gemini-3.1-pro-preview-customtools") m = "gemini-3.1-pro-preview";

  // Legacy alias: Gemini 3 Pro now resolves to Gemini 3.1 Pro
  if (m === "gemini-3-pro") m = "gemini-3.1-pro";
  if (m === "gemini-3-pro-low") m = "gemini-3.1-pro-low";
  if (m === "gemini-3-pro-medium") m = "gemini-3.1-pro-low";
  if (m === "gemini-3-pro-high") m = "gemini-3.1-pro-high";

  // For Antigravity routing: Gemini 3.1 Pro without tier gets default -low suffix
  const lower = m.toLowerCase();
  if (lower.startsWith("gemini-3.1-pro") && !lower.endsWith("-preview")) {
    // Only add -low if no tier suffix already present
    if (!/-(low|medium|high)$/.test(lower)) {
      m = m + "-low";
    }
  }

  return m;
}

export function parseGoogleRefresh(refresh) {
  const [refreshToken = "", projectId = ""] = (refresh || "").split("|");
  return { refreshToken, projectId: projectId || GOOGLE_DEFAULT_PROJECT_ID };
}

export function decodeJWT(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const decoded = Buffer.from(parts[1], "base64").toString("utf-8");
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

/**
 * OpenAI Codex model map: config name → API model name.
 */
export const CODEX_MODEL_MAP = {
  "gpt-5.1-codex": "gpt-5.1-codex",
  "gpt-5.1-codex-low": "gpt-5.1-codex",
  "gpt-5.1-codex-medium": "gpt-5.1-codex",
  "gpt-5.1-codex-high": "gpt-5.1-codex",
  "gpt-5.1-codex-max": "gpt-5.1-codex-max",
  "gpt-5.1-codex-max-low": "gpt-5.1-codex-max",
  "gpt-5.1-codex-max-medium": "gpt-5.1-codex-max",
  "gpt-5.1-codex-max-high": "gpt-5.1-codex-max",
  "gpt-5.1-codex-max-xhigh": "gpt-5.1-codex-max",
  "gpt-5.2": "gpt-5.2",
  "gpt-5.2-low": "gpt-5.2",
  "gpt-5.2-medium": "gpt-5.2",
  "gpt-5.2-high": "gpt-5.2",
  "gpt-5.2-xhigh": "gpt-5.2",
  "gpt-5.2-codex": "gpt-5.2-codex",
  "gpt-5.2-codex-low": "gpt-5.2-codex",
  "gpt-5.2-codex-medium": "gpt-5.2-codex",
  "gpt-5.2-codex-high": "gpt-5.2-codex",
  "gpt-5.2-codex-xhigh": "gpt-5.2-codex",
  "gpt-5.3-codex": "gpt-5.3-codex",
  "gpt-5.1-codex-mini": "gpt-5.1-codex-mini",
  "gpt-5.1-codex-mini-medium": "gpt-5.1-codex-mini",
  "gpt-5.1-codex-mini-high": "gpt-5.1-codex-mini",
  "gpt-5.1": "gpt-5.1",
  "gpt-5.1-low": "gpt-5.1",
  "gpt-5.1-medium": "gpt-5.1",
  "gpt-5.1-high": "gpt-5.1",
  "gpt-5-codex": "gpt-5.1-codex",
  "codex-mini-latest": "gpt-5.1-codex-mini",
  "gpt-5": "gpt-5.1",
};

export function normalizeCodexModel(model) {
  if (!model) return "gpt-5.1";
  // Strip provider prefix
  const modelId = model.includes("/") ? model.split("/").pop() : model;
  // Direct map lookup
  if (CODEX_MODEL_MAP[modelId]) return CODEX_MODEL_MAP[modelId];
  // Case-insensitive
  const lower = modelId.toLowerCase();
  const match = Object.keys(CODEX_MODEL_MAP).find((k) => k.toLowerCase() === lower);
  if (match) return CODEX_MODEL_MAP[match];
  // Pattern fallback
  if (lower.includes("codex-max")) return "gpt-5.1-codex-max";
  if (lower.includes("codex-mini")) return "gpt-5.1-codex-mini";
  if (lower.includes("codex")) return "gpt-5.1-codex";
  if (lower.includes("gpt-5.3")) return "gpt-5.3-codex";
  if (lower.includes("gpt-5.2")) return "gpt-5.2";
  if (lower.includes("gpt-5.1")) return "gpt-5.1";
  if (lower.includes("gpt-5")) return "gpt-5.1";
  return "gpt-5.1";
}

export const ALL_MODELS = [
  // Anthropic — live-tested 2026-02-17
  // Latest generation
  { id: "claude-opus-4-6", owned_by: "anthropic" },
  { id: "claude-sonnet-4-6", owned_by: "anthropic" },
  { id: "claude-sonnet-4-5-20250929", owned_by: "anthropic" },
  { id: "claude-sonnet-4-5", owned_by: "anthropic" },
  { id: "claude-haiku-4-5-20251001", owned_by: "anthropic" },
  { id: "claude-haiku-4-5", owned_by: "anthropic" },
  // Opus family
  { id: "claude-opus-4-5", owned_by: "anthropic" },
  { id: "claude-opus-4-1", owned_by: "anthropic" },
  { id: "claude-opus-4-20250514", owned_by: "anthropic" },
  // Sonnet 4
  { id: "claude-sonnet-4-20250514", owned_by: "anthropic" },
  { id: "claude-sonnet-4-0", owned_by: "anthropic" },
  // Legacy (still active)
  { id: "claude-3-7-sonnet-20250219", owned_by: "anthropic" },
  { id: "claude-3-5-haiku-20241022", owned_by: "anthropic" },
  // Google Antigravity — uses daily endpoint + Antigravity headers
  { id: "antigravity-gemini-3.1-pro-high", owned_by: "google" },
  { id: "antigravity-gemini-3.1-pro-low", owned_by: "google" },
  { id: "antigravity-gemini-3-pro", owned_by: "google" },
  { id: "antigravity-gemini-3-flash", owned_by: "google" },
  { id: "antigravity-claude-sonnet-4-6-thinking", owned_by: "google" },
  { id: "antigravity-claude-sonnet-4-5", owned_by: "google" },
  { id: "antigravity-claude-opus-4-5-thinking", owned_by: "google" },
  { id: "antigravity-claude-opus-4-6-thinking", owned_by: "google" },
  { id: "antigravity-gpt-oss-120b", owned_by: "google" },
  // Google Gemini CLI — uses prod endpoint + CLI headers
  { id: "gemini-3.1-pro-preview", owned_by: "google" },
  { id: "gemini-2.5-pro", owned_by: "google" },
  { id: "gemini-2.5-flash", owned_by: "google" },
  { id: "gemini-2.5-flash-lite", owned_by: "google" },
  { id: "gemini-2.0-flash", owned_by: "google" },
  { id: "gemini-3-pro-preview", owned_by: "google" },
  { id: "gemini-3-flash-preview", owned_by: "google" },
  // OpenAI Codex (live-tested 2026-02-16)
  { id: "gpt-5.3-codex", owned_by: "openai" },
  { id: "gpt-5.2", owned_by: "openai" },
  { id: "gpt-5.2-codex", owned_by: "openai" },
  { id: "gpt-5.1", owned_by: "openai" },
  { id: "gpt-5.1-codex", owned_by: "openai" },
  { id: "gpt-5.1-codex-max", owned_by: "openai" },
  { id: "gpt-5.1-codex-mini", owned_by: "openai" },
];
