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

import { spawn } from "child_process";
import { writeFileSync, readFileSync, unlinkSync, existsSync } from "fs";
import { join } from "path";

import { HOST, PORT, CONFIG_DIR } from "./lib/constants.mjs";
import { tokens } from "./lib/tokens.mjs";
import { ALL_MODELS } from "./lib/models.mjs";
import { handleRequest } from "./lib/handler.mjs";
import { closeRL, showStatusAndPrompt } from "./lib/cli.mjs";
import { getUsage, load as reloadUsage } from "./lib/usage.mjs";

const PID_FILE = join(CONFIG_DIR, "proxy.pid");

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
// HELPERS
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Print CLI help/usage and exit.
 */
function printHelp() {
  const b = "\x1b[1m";   // bold
  const d = "\x1b[2m";   // dim
  const r = "\x1b[0m";   // reset
  const c = "\x1b[36m";  // cyan
  const g = "\x1b[32m";  // green
  const y = "\x1b[33m";  // yellow

  console.log(`
${b}authgate-ai-proxy${r} ${d}v1.0.8${r}
Local OAuth proxy for Anthropic Claude, Google Gemini, and OpenAI Codex.

${b}USAGE${r}
  ${c}bun server.mjs${r} ${d}[options]${r}
  ${c}authgate-proxy${r}  ${d}[options]${r}

${b}OPTIONS${r}
  ${g}-h, --help${r}            Show this help message and exit
  ${g}--no-prompt${r}           Skip interactive auth prompts (use saved tokens)
  ${g}--start${r}               Alias for --no-prompt
  ${g}--background, --bg${r}    Fork the server into the background and exit
  ${g}--stop${r}                Stop a running background server
  ${g}--models${r}              List all available models and exit
  ${g}--status${r}              Show provider auth status and exit
  ${g}--usage${r}               Show token usage statistics and exit
  ${g}--usage --watch${r}       Live-updating usage dashboard (refreshes every 2s)
  ${g}--usage -w${r}            Short alias for --usage --watch

${b}ENVIRONMENT VARIABLES${r}
  ${y}PORT${r}                  Server port            ${d}(default: 4000)${r}
  ${y}HOST${r}                  Bind address           ${d}(default: 0.0.0.0)${r}
  ${y}PROXY_NO_PROMPT${r}       Set to "1" to skip interactive prompts

${b}EXAMPLES${r}
  ${d}# Start with interactive auth setup${r}
  ${c}bun server.mjs${r}

  ${d}# Start silently with saved tokens${r}
  ${c}bun server.mjs --no-prompt${r}

  ${d}# Run in the background on port 8080${r}
  ${c}PORT=8080 bun server.mjs --bg${r}

  ${d}# Stop a background server${r}
  ${c}bun server.mjs --stop${r}

  ${d}# Just list available models${r}
  ${c}bun server.mjs --models${r}

  ${d}# Show token usage statistics${r}
  ${c}bun server.mjs --usage${r}

  ${d}# Live usage dashboard (auto-refreshes)${r}
  ${c}bun server.mjs --usage --watch${r}

${b}ENDPOINTS${r}  ${d}(once running)${r}
  POST /v1/chat/completions   OpenAI-compatible chat  ${d}(routes by model name)${r}
  POST /v1/messages           Anthropic native API    ${d}(Claude only)${r}
  GET  /v1/models             List all available models
  GET  /v1/usage              Token usage statistics   ${d}(?since=ISO&model=ID)${r}
  DELETE /v1/usage            Reset usage data
  GET  /                      Health check + provider status

${b}PROVIDER ROUTING${r}  ${d}(via model name in /v1/chat/completions)${r}
  antigravity-*, gemini-*     ${d}→${r} Google Gemini / Antigravity
  gpt-*, *codex*              ${d}→${r} OpenAI Codex
  claude-*, (default)         ${d}→${r} Anthropic Claude

${b}TOKEN STORAGE${r}
  ~/.config/claude-proxy/tokens.json
`);
}

/**
 * Print all available LLMs grouped by provider, with auth status indicators.
 */
