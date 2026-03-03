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
import { recordUsage, getUsage, resetUsage } from "./usage.mjs";

// ── Rate-limit header forwarding ─────────────────────────────────────────────
// Extract rate-limit and retry headers from an upstream response to forward
// to the client so they know when limits reset.

const RATE_LIMIT_HEADERS = [
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-limit-requests",
  "x-ratelimit-limit-tokens",
  "x-ratelimit-remaining-requests",
  "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  // Anthropic-specific
  "anthropic-ratelimit-requests-limit",
  "anthropic-ratelimit-requests-remaining",
  "anthropic-ratelimit-requests-reset",
  "anthropic-ratelimit-tokens-limit",
  "anthropic-ratelimit-tokens-remaining",
  "anthropic-ratelimit-tokens-reset",
  "anthropic-ratelimit-input-tokens-limit",
  "anthropic-ratelimit-input-tokens-remaining",
  "anthropic-ratelimit-input-tokens-reset",
  "anthropic-ratelimit-output-tokens-limit",
  "anthropic-ratelimit-output-tokens-remaining",
  "anthropic-ratelimit-output-tokens-reset",
];

function extractRateLimitHeaders(upstreamResponse) {
  const headers = { "content-type": "application/json" };
  for (const name of RATE_LIMIT_HEADERS) {
    const val = upstreamResponse.headers.get(name);
    if (val) headers[name] = val;
  }
  return headers;
}

// ── Stream usage sniffers ────────────────────────────────────────────────────
// Wrap a ReadableStream to extract usage data from SSE events as they pass through.

/**
 * Wrap an Anthropic SSE stream to extract usage from message_delta events.
 */
function sniffAnthropicStream(stream, model) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let inputTokens = 0;
  let outputTokens = 0;

  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        recordUsage(model, "anthropic", inputTokens, outputTokens);
        controller.close();
        return;
      }
      const chunk = decoder.decode(value, { stream: true });
      buffer += chunk;
      // Parse lines to find usage events
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const evt = JSON.parse(line.slice(6));
          if (evt.type === "message_start" && evt.message?.usage) {
            inputTokens += evt.message.usage.input_tokens || 0;
            outputTokens += evt.message.usage.output_tokens || 0;
          }
          if (evt.type === "message_delta" && evt.usage) {
            outputTokens += evt.usage.output_tokens || 0;
            inputTokens += evt.usage.input_tokens || 0;
          }
        } catch {}
      }
      controller.enqueue(value);
    },
  });
}

/**
 * Wrap an OpenAI-format SSE stream to extract usage from the final chunk.
 * Works for Anthropic→OpenAI, Gemini→OpenAI, and Codex→OpenAI transformed streams.
 */
