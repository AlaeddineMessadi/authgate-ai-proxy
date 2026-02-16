#!/usr/bin/env bun

import { generatePKCE } from "@openauthjs/openauth/pkce";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { createInterface } from "readline";
import { randomBytes } from "crypto";

// ═════════════════════════════════════════════════════════════════════════════
// CONFIG
// ═════════════════════════════════════════════════════════════════════════════

const PORT = parseInt(process.env.PORT || "4000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const CONFIG_DIR = join(homedir(), ".config", "claude-proxy");
const TOKEN_FILE = join(CONFIG_DIR, "tokens.json");
const TOOL_PREFIX = "mcp_";

// ── Anthropic ────────────────────────────────────────────────────────────────

const ANTHROPIC_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const ANTHROPIC_API = "https://api.anthropic.com";
const ANTHROPIC_TOKEN_ENDPOINT = "https://console.anthropic.com/v1/oauth/token";
const ANTHROPIC_REDIRECT_URI = "https://console.anthropic.com/oauth/code/callback";

// ── Google Antigravity ───────────────────────────────────────────────────────

const GOOGLE_CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const GOOGLE_CLIENT_SECRET = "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";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_REDIRECT_URI = "http://localhost:51121/oauth-callback";
const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
];
const GOOGLE_ENDPOINT_DAILY = "https://daily-cloudcode-pa.sandbox.googleapis.com";
const GOOGLE_ENDPOINT_PROD = "https://cloudcode-pa.googleapis.com";
const GOOGLE_ENDPOINT_AUTOPUSH = "https://autopush-cloudcode-pa.sandbox.googleapis.com";
const GOOGLE_DEFAULT_PROJECT_ID = "rising-fact-p41fc";

// ── OpenAI Codex ─────────────────────────────────────────────────────────────

const OPENAI_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const OPENAI_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";
const OPENAI_REDIRECT_URI = "http://localhost:1455/auth/callback";
const OPENAI_SCOPE = "openid profile email offline_access";
const CODEX_BASE_URL = "https://chatgpt.com/backend-api";

// ═════════════════════════════════════════════════════════════════════════════
// TOKEN PERSISTENCE (multi-provider)
// ═════════════════════════════════════════════════════════════════════════════

// tokens = { anthropic: {...}, google: {...}, openai: {...} }
let tokens = {};

function loadTokens() {
  try {
    if (existsSync(TOKEN_FILE)) {
      const data = JSON.parse(readFileSync(TOKEN_FILE, "utf-8"));
      // Migrate old single-provider format
      if (data.access || data.refresh || data.type === "api_key") {
        return { anthropic: data };
      }
      return data;
    }
  } catch {
    // corrupted
  }
  return {};
}

function saveTokens() {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
}

tokens = loadTokens();

// ═════════════════════════════════════════════════════════════════════════════
// PROVIDER DETECTION
// ═════════════════════════════════════════════════════════════════════════════

function detectProvider(model) {
  if (!model) return "anthropic";
  const m = model.toLowerCase();
  // Google Antigravity models
  if (m.startsWith("antigravity-") || m.startsWith("gemini-")) return "google";
  // OpenAI Codex / GPT models
  if (m.startsWith("gpt-") || m.includes("codex") || m.startsWith("openai/")) return "openai";
  // Default to Anthropic
  return "anthropic";
}

// ═════════════════════════════════════════════════════════════════════════════
// ANTHROPIC - OAuth & Proxy
// ═════════════════════════════════════════════════════════════════════════════

async function anthropicAuthorize(mode) {
  const pkce = await generatePKCE();
  const base = mode === "console" ? "https://console.anthropic.com" : "https://claude.ai";
  const url = new URL(`${base}/oauth/authorize`);
  url.searchParams.set("code", "true");
  url.searchParams.set("client_id", ANTHROPIC_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", ANTHROPIC_REDIRECT_URI);
  url.searchParams.set("scope", "org:create_api_key user:profile user:inference");
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", pkce.verifier);
  return { url: url.toString(), verifier: pkce.verifier };
}

async function anthropicExchange(code, verifier) {
  const splits = code.split("#");
  const result = await fetch(ANTHROPIC_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: splits[0],
      state: splits[1],
      grant_type: "authorization_code",
      client_id: ANTHROPIC_CLIENT_ID,
      redirect_uri: ANTHROPIC_REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  if (!result.ok) return null;
  const json = await result.json();
  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
  };
}

async function anthropicRefresh() {
  const auth = tokens.anthropic;
  if (!auth?.refresh) throw new Error("No Anthropic refresh token");
  const response = await fetch(ANTHROPIC_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: auth.refresh,
      client_id: ANTHROPIC_CLIENT_ID,
    }),
  });
  if (!response.ok) throw new Error(`Anthropic token refresh failed: ${response.status}`);
  const json = await response.json();
  auth.access = json.access_token;
  auth.refresh = json.refresh_token;
  auth.expires = Date.now() + json.expires_in * 1000;
  saveTokens();
}