function printAvailableModels() {
  const grouped = {};
  for (const m of ALL_MODELS) {
    const provider = m.owned_by;
    if (!grouped[provider]) grouped[provider] = [];
    grouped[provider].push(m.id);
  }

  const providerLabels = {
    anthropic: "Anthropic Claude",
    google:    "Google Gemini / Antigravity",
    openai:    "OpenAI Codex",
  };

  const providerAuth = {
    anthropic: !!tokens.anthropic,
    google:    !!tokens.google,
    openai:    !!tokens.openai,
  };

  console.log("\n┌──────────────────────────────────────────────────────────┐");
  console.log("│                   Available LLM Models                   │");
  console.log("└──────────────────────────────────────────────────────────┘");

  for (const [provider, models] of Object.entries(grouped)) {
    const label = providerLabels[provider] || provider;
    const authed = providerAuth[provider];
    const status = authed ? "\x1b[32m authenticated \x1b[0m" : "\x1b[31m not configured \x1b[0m";
    console.log(`\n  ${label} [${status}]`);
    console.log("  " + "─".repeat(50));
    for (const id of models) {
      const bullet = authed ? "\x1b[32m●\x1b[0m" : "\x1b[90m○\x1b[0m";
      console.log(`    ${bullet} ${id}`);
    }
  }
  console.log("");
}

/**
 * Print formatted usage stats to terminal and exit.
 */
function printUsage() {
  const data = getUsage({});
  const b = "\x1b[1m";
  const d = "\x1b[2m";
  const r = "\x1b[0m";
  const c = "\x1b[36m";
  const g = "\x1b[32m";
  const y = "\x1b[33m";

  console.log(`\n${b}Token Usage Summary${r}`);
  console.log("═".repeat(55));

  // Totals
  console.log(`\n${b}Totals${r}`);
  console.log(`  Input tokens:  ${c}${data.totals.input.toLocaleString()}${r}`);
  console.log(`  Output tokens: ${c}${data.totals.output.toLocaleString()}${r}`);
  console.log(`  Requests:      ${c}${data.totals.requests.toLocaleString()}${r}`);

  // Per-model breakdown
  const models = Object.entries(data.models);
  if (models.length > 0) {
    console.log(`\n${b}By Model${r}`);
    console.log("  " + "─".repeat(50));

    // Group by provider
    const byProvider = {};
    for (const [name, stats] of models) {
      const prov = stats.provider || "unknown";
      if (!byProvider[prov]) byProvider[prov] = [];
      byProvider[prov].push({ name, ...stats });
    }

    const providerLabels = { anthropic: "Anthropic", google: "Google", openai: "OpenAI" };
    for (const [prov, list] of Object.entries(byProvider)) {
      console.log(`\n  ${y}${providerLabels[prov] || prov}${r}`);
      for (const m of list.sort((a, b) => b.requests - a.requests)) {
        console.log(`    ${g}${m.name}${r}`);
        console.log(`      ${d}${m.requests} req${r}  |  ${d}in: ${m.input.toLocaleString()}${r}  |  ${d}out: ${m.output.toLocaleString()}${r}`);
      }
    }
  } else {
    console.log(`\n  ${d}No usage data recorded yet.${r}`);
  }

  // Recent activity
  if (data.timeline && data.timeline.length > 0) {
    const recent = data.timeline.slice(-5);
    console.log(`\n${b}Recent Requests${r} ${d}(last ${recent.length} of ${data.timeline.length})${r}`);
    console.log("  " + "─".repeat(50));
    for (const entry of recent) {
      const ts = new Date(entry.ts).toLocaleString();
      console.log(`  ${d}${ts}${r}  ${g}${entry.model}${r}  ${d}in:${entry.input} out:${entry.output}${r}`);
    }
  }

  console.log("");
}

/**
 * Build copy/paste curl examples shown at startup.
 */
export function buildStartupCurlExamples(host, port) {
  const curlHost = host === "0.0.0.0" ? "localhost" : host;
  const base = `http://${curlHost}:${port}`;
  return [
    `curl ${base}/v1/chat/completions -H "content-type: application/json" -d '{"model": "gemini-3.1-pro-preview", "messages": [{"role": "user", "content": "Hello"}]}'`,
    `curl ${base}/v1/chat/completions -H "content-type: application/json" -d '{"model": "antigravity-gemini-3.1-pro-low", "messages": [{"role": "user", "content": "Hello"}]}'`,
    `curl ${base}/v1/chat/completions -H "content-type: application/json" -d '{"model": "claude-opus-4-6", "messages": [{"role": "user", "content": "Hello"}]}'`,
  ];
}

