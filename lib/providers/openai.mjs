// ═════════════════════════════════════════════════════════════════════════════
// OPENAI CODEX - OAuth & Proxy
// ═════════════════════════════════════════════════════════════════════════════

import { generatePKCE } from "@openauthjs/openauth/pkce";
import { randomBytes } from "crypto";
import {
  OPENAI_CLIENT_ID,
  OPENAI_AUTHORIZE_URL,
  OPENAI_TOKEN_URL,
  OPENAI_REDIRECT_URI,
  OPENAI_SCOPE,
  CODEX_BASE_URL,
} from "../constants.mjs";
import { tokens, saveTokens } from "../tokens.mjs";
import { decodeJWT } from "../models.mjs";
import { openaiChatToCodexResponses } from "../transforms.mjs";

export async function openaiAuthorize() {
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

export async function openaiExchange(code, verifier) {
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

export function getOpenAIAccountId() {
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

export async function openaiRefresh() {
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

export async function ensureOpenAIToken() {
  const auth = tokens.openai;
  if (!auth) throw new Error("Not authenticated with OpenAI");
  if (!auth.access || auth.expires < Date.now() + 60_000) {
    await openaiRefresh();
  }
}

export function buildCodexHeaders() {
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

export async function proxyToCodex(chatBody, streaming = false) {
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
