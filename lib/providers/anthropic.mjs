// ═════════════════════════════════════════════════════════════════════════════
// ANTHROPIC - OAuth & Proxy
// ═════════════════════════════════════════════════════════════════════════════

import { generatePKCE } from "@openauthjs/openauth/pkce";
import {
  ANTHROPIC_CLIENT_ID,
  ANTHROPIC_API,
  ANTHROPIC_TOKEN_ENDPOINT,
  ANTHROPIC_REDIRECT_URI,
} from "../constants.mjs";
import { tokens, saveTokens } from "../tokens.mjs";
import { transformAnthropicRequestBody, stripToolPrefix } from "../transforms.mjs";

export async function anthropicAuthorize(mode) {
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

export async function anthropicExchange(code, verifier) {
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

export async function anthropicRefresh() {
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

export async function ensureAnthropicToken() {
  const auth = tokens.anthropic;
  if (!auth) throw new Error("Not authenticated with Anthropic");
  if (auth.type === "api_key") return; // API key doesn't expire
  if (!auth.access || auth.expires < Date.now() + 60_000) {
    await anthropicRefresh();
  }
}

export function buildAnthropicHeaders() {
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

export async function proxyToAnthropic(body, extraHeaders = {}) {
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