/**
 * Write PID file for background mode.
 */
function writePidFile(pid) {
  writeFileSync(PID_FILE, String(pid), "utf-8");
}

/**
 * Stop a background server using the PID file.
 * Returns true if a process was killed, false otherwise.
 */
function stopBackground() {
  if (!existsSync(PID_FILE)) {
    console.log("No background server running (PID file not found).");
    return false;
  }
  const pid = parseInt(readFileSync(PID_FILE, "utf-8").trim(), 10);
  try {
    process.kill(pid, "SIGTERM");
    unlinkSync(PID_FILE);
    console.log(`Stopped background server (PID ${pid}).`);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") {
      unlinkSync(PID_FILE);
      console.log(`Stale PID file removed (process ${pid} was not running).`);
      return false;
    }
    throw e;
  }
}

/**
 * Fork the server into the background.
 */
function launchBackground() {
  const child = spawn(process.execPath, [import.meta.path, "--no-prompt"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PROXY_NO_PROMPT: "1", __PROXY_BG_CHILD: "1" },
  });
  child.unref();
  writePidFile(child.pid);
  console.log(`\nServer launched in background (PID ${child.pid}).`);
  console.log(`Listening on http://${HOST}:${PORT}`);
  console.log(`PID file: ${PID_FILE}`);
  console.log(`\nTo stop:  bun server.mjs --stop`);
}

// ═════════════════════════════════════════════════════════════════════════════
// MAIN
// ═════════════════════════════════════════════════════════════════════════════

async function main() {
  const args = process.argv.slice(2);

  // -h / --help: show help and exit
  if (args.includes("-h") || args.includes("--help")) {
    printHelp();
    process.exit(0);
  }

  // --models: list models and exit
  if (args.includes("--models")) {
    printAvailableModels();
    process.exit(0);
  }

  // --status: show auth status and exit
  if (args.includes("--status")) {
    await showStatusAndPrompt(true);
    closeRL();
    process.exit(0);
  }

  // --usage: show token usage stats (with optional --watch for live refresh)
  if (args.includes("--usage")) {
    const watch = args.includes("--watch") || args.includes("-w");
    if (watch) {
      const CLEAR = "\x1b[2J\x1b[H"; // clear screen + move cursor to top
      const refresh = () => {
        reloadUsage(); // re-read from disk (server writes every 10s)
        process.stdout.write(CLEAR);
        console.log("\x1b[2m  Ctrl+C to exit  |  refreshing every 2s\x1b[0m");
        printUsage();
      };
      refresh();
      setInterval(refresh, 2000);
      // Keep process alive — Ctrl+C exits via default SIGINT
    } else {
      printUsage();
      process.exit(0);
    }
    return;
  }

  // --stop: kill background server and exit
  if (args.includes("--stop")) {
    stopBackground();
    process.exit(0);
  }

  // --background / --bg: fork into background and exit parent
  if ((args.includes("--background") || args.includes("--bg")) && !process.env.__PROXY_BG_CHILD) {
    const skipPrompt = args.includes("--no-prompt") || args.includes("--start") || process.env.PROXY_NO_PROMPT === "1";
    if (!skipPrompt) {
      await showStatusAndPrompt(false);
      closeRL();
    }
    printAvailableModels();
    launchBackground();
    process.exit(0);
  }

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
  console.log(`Providers: ${configuredProviders.join(", ") || "none"}`);

  // Print available models
  printAvailableModels();

  // Write PID file when running as background child
  if (process.env.__PROXY_BG_CHILD === "1") {
    writePidFile(process.pid);
  }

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
  console.log(`  Usage:            GET  http://${HOST}:${PORT}/v1/usage`);
  console.log(`\nProvider routing (via model name in /v1/chat/completions):`);
  console.log(`  antigravity-*, gemini-*  → Google Antigravity`);
  console.log(`  gpt-*, *codex*           → OpenAI Codex`);
  console.log(`  claude-*, (default)      → Anthropic Claude`);
  console.log("\nQuick test examples (copy/paste):");
  for (const line of buildStartupCurlExamples(HOST, PORT)) {
    console.log(`  ${line}`);
  }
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
