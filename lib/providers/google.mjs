// ═════════════════════════════════════════════════════════════════════════════
// GOOGLE ANTIGRAVITY - OAuth & Proxy
// ═════════════════════════════════════════════════════════════════════════════

import { generatePKCE } from "@openauthjs/openauth/pkce";
import {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_REDIRECT_URI,
  GOOGLE_SCOPES,
  GOOGLE_ENDPOINT_DAILY,
  GOOGLE_ENDPOINT_PROD,
  GOOGLE_ENDPOINT_AUTOPUSH,
  GOOGLE_DEFAULT_PROJECT_ID,
} from "../constants.mjs";
import { tokens, saveTokens } from "../tokens.mjs";
import { resolveGoogleModel, parseGoogleRefresh, isAntigravityModel } from "../models.mjs";
import { openaiToGemini } from "../transforms.mjs";

export async function googleAuthorize() {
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

export async function googleFetchProjectID(accessToken) {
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

export async function googleExchange(code, verifier) {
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

export async function googleRefresh() {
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

export async function ensureGoogleToken() {
  const auth = tokens.google;
  if (!auth) throw new Error("Not authenticated with Google");
  if (!auth.access || auth.expires < Date.now() + 60_000) {
    await googleRefresh();
  }
}

export function getGoogleProjectId() {
  const auth = tokens.google;
  if (!auth?.refresh) return GOOGLE_DEFAULT_PROJECT_ID;
  const { projectId } = parseGoogleRefresh(auth.refresh);
  return projectId;
}

/**
 * Build headers for Gemini CLI path (prod endpoint).
 * Matches opencode-gemini-auth / Gemini CLI header set.
 */
export function buildGeminiCliHeaders() {
  const auth = tokens.google;
  return {
    Authorization: `Bearer ${auth.access}`,
    "Content-Type": "application/json",
    "User-Agent": "google-api-nodejs-client/9.15.1",
    "X-Goog-Api-Client": "gl-node/22.17.0",
    "Client-Metadata": "ideType=IDE_UNSPECIFIED,platform=PLATFORM_UNSPECIFIED,pluginType=GEMINI",
  };
}

/**
 * Build headers for Antigravity path (daily endpoint).
 * Uses Antigravity UA which is required for Gemini 3 and Claude models.
 */
export function buildAntigravityHeaders() {
  const auth = tokens.google;
  return {
    Authorization: `Bearer ${auth.access}`,
    "Content-Type": "application/json",
    "User-Agent": "antigravity/1.15.8 darwin/arm64",
    "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
  };
}

// Keep backward-compatible export name
export const buildGoogleHeaders = buildGeminiCliHeaders;

/**
 * Proxy to the Google Gemini/Antigravity API.
 *
 * Two routing paths:
 * - Antigravity (antigravity-* prefix): daily endpoint + Antigravity UA + extra body fields
 *   Models: gemini-3-*, claude-* via Google
 * - Gemini CLI (bare gemini-* prefix): prod endpoint + CLI headers
 *   Models: gemini-2.x, gemini-3-*-preview
 */
export async function proxyToGoogle(body, streaming = false) {
  await ensureGoogleToken();

  const parsed = JSON.parse(body);
  const requestedModel = parsed.model || "gemini-2.5-pro";
  const useAntigravity = isAntigravityModel(requestedModel);
  const model = resolveGoogleModel(requestedModel);
  const projectId = getGoogleProjectId();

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
    geminiBody = openaiToGemini([], model);
  }

  // Build the request body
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

  // Antigravity path: add extra fields required by the daily endpoint
  if (useAntigravity) {
    wrappedBody.requestType = "agent";
    wrappedBody.userAgent = "antigravity";
    wrappedBody.requestId = `agent-${crypto.randomUUID()}`;
  }

  const bodyStr = JSON.stringify(wrappedBody);

  // Route to the correct endpoint(s)
  let endpoints, headers;
  if (useAntigravity) {
    // Antigravity: daily first (primary), then prod/autopush as fallback
    endpoints = [GOOGLE_ENDPOINT_DAILY, GOOGLE_ENDPOINT_PROD, GOOGLE_ENDPOINT_AUTOPUSH];
    headers = buildAntigravityHeaders();
  } else {
    // Gemini CLI: prod first (primary), then daily as fallback
    endpoints = [GOOGLE_ENDPOINT_PROD, GOOGLE_ENDPOINT_DAILY];
    headers = buildGeminiCliHeaders();
  }

  const DEPRECATION_MARKER = "no longer supported";
  let upstream;

  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i];
    const url = `${ep}/v1internal:${action}${streaming ? "?alt=sse" : ""}`;
    upstream = await fetch(url, {
      method: "POST",
      headers,
      body: bodyStr,
    });

    // Non-OK status: retry on 404/503, otherwise stop
    if (!upstream.ok) {
      if ([404, 503].includes(upstream.status)) continue;
      break;
    }

    // OK status: check for deprecation message disguised as valid response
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
