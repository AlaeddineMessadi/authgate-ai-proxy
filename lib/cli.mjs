// ═════════════════════════════════════════════════════════════════════════════
// INTERACTIVE CLI AUTH & OAUTH CALLBACK SERVERS
// ═════════════════════════════════════════════════════════════════════════════

import { createInterface } from "readline";
import { tokens, saveTokens } from "./tokens.mjs";
import { parseGoogleRefresh } from "./models.mjs";
import {
  setGoogleOAuthResolve,
  setOpenaiOAuthResolve,
} from "./handler.mjs";
import { anthropicAuthorize, anthropicExchange, ensureAnthropicToken } from "./providers/anthropic.mjs";
import { googleAuthorize, googleExchange, ensureGoogleToken } from "./providers/google.mjs";
import { openaiAuthorize, openaiExchange, ensureOpenAIToken, getOpenAIAccountId } from "./providers/openai.mjs";

// ── Readline helpers ─────────────────────────────────────────────────────────

let rl = null;

function getRL() {
  if (!rl) rl = createInterface({ input: process.stdin, output: process.stdout });
  return rl;
}

export function closeRL() {
  if (rl) {
    // Remove all listeners but DON'T call rl.close() — that destroys stdin
    // which causes Bun to exit when stdin was /dev/null or a pipe
    rl.removeAllListeners();
    rl.pause();
    rl = null;
  }
}

function prompt(question) {
  return new Promise((resolve) => {
    const r = getRL();
    r.question(question, (answer) => resolve((answer || "").trim()));
    // Handle stdin closing mid-prompt (e.g. piped input)
    r.once("close", () => resolve(""));
  });
}

// ── OAuth Callback Server ────────────────────────────────────────────────────

/**
 * Start a temporary HTTP server to receive an OAuth callback.
 * Returns { promise, cleanup } — caller MUST call cleanup() after the race resolves.
 */
function startOAuthCallbackServer(port, pathPrefix) {
  let resolvePromise;
  let callbackServer;
  let timeoutId;

  const promise = new Promise((resolve) => {
    resolvePromise = resolve;

    if (pathPrefix === "/oauth-callback") {
      setGoogleOAuthResolve(resolve);
    } else {
      setOpenaiOAuthResolve(resolve);
    }

    callbackServer = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === pathPrefix) {
          const code = u.searchParams.get("code");
          if (code) {
            resolve(code);
            return new Response(
              "<html><body><h1>Authentication successful!</h1><p>You can close this tab.</p></body></html>",
              { headers: { "content-type": "text/html" } },
            );
          }
        }
        return new Response("Waiting for OAuth callback...", { status: 200 });
      },
    });

    // Timeout after 120 seconds
    timeoutId = setTimeout(() => {
      resolve(null);
    }, 120_000);
  });

  function cleanup() {
    clearTimeout(timeoutId);
    // Give the browser response time to flush, then stop
    setTimeout(() => {
      try { callbackServer?.stop(); } catch {}
    }, 300);
    setGoogleOAuthResolve(null);
    setOpenaiOAuthResolve(null);
  }

  return { promise, cleanup };
}

// ── Provider Auth Flows ──────────────────────────────────────────────────────

async function authAnthropic() {
  console.log("\n── Anthropic Authentication ──\n");
  console.log("  1) Claude Pro/Max (OAuth - use your subscription)");
  console.log("  2) Console OAuth (creates an API key)");
  console.log("  3) Enter API key manually\n");

  const choice = await prompt("Choice [1/2/3]: ");

  if (choice === "3") {
    const key = await prompt("Enter your Anthropic API key: ");
    tokens.anthropic = { type: "api_key", key };
    saveTokens();
    console.log("API key saved.\n");
    return;
  }

  const mode = choice === "2" ? "console" : "max";
  const { url, verifier } = await anthropicAuthorize(mode);

  console.log("\nOpen this URL in your browser:\n");
  console.log(`  ${url}\n`);

  const code = await prompt("Paste the authorization code here: ");
  const result = await anthropicExchange(code, verifier);
  if (!result) {
    console.error("Anthropic authentication failed.");
    return;
  }

  if (choice === "2") {
    console.log("Creating API key...");
    const apiKeyResult = await fetch(
      "https://api.anthropic.com/api/oauth/claude_cli/create_api_key",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: `Bearer ${result.access}`,
        },
      },
    ).then((r) => r.json());
    tokens.anthropic = { type: "api_key", key: apiKeyResult.raw_key };
  } else {
    tokens.anthropic = result;
  }
  saveTokens();
  console.log("Anthropic authentication successful!\n");
}

async function authGoogle() {
  console.log("\n── Google Antigravity Authentication ──\n");
  const { url, verifier } = await googleAuthorize();

  console.log("Open this URL in your browser:\n");
  console.log(`  ${url}\n`);

  // Start callback server and wait
  console.log("Waiting for OAuth callback on http://localhost:51121/oauth-callback ...");
  console.log("(Or paste the authorization code manually)\n");

  // Race between callback server and manual input
  const { promise: callbackPromise, cleanup } = startOAuthCallbackServer(51121, "/oauth-callback");
  const manualPromise = prompt("Paste the authorization code (or wait for browser callback): ");

  const code = await Promise.race([callbackPromise, manualPromise]);
  cleanup(); // Stop callback server regardless of who won

  if (!code) {
    console.error("Google authentication timed out.");
    return;
  }

  console.log("Exchanging code for tokens...");
  const result = await googleExchange(code, verifier);
  if (!result) {
    console.error("Google authentication failed.");
    return;
  }

  tokens.google = result;
  saveTokens();
  console.log(`Google authentication successful! (${result.email || "unknown user"})\n`);
}