async function ensureAnthropicToken() {
  const auth = tokens.anthropic;
  if (!auth) throw new Error("Not authenticated with Anthropic");
  if (auth.type === "api_key") return; // API key doesn't expire
  if (!auth.access || auth.expires < Date.now() + 60_000) {
    await anthropicRefresh();
  }
}

function buildAnthropicHeaders() {
  const auth = tokens.anthropic;
  const headers = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "oauth-2025-04-20,interleaved-thinking-2025-05-14",
    "user-agent": "claude-cli/2.1.2 (external, cli)",
  };
  if (auth.type === "api_key") {
    headers["x-api-key"] = auth.key;
  } else {
    headers["authorization"] = `Bearer ${auth.access}`;
  }
  return headers;
}

function transformAnthropicRequestBody(body) {
  if (!body) return body;
  try {
    const parsed = JSON.parse(body);

    // Sanitize system prompt
    if (parsed.system && Array.isArray(parsed.system)) {
      parsed.system = parsed.system.map((item) => {
        if (item.type === "text" && item.text) {
          return {
            ...item,
            text: item.text
              .replace(/OpenCode/g, "Claude Code")
              .replace(/(?<!\/)opencode/gi, "Claude"),
          };
        }
        return item;
      });
    }

    // Add prefix to tool definitions
    if (parsed.tools && Array.isArray(parsed.tools)) {
      parsed.tools = parsed.tools.map((tool) => ({
        ...tool,
        name: tool.name ? `${TOOL_PREFIX}${tool.name}` : tool.name,
      }));
    }

    // Add prefix to tool_use blocks in messages
    if (parsed.messages && Array.isArray(parsed.messages)) {
      parsed.messages = parsed.messages.map((msg) => {
        if (msg.content && Array.isArray(msg.content)) {
          msg.content = msg.content.map((block) => {
            if (block.type === "tool_use" && block.name) {
              return { ...block, name: `${TOOL_PREFIX}${block.name}` };
            }
            return block;
          });
        }
        return msg;
      });
    }

    return JSON.stringify(parsed);
  } catch {
    return body;
  }
}

function stripToolPrefix(text) {
  return text.replace(/"name"\s*:\s*"mcp_([^"]+)"/g, '"name": "$1"');
}

async function proxyToAnthropic(body, extraHeaders = {}) {
  await ensureAnthropicToken();

  const transformedBody = transformAnthropicRequestBody(body);
  const headers = { ...buildAnthropicHeaders(), ...extraHeaders };

  const upstreamUrl = new URL(`${ANTHROPIC_API}/v1/messages`);
  upstreamUrl.searchParams.set("beta", "true");

  const upstream = await fetch(upstreamUrl.toString(), {
    method: "POST",
    headers,
    body: transformedBody,
  });

  // Stream response, stripping tool prefix
  if (upstream.body) {
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        let text = decoder.decode(value, { stream: true });
        text = stripToolPrefix(text);
        controller.enqueue(encoder.encode(text));
      },
    });

    return new Response(stream, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: upstream.headers,
    });
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: upstream.headers,
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// GOOGLE ANTIGRAVITY - OAuth & Proxy
// ═════════════════════════════════════════════════════════════════════════════

async function googleAuthorize() {
  const pkce = await generatePKCE();
  const statePayload = Buffer.from(
    JSON.stringify({ verifier: pkce.verifier, projectId: "" }),
    "utf8"
  ).toString("base64url");

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", GOOGLE_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", GOOGLE_REDIRECT_URI);
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", statePayload);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");

  return { url: url.toString(), verifier: pkce.verifier };
}

