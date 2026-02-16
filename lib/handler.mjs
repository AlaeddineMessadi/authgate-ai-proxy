// ═════════════════════════════════════════════════════════════════════════════
// HTTP REQUEST HANDLER
// ═════════════════════════════════════════════════════════════════════════════

import { ANTHROPIC_API } from "./constants.mjs";
import { tokens } from "./tokens.mjs";
import { detectProvider, ALL_MODELS } from "./models.mjs";
import {
  openaiToAnthropic,
  anthropicToOpenaiResponse,
  transformAnthropicRequestBody,
  geminiToOpenaiResponse,
  transformGeminiStreamToOpenAI,
  transformAnthropicStreamToOpenAI,
  transformCodexStreamToOpenAI,
  parseCodexSseForFinalResponse,
  codexResponseToOpenaiChat,
} from "./transforms.mjs";
import { ensureAnthropicToken, buildAnthropicHeaders, proxyToAnthropic } from "./providers/anthropic.mjs";
import { proxyToGoogle } from "./providers/google.mjs";
import { proxyToCodex } from "./providers/openai.mjs";

// OAuth callback resolvers — set by CLI auth when waiting for browser callbacks
export let googleOAuthResolve = null;
export let openaiOAuthResolve = null;

export function setGoogleOAuthResolve(fn) { googleOAuthResolve = fn; }
export function setOpenaiOAuthResolve(fn) { openaiOAuthResolve = fn; }

export async function handleRequest(req) {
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