function sniffOpenAIStream(stream, model, provider) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let inputTokens = 0;
  let outputTokens = 0;

  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        recordUsage(model, provider, inputTokens, outputTokens);
        controller.close();
        return;
      }
      const chunk = decoder.decode(value, { stream: true });
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const evt = JSON.parse(data);
          if (evt.usage) {
            inputTokens = evt.usage.prompt_tokens || evt.usage.input_tokens || inputTokens;
            outputTokens = evt.usage.completion_tokens || evt.usage.output_tokens || outputTokens;
          }
        } catch {}
      }
      controller.enqueue(value);
    },
  });
}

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

  // ── Token usage stats ────────────────────────────────────────────────────
  if (url.pathname === "/v1/usage" && method === "GET") {
    const since = url.searchParams.get("since") || undefined;
    const model = url.searchParams.get("model") || undefined;
    return Response.json(getUsage({ since, model }));
  }

  if (url.pathname === "/v1/usage" && method === "DELETE") {
    resetUsage();
    return Response.json({ status: "ok", message: "Usage data reset" });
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
    let parsedModel = "unknown";
    try { parsedModel = JSON.parse(body).model || "unknown"; } catch {}
    const isNativeStreaming = body.includes('"stream":true') || body.includes('"stream": true');

    // Merge any incoming anthropic-beta headers
    const incomingBeta = req.headers.get("anthropic-beta") || "";
    const incomingBetas = incomingBeta.split(",").map((b) => b.trim()).filter(Boolean);
    const requiredBetas = ["oauth-2025-04-20", "interleaved-thinking-2025-05-14"];
    const mergedBetas = [...new Set([...requiredBetas, ...incomingBetas])].join(",");

    const extraHeaders = { "anthropic-beta": mergedBetas };
    const anthropicVersion = req.headers.get("anthropic-version");
    if (anthropicVersion) extraHeaders["anthropic-version"] = anthropicVersion;

    const nativeResp = await proxyToAnthropic(body, extraHeaders);

    // Wrap streaming responses with usage sniffer
    if (isNativeStreaming && nativeResp.ok && nativeResp.body) {
      const sniffed = sniffAnthropicStream(nativeResp.body, parsedModel);
      return new Response(sniffed, {
        status: nativeResp.status,
        headers: nativeResp.headers,
      });
    }

    // Non-streaming: clone, parse usage, record, return original
    if (nativeResp.ok) {
      try {
        const cloned = nativeResp.clone();
        const resJson = await cloned.json();
        const inp = resJson.usage?.input_tokens || 0;
        const out = resJson.usage?.output_tokens || 0;
        if (inp || out) recordUsage(parsedModel, "anthropic", inp, out);
      } catch {}
    }
    return nativeResp;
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
          return new Response(
            JSON.stringify({ error: { message: `Google API error: ${upstream.status} ${errText}`, type: "upstream_error", code: upstream.status } }),
            { status: upstream.status, headers: extractRateLimitHeaders(upstream) },
          );
        }

        if (isStreaming && upstream.body) {
          const openaiStream = transformGeminiStreamToOpenAI(upstream.body, model);
          const sniffed = sniffOpenAIStream(openaiStream, model, "google");
          return new Response(sniffed, {
            status: 200,
            headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
          });
        }

        // Non-streaming — Antigravity wraps Gemini response in a "response" field
        const rawRes = await upstream.json();
        const geminiRes = rawRes.response || rawRes;
        const openaiRes = geminiToOpenaiResponse(geminiRes, model);
        if (openaiRes.usage) {
          recordUsage(model, "google", openaiRes.usage.prompt_tokens || 0, openaiRes.usage.completion_tokens || 0);
        }
        return Response.json(openaiRes);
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
          return new Response(
            JSON.stringify({ error: { message: `OpenAI API error: ${upstream.status} ${errText}`, type: "upstream_error", code: upstream.status } }),
            { status: upstream.status, headers: extractRateLimitHeaders(upstream) },
          );
        }

        if (isStreaming && upstream.body) {
          const openaiStream = transformCodexStreamToOpenAI(upstream.body, model);
          const sniffed = sniffOpenAIStream(openaiStream, model, "openai");
          return new Response(sniffed, {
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
        const openaiCodexRes = codexResponseToOpenaiChat(codexRes, model);
        if (openaiCodexRes.usage) {
          recordUsage(model, "openai", openaiCodexRes.usage.prompt_tokens || 0, openaiCodexRes.usage.completion_tokens || 0);
        }
        return Response.json(openaiCodexRes);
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
      return new Response(
        JSON.stringify({ error: { message: `Anthropic API error: ${upstream.status} ${errText}`, type: "upstream_error", code: upstream.status } }),
        { status: upstream.status, headers: extractRateLimitHeaders(upstream) },
      );
    }

    if (isStreaming && upstream.body) {
      const openaiStream = transformAnthropicStreamToOpenAI(upstream.body, anthropicBody.model);
      const sniffed = sniffOpenAIStream(openaiStream, anthropicBody.model, "anthropic");
      return new Response(sniffed, {
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
      });
    }

    const anthropicRes = await upstream.json();
    const openaiAnthropicRes = anthropicToOpenaiResponse(anthropicRes, anthropicBody.model);
    if (openaiAnthropicRes.usage) {
      recordUsage(anthropicBody.model, "anthropic", openaiAnthropicRes.usage.prompt_tokens || 0, openaiAnthropicRes.usage.completion_tokens || 0);
    }
    return Response.json(openaiAnthropicRes);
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