async function authOpenAI() {
  console.log("\n── OpenAI Codex Authentication ──\n");
  const { url, verifier, state } = await openaiAuthorize();

  console.log("Open this URL in your browser:\n");
  console.log(`  ${url}\n`);

  // Start callback server and wait
  console.log("Waiting for OAuth callback on http://localhost:1455/auth/callback ...");
  console.log("(Or paste the authorization code manually)\n");

  const { promise: callbackPromise, cleanup } = startOAuthCallbackServer(1455, "/auth/callback");
  const manualPromise = prompt("Paste the authorization code (or wait for browser callback): ");

  const code = await Promise.race([callbackPromise, manualPromise]);
  cleanup(); // Stop callback server regardless of who won

  if (!code) {
    console.error("OpenAI authentication timed out.");
    return;
  }

  console.log("Exchanging code for tokens...");
  const result = await openaiExchange(code, verifier);
  if (!result) {
    console.error("OpenAI authentication failed.");
    return;
  }

  tokens.openai = result;
  saveTokens();
  console.log("OpenAI authentication successful!\n");
}

export async function interactiveAuth() {
  console.log("\n╔══════════════════════════════════════════════╗");
  console.log("║      Multi-Provider Proxy - Authentication   ║");
  console.log("╚══════════════════════════════════════════════╝\n");

  console.log("Select provider to authenticate:\n");
  console.log("  1) Anthropic (Claude Pro/Max/API key)");
  console.log("  2) Google Antigravity (Gemini via Google OAuth)");
  console.log("  3) OpenAI Codex (ChatGPT Plus/Pro)");
  console.log("  4) Authenticate all providers");
  console.log("  5) Skip (use already saved tokens)\n");

  const choice = await prompt("Choice [1-5]: ");

  if (choice === "1") await authAnthropic();
  else if (choice === "2") await authGoogle();
  else if (choice === "3") await authOpenAI();
  else if (choice === "4") {
    await authAnthropic();
    await authGoogle();
    await authOpenAI();
  } else if (choice === "5") {
    console.log("Skipping authentication.\n");
  } else {
    console.log("Invalid choice, skipping.\n");
  }
}

/**
 * Show status of saved tokens and optionally prompt to add more providers.
 */
export async function showStatusAndPrompt(skipPrompt) {
  const hasAnyAuth = tokens.anthropic || tokens.google || tokens.openai;

  if (!hasAnyAuth && !skipPrompt) {
    await interactiveAuth();
  } else if (!hasAnyAuth && skipPrompt) {
    console.log("\nNo authentication configured. Run without --no-prompt to set up providers.\n");
  } else if (skipPrompt) {
    // Silent status display
    const providers = [
      tokens.anthropic && "Anthropic",
      tokens.google && "Google",
      tokens.openai && "OpenAI",
    ].filter(Boolean);
    console.log(`\nAuthenticated providers: ${providers.join(", ")}`);
  } else {
    // Show status and offer to add more
    console.log("\n── Saved Authentication Status ──\n");

    if (tokens.anthropic) {
      if (tokens.anthropic.type === "api_key") {
        console.log("  Anthropic: API key (saved)");
      } else {
        try {
          await ensureAnthropicToken();
          console.log("  Anthropic: OAuth (valid)");
        } catch {
          console.log("  Anthropic: OAuth (expired - will need re-auth)");
          tokens.anthropic = null;
        }
      }
    } else {
      console.log("  Anthropic: not configured");
    }

    if (tokens.google) {
      try {
        await ensureGoogleToken();
        const { projectId } = parseGoogleRefresh(tokens.google.refresh);
        console.log(`  Google:    OAuth (valid, project: ${projectId})`);
      } catch {
        console.log("  Google:    OAuth (expired - will need re-auth)");
        tokens.google = null;
      }
    } else {
      console.log("  Google:    not configured");
    }

    if (tokens.openai) {
      try {
        await ensureOpenAIToken();
        const accountId = getOpenAIAccountId();
        console.log(`  OpenAI:    OAuth (valid${accountId ? `, account: ${accountId.slice(0, 8)}...` : ""})`);
      } catch {
        console.log("  OpenAI:    OAuth (expired - will need re-auth)");
        tokens.openai = null;
      }
    } else {
      console.log("  OpenAI:    not configured");
    }

    saveTokens();

    // Ask if user wants to add more providers
    const unconfigured = [];
    if (!tokens.anthropic) unconfigured.push("Anthropic");
    if (!tokens.google) unconfigured.push("Google");
    if (!tokens.openai) unconfigured.push("OpenAI");

    if (unconfigured.length > 0) {
      console.log(`\nUnconfigured providers: ${unconfigured.join(", ")}`);
      const addMore = await prompt("Add another provider? [y/N]: ");
      if (addMore.toLowerCase() === "y") {
        await interactiveAuth();
      }
    }
  }
}
