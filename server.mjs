#!/usr/bin/env bun

// ═════════════════════════════════════════════════════════════════════════════
// Multi-Provider OAuth Proxy Server — Entry Point
//
// This is the thin entry point that wires together the modular components:
//   lib/constants.mjs       — Configuration constants
//   lib/tokens.mjs          — Token persistence
//   lib/models.mjs          — Provider detection & model definitions
//   lib/transforms.mjs      — Format conversion utilities
//   lib/providers/*.mjs     — Provider-specific OAuth & proxy logic
//   lib/handler.mjs         — HTTP request handler
//   lib/cli.mjs             — Interactive CLI authentication
// ═════════════════════════════════════════════════════════════════════════════

import { HOST, PORT } from "./lib/constants.mjs";
import { tokens } from "./lib/tokens.mjs";
import { handleRequest } from "./lib/handler.mjs";
import { closeRL, showStatusAndPrompt } from "./lib/cli.mjs";

// ── Re-exports for testing ───────────────────────────────────────────────────
// All pure/testable functions are re-exported here so server.test.mjs can
// continue to import from "./server.mjs" without changes, though tests can
// also import directly from the lib/ modules.

export {
  detectProvider,
  resolveGoogleModel,
  isAntigravityModel,
  parseGoogleRefresh,
  decodeJWT,
  normalizeCodexModel,
  CODEX_MODEL_MAP,
  ALL_MODELS,
} from "./lib/models.mjs";

export {
  openaiToGemini,
  geminiToOpenaiResponse,
  openaiToAnthropic,
  anthropicToOpenaiResponse,
  openaiChatToCodexResponses,
  codexResponseToOpenaiChat,
  parseCodexSseForFinalResponse,
  stripToolPrefix,
  transformAnthropicRequestBody,
} from "./lib/transforms.mjs";

// ═════════════════════════════════════════════════════════════════════════════
// MAIN
// ═════════════════════════════════════════════════════════════════════════════

async function main() {
  const args = process.argv.slice(2);
  const skipPrompt = args.includes("--no-prompt") || args.includes("--start") || process.env.PROXY_NO_PROMPT === "1";

  await showStatusAndPrompt(skipPrompt);
  closeRL();

  // Start the server
  const configuredProviders = [
    tokens.anthropic && "Anthropic",
    tokens.google && "Google",
    tokens.openai && "OpenAI",
  ].filter(Boolean);

  console.log(`\nProxy server starting on http://${HOST}:${PORT}`);
  console.log(`Providers: ${configuredProviders.join(", ") || "none"}\n`);

  const server = Bun.serve({
    hostname: HOST,
    port: PORT,
    idleTimeout: 255, // Max value — LLM responses can take 60+ seconds
    fetch: handleRequest,
  });

  console.log("Endpoints:");
  console.log(`  Anthropic native: POST http://${HOST}:${PORT}/v1/messages`);
  console.log(`  OpenAI compat:    POST http://${HOST}:${PORT}/v1/chat/completions`);
  console.log(`  Models:           GET  http://${HOST}:${PORT}/v1/models`);
  console.log(`\nProvider routing (via model name in /v1/chat/completions):`);
  console.log(`  antigravity-*, gemini-*  → Google Antigravity`);
  console.log(`  gpt-*, *codex*           → OpenAI Codex`);
  console.log(`  claude-*, (default)      → Anthropic Claude`);
  console.log(`\nReady to accept requests.\n`);
}

// Only start the server when run directly (not when imported for testing)
const isMainModule = typeof Bun !== "undefined"
  ? Bun.main === import.meta.path
  : process.argv[1] && import.meta.url.endsWith(process.argv[1]);

if (isMainModule) {
  main().catch((e) => {
    console.error("Fatal:", e.message);
    console.error(e.stack);
    process.exit(1);
  });
}