async function googleFetchProjectID(accessToken) {
  const endpoints = [GOOGLE_ENDPOINT_PROD, GOOGLE_ENDPOINT_DAILY, GOOGLE_ENDPOINT_AUTOPUSH];
  for (const baseEndpoint of endpoints) {
    try {
      const response = await fetch(`${baseEndpoint}/v1internal:loadCodeAssist`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "User-Agent": "google-api-nodejs-client/9.15.1",
          "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
          "Client-Metadata": '{"ideType":"IDE_UNSPECIFIED","platform":"PLATFORM_UNSPECIFIED","pluginType":"GEMINI"}',
        },
        body: JSON.stringify({
          metadata: {
            ideType: "IDE_UNSPECIFIED",
            platform: "PLATFORM_UNSPECIFIED",
            pluginType: "GEMINI",
          },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (typeof data.cloudaicompanionProject === "string" && data.cloudaicompanionProject) {
        return data.cloudaicompanionProject;
      }
      if (data.cloudaicompanionProject?.id) {
        return data.cloudaicompanionProject.id;
      }
    } catch {
      continue;
    }
  }
  return "";
}

async function googleExchange(code, verifier) {
  const startTime = Date.now();
  const tokenResponse = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: GOOGLE_REDIRECT_URI,
      code_verifier: verifier,
    }),
  });

  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text();
    console.error("Google token exchange failed:", errorText);
    return null;
  }

  const json = await tokenResponse.json();
  if (!json.refresh_token) {
    console.error("Google token response missing refresh_token");
    return null;
  }

  // Fetch project ID
  const projectId = await googleFetchProjectID(json.access_token);
  console.log(`  Google project ID: ${projectId || "(using default)"}`);

  // Get user email
  let email = "";
  try {
    const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v1/userinfo?alt=json", {
      headers: { Authorization: `Bearer ${json.access_token}` },
    });
    if (userInfoRes.ok) {
      const userInfo = await userInfoRes.json();
      email = userInfo.email || "";
    }
  } catch {}

  // Store refresh as pipe-delimited: refreshToken|projectId
  const storedRefresh = `${json.refresh_token}|${projectId || ""}`;
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;

  return {
    access: json.access_token,
    refresh: storedRefresh,
    expires: startTime + expiresIn * 1000,
    email,
    projectId: projectId || GOOGLE_DEFAULT_PROJECT_ID,
  };
}

function parseGoogleRefresh(refresh) {
  const [refreshToken = "", projectId = ""] = (refresh || "").split("|");
  return { refreshToken, projectId: projectId || GOOGLE_DEFAULT_PROJECT_ID };
}

async function googleRefresh() {
  const auth = tokens.google;
  if (!auth?.refresh) throw new Error("No Google refresh token");
  const { refreshToken, projectId } = parseGoogleRefresh(auth.refresh);

  const startTime = Date.now();
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  if (!response.ok) throw new Error(`Google token refresh failed: ${response.status}`);
  const json = await response.json();
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;

  auth.access = json.access_token;
  // Google refresh tokens don't rotate on refresh (usually)
  if (json.refresh_token) {
    auth.refresh = `${json.refresh_token}|${projectId}`;
  }
  auth.expires = startTime + expiresIn * 1000;
  saveTokens();
}

async function ensureGoogleToken() {
  const auth = tokens.google;
  if (!auth) throw new Error("Not authenticated with Google");
  if (!auth.access || auth.expires < Date.now() + 60_000) {
    await googleRefresh();
  }
}

function getGoogleProjectId() {
  const auth = tokens.google;
  if (!auth?.refresh) return GOOGLE_DEFAULT_PROJECT_ID;
  const { projectId } = parseGoogleRefresh(auth.refresh);
  return projectId;
}

function buildGoogleHeaders() {
  const auth = tokens.google;
  // Use Gemini CLI header style — the Antigravity UA triggers "no longer supported"
  // deprecation responses on all endpoints as of Feb 2026.
  return {
    Authorization: `Bearer ${auth.access}`,
    "Content-Type": "application/json",
    "User-Agent": "google-api-nodejs-client/9.15.1",
    "X-Goog-Api-Client": "gl-node/22.17.0",
    "Client-Metadata": "ideType=IDE_UNSPECIFIED,platform=PLATFORM_UNSPECIFIED,pluginType=GEMINI",
  };
}

/**
 * Resolve an Antigravity model name to the actual Gemini API model name.
 * e.g., "antigravity-gemini-3-pro" → "gemini-3-pro"
 *       "antigravity-claude-sonnet-4-5" → "claude-sonnet-4-5"
 */
function resolveGoogleModel(model) {
  let m = model || "gemini-2.5-pro";
  // Strip provider prefix
  if (m.startsWith("antigravity-")) m = m.slice("antigravity-".length);
  return m;
}

/**
 * Convert OpenAI-style chat messages to Gemini API format.
 */
function openaiToGemini(messages, model) {
  const systemParts = [];
  const contents = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      systemParts.push({ text: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content) });
    } else {
      const role = msg.role === "assistant" ? "model" : "user";
      const text = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);
      contents.push({ role, parts: [{ text }] });
    }
  }

  const body = { contents };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }

  return body;
}

/**
 * Convert Gemini response to OpenAI chat completion format.
 */
function geminiToOpenaiResponse(geminiRes, model) {
  let content = "";
  if (geminiRes.candidates?.[0]?.content?.parts) {
    content = geminiRes.candidates[0].content.parts
      .filter((p) => p.text)
      .map((p) => p.text)
      .join("");
  }

  const usageMetadata = geminiRes.usageMetadata || {};

  return {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content },
      finish_reason: geminiRes.candidates?.[0]?.finishReason === "MAX_TOKENS" ? "length" : "stop",
    }],
    usage: {
      prompt_tokens: usageMetadata.promptTokenCount || 0,
      completion_tokens: usageMetadata.candidatesTokenCount || 0,
      total_tokens: usageMetadata.totalTokenCount || 0,
    },
  };
}

/**
 * Proxy to the Google Gemini/Antigravity API.
 * Uses v1internal endpoints with the Antigravity wrapper format.
 */
async function proxyToGoogle(body, streaming = false) {
  await ensureGoogleToken();

  const parsed = JSON.parse(body);
  const model = resolveGoogleModel(parsed.model);
  const projectId = getGoogleProjectId();

  // Build Antigravity-wrapped request
  const action = streaming ? "streamGenerateContent" : "generateContent";

  // Convert body to Gemini format if it's in OpenAI/Anthropic format
  let geminiBody;
  if (parsed.messages) {
    // OpenAI chat format → Gemini
    geminiBody = openaiToGemini(parsed.messages, model);
  } else if (parsed.contents) {
    // Already Gemini format
    geminiBody = parsed;
  } else {
    // Anthropic format messages → Gemini
    geminiBody = openaiToGemini(
      (parsed.messages || []).map((m) => ({
        role: m.role,
        content: Array.isArray(m.content)
          ? m.content.map((c) => c.text || "").join("")
          : m.content,
      })),
      model,
    );
  }

  // Wrap in Antigravity project format
  const wrappedBody = {
    model,
    project: projectId,
    request: {
      ...geminiBody,
      generationConfig: {
        ...(geminiBody.generationConfig || {}),
        ...(parsed.max_tokens ? { maxOutputTokens: parsed.max_tokens } : {}),
        ...(parsed.temperature != null ? { temperature: parsed.temperature } : {}),
        ...(parsed.top_p != null ? { topP: parsed.top_p } : {}),
      },
    },
  };

  // Try endpoints in order with fallback.
  // Prod first — Gemini CLI headers work best here. Daily/autopush sandbox endpoints
  // return deprecation messages with the Antigravity UA (and may do so with any UA).
  const endpoints = [GOOGLE_ENDPOINT_PROD, GOOGLE_ENDPOINT_DAILY, GOOGLE_ENDPOINT_AUTOPUSH];
  const bodyStr = JSON.stringify(wrappedBody);
  const DEPRECATION_MARKER = "no longer supported";

  let upstream;
  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i];
    const url = `${ep}/v1internal:${action}${streaming ? "?alt=sse" : ""}`;
    upstream = await fetch(url, {
      method: "POST",
      headers: buildGoogleHeaders(),
      body: bodyStr,
    });

    // Non-OK status: retry on 404/503/403, otherwise stop
    if (!upstream.ok) {
      if ([403, 404, 503].includes(upstream.status)) continue;
      break;
    }

    // OK status: check for deprecation message disguised as valid response.
    // Some endpoints return 200 OK with a deprecation notice in the body.
    // Use clone() to peek without consuming the original response.
    const cloned = upstream.clone();
    const peekText = await cloned.text();
    if (peekText.toLowerCase().includes(DEPRECATION_MARKER)) {
      console.log(`[google] Endpoint ${ep} returned deprecation message, trying next...`);
      continue;
    }
    break;
  }

  return { upstream, model, streaming };
}

// ═════════════════════════════════════════════════════════════════════════════
// OPENAI CODEX - OAuth & Proxy
// ═════════════════════════════════════════════════════════════════════════════

async function openaiAuthorize() {
  const pkce = await generatePKCE();
  const state = randomBytes(16).toString("hex");

  const url = new URL(OPENAI_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", OPENAI_CLIENT_ID);
  url.searchParams.set("redirect_uri", OPENAI_REDIRECT_URI);
  url.searchParams.set("scope", OPENAI_SCOPE);
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", "codex_cli_rs");

  return { url: url.toString(), verifier: pkce.verifier, state };
}

async function openaiExchange(code, verifier) {
  const res = await fetch(OPENAI_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: OPENAI_CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: OPENAI_REDIRECT_URI,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("OpenAI token exchange failed:", res.status, text);
    return null;
  }

  const json = await res.json();
  if (!json.access_token || !json.refresh_token || typeof json.expires_in !== "number") {
    console.error("OpenAI token response missing fields:", json);
    return null;
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
  };
}

function decodeJWT(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const decoded = Buffer.from(parts[1], "base64").toString("utf-8");
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

function getOpenAIAccountId() {
  const auth = tokens.openai;
  if (!auth?.access) return "";
  const payload = decodeJWT(auth.access);
  if (!payload) return "";
  // Account ID is in the custom claim
  const authClaim = payload["https://api.openai.com/auth"];
  if (authClaim && typeof authClaim === "object") {
    return authClaim.account_id || authClaim.organization_id || "";
  }
  return "";
}

async function openaiRefresh() {
  const auth = tokens.openai;
  if (!auth?.refresh) throw new Error("No OpenAI refresh token");

  const response = await fetch(OPENAI_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: auth.refresh,
      client_id: OPENAI_CLIENT_ID,
    }),
  });

  if (!response.ok) throw new Error(`OpenAI token refresh failed: ${response.status}`);
  const json = await response.json();
  if (!json.access_token || !json.refresh_token) {
    throw new Error("OpenAI refresh response missing fields");
  }

  auth.access = json.access_token;
  auth.refresh = json.refresh_token;
  auth.expires = Date.now() + json.expires_in * 1000;
  saveTokens();
}

async function ensureOpenAIToken() {
  const auth = tokens.openai;
  if (!auth) throw new Error("Not authenticated with OpenAI");
  if (!auth.access || auth.expires < Date.now() + 60_000) {
    await openaiRefresh();
  }
}

/**
 * OpenAI Codex model map: config name → API model name.
 */
const CODEX_MODEL_MAP = {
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

function normalizeCodexModel(model) {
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
  if (lower.includes("gpt-5.2")) return "gpt-5.2";
  if (lower.includes("gpt-5.1")) return "gpt-5.1";
  if (lower.includes("gpt-5")) return "gpt-5.1";
  return "gpt-5.1";
}

function buildCodexHeaders() {
  const auth = tokens.openai;
  const accountId = getOpenAIAccountId();
  return {
    Authorization: `Bearer ${auth.access}`,
    "Content-Type": "application/json",
    "chatgpt-account-id": accountId,
    "OpenAI-Beta": "responses=experimental",
    originator: "codex_cli_rs",
    accept: "text/event-stream",
  };
}

/**
 * Convert OpenAI chat/completions messages to Codex Responses API format.
 * The Codex backend uses /codex/responses with the Responses API format.
 */
function openaiChatToCodexResponses(chatBody) {
  const model = normalizeCodexModel(chatBody.model);
  const input = [];

  for (const msg of chatBody.messages || []) {
    const text = typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.map((c) => c.text || "").join("")
        : String(msg.content);

    if (msg.role === "system") {
      input.push({
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text }],
      });
    } else if (msg.role === "user") {
      input.push({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text }],
      });
    } else if (msg.role === "assistant") {
      input.push({
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text }],
      });
    }
  }

  // Extract system/developer messages as instructions (Codex Responses API requires this)
  let instructions = "";
  const filteredInput = [];
  for (const item of input) {
    if (item.role === "developer" || item.role === "system") {
      const text = item.content?.map(c => c.text || "").join("") || "";
      instructions += (instructions ? "\n" : "") + text;
    } else {
      filteredInput.push(item);
    }
  }
  // Codex API requires non-empty instructions
  if (!instructions) instructions = "You are a helpful assistant.";

  return {
    model,
    input: filteredInput,
    instructions,
    store: false,
    stream: true,
    reasoning: { effort: "medium", summary: "auto" },
    include: ["reasoning.encrypted_content"],
  };
}

/**
 * Parse the Codex SSE stream to extract the final response for non-streaming callers.
 */
function parseCodexSseForFinalResponse(sseText) {
  const lines = sseText.split("\n");
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    try {
      const data = JSON.parse(line.slice(6));
      if (data.type === "response.done" || data.type === "response.completed") {
        return data.response;
      }
    } catch {}
  }
  return null;
}

/**
 * Convert a Codex Responses API response to OpenAI chat completion format.
 */
function codexResponseToOpenaiChat(codexRes, model) {
  let content = "";
  if (codexRes.output) {
    for (const item of codexRes.output) {
      if (item.type === "message" && item.content) {
        for (const block of item.content) {
          if (block.type === "output_text") content += block.text || "";
        }
      }
    }
  }

  return {
    id: codexRes.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content },
      finish_reason: codexRes.status === "completed" ? "stop" : "stop",
    }],
    usage: {
      prompt_tokens: codexRes.usage?.input_tokens || 0,
      completion_tokens: codexRes.usage?.output_tokens || 0,
      total_tokens: (codexRes.usage?.input_tokens || 0) + (codexRes.usage?.output_tokens || 0),
    },
  };
}

/**
 * Transform Codex SSE stream to OpenAI chat completion SSE format.
 */
function transformCodexStreamToOpenAI(codexStream, model) {
  const reader = codexStream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const sentId = `chatcmpl-${Date.now()}`;

  return new ReadableStream({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (!data || data === "[DONE]") continue;

            try {
              const event = JSON.parse(data);

              // Extract text deltas from response.output_text.delta events
              if (event.type === "response.output_text.delta" && event.delta) {
                const sseChunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: { content: event.delta }, finish_reason: null }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`));
              } else if (event.type === "response.done" || event.type === "response.completed") {
                const sseChunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`));
              }
            } catch {}
          }
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });
}

async function proxyToCodex(chatBody, streaming = false) {
  await ensureOpenAIToken();

  const codexBody = openaiChatToCodexResponses(chatBody);
  const model = codexBody.model;
  const url = `${CODEX_BASE_URL}/codex/responses`;

  const upstream = await fetch(url, {
    method: "POST",
    headers: buildCodexHeaders(),
    body: JSON.stringify(codexBody),
  });

  return { upstream, model, streaming };
}

// ═════════════════════════════════════════════════════════════════════════════
// OPENAI ↔ ANTHROPIC FORMAT TRANSLATION (existing, for Anthropic provider)
// ═════════════════════════════════════════════════════════════════════════════

function openaiToAnthropic(openaiBody) {
  const system = [];
  const messages = [];

  for (const msg of openaiBody.messages || []) {
    if (msg.role === "system") {
      system.push({ type: "text", text: msg.content });
    } else if (msg.role === "user") {
      messages.push({
        role: "user",
        content: typeof msg.content === "string"
          ? [{ type: "text", text: msg.content }]
          : msg.content,
      });
    } else if (msg.role === "assistant") {
      messages.push({
        role: "assistant",
        content: typeof msg.content === "string"
          ? [{ type: "text", text: msg.content }]
          : msg.content,
      });
    }
  }

  let model = openaiBody.model || "claude-sonnet-4-20250514";
  const modelMap = {
    "gpt-4": "claude-sonnet-4-20250514",
    "gpt-4o": "claude-sonnet-4-20250514",
    "gpt-4-turbo": "claude-sonnet-4-20250514",
    "gpt-3.5-turbo": "claude-3-5-haiku-20241022",
    "gpt-4o-mini": "claude-3-5-haiku-20241022",
  };
  if (modelMap[model]) model = modelMap[model];

  const anthropicBody = {
    model,
    max_tokens: openaiBody.max_tokens || openaiBody.max_completion_tokens || 8192,
    messages,
    stream: openaiBody.stream ?? false,
  };

  if (system.length > 0) anthropicBody.system = system;
  if (openaiBody.temperature != null) anthropicBody.temperature = openaiBody.temperature;
  if (openaiBody.top_p != null) anthropicBody.top_p = openaiBody.top_p;
  if (openaiBody.stop) anthropicBody.stop_sequences = openaiBody.stop;

  return anthropicBody;
}

function anthropicToOpenaiResponse(anthropicRes, model) {
  const content = (anthropicRes.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  return {
    id: anthropicRes.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content },
      finish_reason: anthropicRes.stop_reason === "end_turn" ? "stop"
        : anthropicRes.stop_reason === "max_tokens" ? "length" : "stop",
    }],
    usage: {
      prompt_tokens: anthropicRes.usage?.input_tokens || 0,
      completion_tokens: anthropicRes.usage?.output_tokens || 0,
      total_tokens: (anthropicRes.usage?.input_tokens || 0) + (anthropicRes.usage?.output_tokens || 0),
    },
  };
}

function transformAnthropicStreamToOpenAI(anthropicStream, model) {
  const reader = anthropicStream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const sentId = `chatcmpl-${Date.now()}`;

  return new ReadableStream({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (!data || data === "[DONE]") continue;

            try {
              const event = JSON.parse(data);
              if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
                const chunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: { content: event.delta.text }, finish_reason: null }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              } else if (event.type === "message_stop") {
                const chunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              }
            } catch {}
          }
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });
}

/**
 * Transform Google Gemini SSE stream to OpenAI chat completion SSE format.
 */
function transformGeminiStreamToOpenAI(geminiStream, model) {
  const reader = geminiStream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const sentId = `chatcmpl-${Date.now()}`;

  return new ReadableStream({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (!data || data === "[DONE]") continue;

            try {
              const raw = JSON.parse(data);
              // Antigravity wraps the Gemini response in a "response" field
              const event = raw.response || raw;
              // Gemini SSE sends chunks with candidates[0].content.parts[0].text
              if (event.candidates?.[0]?.content?.parts) {
                const text = event.candidates[0].content.parts
                  .filter((p) => p.text && !p.thought && !p.thoughtSignature)
                  .map((p) => p.text)
                  .join("");
                if (text) {
                  const sseChunk = {
                    id: sentId,
                    object: "chat.completion.chunk",
                    created: Math.floor(Date.now() / 1000),
                    model,
                    choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
                  };
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`));
                }
              }
              // Check for finish
              if (event.candidates?.[0]?.finishReason) {
                const sseChunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`));
              }
            } catch {}
          }
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// MODELS LIST
// ═════════════════════════════════════════════════════════════════════════════

const ALL_MODELS = [
  // Anthropic
  { id: "claude-opus-4-6", owned_by: "anthropic" },
  { id: "claude-opus-4-20250514", owned_by: "anthropic" },
  { id: "claude-sonnet-4-20250514", owned_by: "anthropic" },
  { id: "claude-sonnet-4-5-20250514", owned_by: "anthropic" },
  { id: "claude-3-5-haiku-20241022", owned_by: "anthropic" },
  { id: "claude-3-5-sonnet-20241022", owned_by: "anthropic" },
  // Google Antigravity
  { id: "antigravity-gemini-3-pro", owned_by: "google" },
  { id: "antigravity-gemini-3-flash", owned_by: "google" },
  { id: "antigravity-gemini-2.5-pro", owned_by: "google" },
  { id: "antigravity-gemini-2.5-flash", owned_by: "google" },
  { id: "antigravity-claude-sonnet-4-5", owned_by: "google" },
  { id: "antigravity-claude-opus-4-5-thinking", owned_by: "google" },
  // OpenAI Codex
  { id: "gpt-5.2", owned_by: "openai" },
  { id: "gpt-5.2-codex", owned_by: "openai" },
  { id: "gpt-5.1-codex", owned_by: "openai" },
  { id: "gpt-5.1-codex-max", owned_by: "openai" },
  { id: "gpt-5.1-codex-mini", owned_by: "openai" },
  { id: "gpt-5.1", owned_by: "openai" },
];

// ═════════════════════════════════════════════════════════════════════════════
// HTTP SERVER
// ═════════════════════════════════════════════════════════════════════════════

async function handleRequest(req) {
  const url = new URL(req.url);
  const method = req.method;

  // ── Health check ─────────────────────────────────────────────────────────
  if (url.pathname === "/" && method === "GET") {
    return Response.json({
      status: "ok",
      providers: {
        anthropic: !!tokens.anthropic,
        google: !!tokens.google,
        openai: !!tokens.openai,
      },
      endpoints: {
        anthropic_native: "POST /v1/messages",
        openai_compat: "POST /v1/chat/completions",
        models: "GET /v1/models",
      },
    });
  }

  // ── List models ──────────────────────────────────────────────────────────
  if (url.pathname === "/v1/models" && method === "GET") {
    return Response.json({
      object: "list",
      data: ALL_MODELS.map((m) => ({
        id: m.id,
        object: "model",
        created: 1700000000,
        owned_by: m.owned_by,
      })),
    });
  }

  // ── Anthropic native: POST /v1/messages ──────────────────────────────────
  if (url.pathname === "/v1/messages" && method === "POST") {
    try {
      await ensureAnthropicToken();
    } catch (e) {
      return Response.json({ error: e.message }, { status: 401 });
    }

    const body = await req.text();

    // Merge any incoming anthropic-beta headers
    const incomingBeta = req.headers.get("anthropic-beta") || "";
    const incomingBetas = incomingBeta.split(",").map((b) => b.trim()).filter(Boolean);
    const requiredBetas = ["oauth-2025-04-20", "interleaved-thinking-2025-05-14"];
    const mergedBetas = [...new Set([...requiredBetas, ...incomingBetas])].join(",");

    const extraHeaders = { "anthropic-beta": mergedBetas };
    const anthropicVersion = req.headers.get("anthropic-version");
    if (anthropicVersion) extraHeaders["anthropic-version"] = anthropicVersion;

    return proxyToAnthropic(body, extraHeaders);
  }

  // ── OpenAI-compatible: POST /v1/chat/completions ─────────────────────────
  if (url.pathname === "/v1/chat/completions" && method === "POST") {
    const openaiBody = await req.json();
    const provider = detectProvider(openaiBody.model);
    const isStreaming = openaiBody.stream ?? false;

    // ── Route to Google ────────────────────────────────────────────────────
    if (provider === "google") {
      try {
        const { upstream, model, streaming } = await proxyToGoogle(
          JSON.stringify(openaiBody),
          isStreaming,
        );

        if (!upstream.ok) {
          const errText = await upstream.text();
          return Response.json(
            { error: { message: `Google API error: ${upstream.status} ${errText}`, type: "upstream_error", code: upstream.status } },
            { status: upstream.status },
          );
        }

        if (isStreaming && upstream.body) {
          const openaiStream = transformGeminiStreamToOpenAI(upstream.body, model);
          return new Response(openaiStream, {
            status: 200,
            headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
          });
        }

        // Non-streaming — Antigravity wraps Gemini response in a "response" field
        const rawRes = await upstream.json();
        const geminiRes = rawRes.response || rawRes;
        return Response.json(geminiToOpenaiResponse(geminiRes, model));
      } catch (e) {
        return Response.json({ error: { message: e.message, type: "proxy_error" } }, { status: 500 });
      }
    }

    // ── Route to OpenAI Codex ──────────────────────────────────────────────
    if (provider === "openai") {
      try {
        const { upstream, model } = await proxyToCodex(openaiBody, isStreaming);

        if (!upstream.ok) {
          const errText = await upstream.text();
          return Response.json(
            { error: { message: `OpenAI API error: ${upstream.status} ${errText}`, type: "upstream_error", code: upstream.status } },
            { status: upstream.status },
          );
        }

        if (isStreaming && upstream.body) {
          const openaiStream = transformCodexStreamToOpenAI(upstream.body, model);
          return new Response(openaiStream, {
            status: 200,
            headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
          });
        }

        // Non-streaming: Codex always streams, so consume SSE and extract final response
        const sseText = await upstream.text();
        const codexRes = parseCodexSseForFinalResponse(sseText);
        if (!codexRes) {
          return Response.json({ error: { message: "Failed to parse Codex response", type: "proxy_error" } }, { status: 502 });
        }
        return Response.json(codexResponseToOpenaiChat(codexRes, model));
      } catch (e) {
        return Response.json({ error: { message: e.message, type: "proxy_error" } }, { status: 500 });
      }
    }

    // ── Route to Anthropic (default) ───────────────────────────────────────
    try {
      await ensureAnthropicToken();
    } catch (e) {
      return Response.json({ error: e.message }, { status: 401 });
    }

    const anthropicBody = openaiToAnthropic(openaiBody);
    const transformedBody = transformAnthropicRequestBody(JSON.stringify(anthropicBody));

    const upstreamUrl = new URL(`${ANTHROPIC_API}/v1/messages`);
    upstreamUrl.searchParams.set("beta", "true");

    const upstream = await fetch(upstreamUrl.toString(), {
      method: "POST",
      headers: buildAnthropicHeaders(),
      body: transformedBody,
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      return Response.json(
        { error: { message: `Anthropic API error: ${upstream.status} ${errText}`, type: "upstream_error", code: upstream.status } },
        { status: upstream.status },
      );
    }

    if (isStreaming && upstream.body) {
      const openaiStream = transformAnthropicStreamToOpenAI(upstream.body, anthropicBody.model);
      return new Response(openaiStream, {
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
      });
    }

    const anthropicRes = await upstream.json();
    return Response.json(anthropicToOpenaiResponse(anthropicRes, anthropicBody.model));
  }

  // ── Google OAuth callback ────────────────────────────────────────────────
  if (url.pathname === "/oauth-callback" && method === "GET") {
    const code = url.searchParams.get("code");
    if (code) {
      googleOAuthResolve?.(code);
      return new Response("<html><body><h1>Authentication successful!</h1><p>You can close this tab.</p></body></html>", {
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("Missing code parameter", { status: 400 });
  }

  // ── OpenAI OAuth callback ────────────────────────────────────────────────
  if (url.pathname === "/auth/callback" && method === "GET") {
    const code = url.searchParams.get("code");
    if (code) {
      openaiOAuthResolve?.(code);
      return new Response("<html><body><h1>Authentication successful!</h1><p>You can close this tab.</p></body></html>", {
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("Missing code parameter", { status: 400 });
  }

  return Response.json({ error: "Not found" }, { status: 404 });
}

// ═════════════════════════════════════════════════════════════════════════════
// OAUTH CALLBACK SERVERS (for Google & OpenAI)
// ═════════════════════════════════════════════════════════════════════════════

let googleOAuthResolve = null;
let openaiOAuthResolve = null;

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
      googleOAuthResolve = resolve;
    } else {
      openaiOAuthResolve = resolve;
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
    googleOAuthResolve = null;
    openaiOAuthResolve = null;
  }

  return { promise, cleanup };
}

// ═════════════════════════════════════════════════════════════════════════════
// INTERACTIVE CLI AUTH
// ═════════════════════════════════════════════════════════════════════════════

let rl = null;

function getRL() {
  if (!rl) rl = createInterface({ input: process.stdin, output: process.stdout });
  return rl;
}

function closeRL() {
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

async function interactiveAuth() {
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

// ═════════════════════════════════════════════════════════════════════════════
// MAIN
// ═════════════════════════════════════════════════════════════════════════════

async function main() {
  const args = process.argv.slice(2);
  const skipPrompt = args.includes("--no-prompt") || args.includes("--start") || process.env.PROXY_NO_PROMPT === "1";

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

// ═════════════════════════════════════════════════════════════════════════════
// EXPORTS FOR TESTING
// ═════════════════════════════════════════════════════════════════════════════

export {
  detectProvider,
  resolveGoogleModel,
  parseGoogleRefresh,
  decodeJWT,
  normalizeCodexModel,
  openaiToGemini,
  geminiToOpenaiResponse,
  openaiToAnthropic,
  anthropicToOpenaiResponse,
  openaiChatToCodexResponses,
  codexResponseToOpenaiChat,
  parseCodexSseForFinalResponse,
  stripToolPrefix,
  transformAnthropicRequestBody,
  CODEX_MODEL_MAP,
  ALL_MODELS,
};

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
