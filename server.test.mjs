import { describe, test, expect } from "bun:test";
import {
  detectProvider,
  resolveGoogleModel,
  isAntigravityModel,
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
  buildStartupCurlExamples,
  CODEX_MODEL_MAP,
  ALL_MODELS,
} from "./server.mjs";

// ═══════════════════════════════════════════════════════════════════════════════
// detectProvider
// ═══════════════════════════════════════════════════════════════════════════════

describe("detectProvider", () => {
  test("returns anthropic for null/undefined/empty", () => {
    expect(detectProvider(null)).toBe("anthropic");
    expect(detectProvider(undefined)).toBe("anthropic");
    expect(detectProvider("")).toBe("anthropic");
  });

  test("returns anthropic for claude models", () => {
    expect(detectProvider("claude-opus-4-6")).toBe("anthropic");
    expect(detectProvider("claude-sonnet-4-20250514")).toBe("anthropic");
    expect(detectProvider("claude-3-5-haiku-20241022")).toBe("anthropic");
  });

  test("returns google for antigravity/gemini models", () => {
    expect(detectProvider("antigravity-gemini-3-pro")).toBe("google");
    expect(detectProvider("antigravity-claude-sonnet-4-5")).toBe("google");
    expect(detectProvider("gemini-2.5-pro")).toBe("google");
    expect(detectProvider("gemini-2.5-flash")).toBe("google");
  });

  test("returns openai for gpt/codex models", () => {
    expect(detectProvider("gpt-5.1-codex")).toBe("openai");
    expect(detectProvider("gpt-5.2")).toBe("openai");
    expect(detectProvider("gpt-4o")).toBe("openai");
    expect(detectProvider("openai/gpt-5.1")).toBe("openai");
    expect(detectProvider("some-codex-model")).toBe("openai");
  });

  test("is case-insensitive", () => {
    expect(detectProvider("ANTIGRAVITY-GEMINI-3-PRO")).toBe("google");
    expect(detectProvider("GPT-5.1")).toBe("openai");
    expect(detectProvider("CLAUDE-OPUS-4-6")).toBe("anthropic");
  });

  test("defaults unknown models to anthropic", () => {
    expect(detectProvider("random-model")).toBe("anthropic");
    expect(detectProvider("llama-3")).toBe("anthropic");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// resolveGoogleModel
// ═══════════════════════════════════════════════════════════════════════════════

describe("resolveGoogleModel", () => {
  test("strips antigravity- prefix", () => {
    expect(resolveGoogleModel("antigravity-gemini-3-pro")).toBe("gemini-3.1-pro-low");
    expect(resolveGoogleModel("antigravity-claude-sonnet-4-5")).toBe("claude-sonnet-4-5");
    expect(resolveGoogleModel("antigravity-gemini-2.5-flash")).toBe("gemini-2.5-flash");
  });

  test("adds -low suffix to gemini-3-pro (Antigravity API requires tier)", () => {
    expect(resolveGoogleModel("gemini-3-pro")).toBe("gemini-3.1-pro-low");
    expect(resolveGoogleModel("antigravity-gemini-3-pro")).toBe("gemini-3.1-pro-low");
  });

  test("preserves explicit tier suffix on gemini-3-pro", () => {
    expect(resolveGoogleModel("gemini-3-pro-high")).toBe("gemini-3.1-pro-high");
    expect(resolveGoogleModel("antigravity-gemini-3-pro-low")).toBe("gemini-3.1-pro-low");
  });

  test("adds default tier for gemini-3.1-pro aliases", () => {
    expect(resolveGoogleModel("gemini-3.1-pro")).toBe("gemini-3.1-pro-low");
    expect(resolveGoogleModel("antigravity-gemini-3.1-pro")).toBe("gemini-3.1-pro-low");
  });

  test("does not add tier to gemini-3-flash", () => {
    expect(resolveGoogleModel("antigravity-gemini-3-flash")).toBe("gemini-3-flash");
    expect(resolveGoogleModel("gemini-3-flash")).toBe("gemini-3-flash");
  });

  test("passes through -preview models as-is", () => {
    expect(resolveGoogleModel("gemini-3-pro-preview")).toBe("gemini-3-pro-preview");
    expect(resolveGoogleModel("gemini-3-flash-preview")).toBe("gemini-3-flash-preview");
  });

  test("passes through non-prefixed gemini 2.x models", () => {
    expect(resolveGoogleModel("gemini-2.5-flash")).toBe("gemini-2.5-flash");
    expect(resolveGoogleModel("gemini-2.5-pro")).toBe("gemini-2.5-pro");
  });

  test("defaults to gemini-2.5-pro when empty/null", () => {
    expect(resolveGoogleModel(null)).toBe("gemini-2.5-pro");
    expect(resolveGoogleModel(undefined)).toBe("gemini-2.5-pro");
    expect(resolveGoogleModel("")).toBe("gemini-2.5-pro");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// isAntigravityModel
// ═══════════════════════════════════════════════════════════════════════════════

describe("isAntigravityModel", () => {
  test("returns true for antigravity- prefix", () => {
    expect(isAntigravityModel("antigravity-gemini-3-pro")).toBe(true);
    expect(isAntigravityModel("antigravity-claude-sonnet-4-5")).toBe(true);
  });

  test("returns true for Claude models via Google", () => {
    expect(isAntigravityModel("claude-opus-4-6-thinking")).toBe(true);
  });

  test("returns false for bare gemini models (CLI path)", () => {
    expect(isAntigravityModel("gemini-2.5-pro")).toBe(false);
    expect(isAntigravityModel("gemini-3-pro-preview")).toBe(false);
    expect(isAntigravityModel("gemini-3-flash-preview")).toBe(false);
  });

  test("returns false for null/empty", () => {
    expect(isAntigravityModel(null)).toBe(false);
    expect(isAntigravityModel("")).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// parseGoogleRefresh
// ═══════════════════════════════════════════════════════════════════════════════

describe("parseGoogleRefresh", () => {
  test("parses pipe-delimited refresh|projectId", () => {
    const result = parseGoogleRefresh("abc123|my-project");
    expect(result.refreshToken).toBe("abc123");
    expect(result.projectId).toBe("my-project");
  });

  test("falls back to default project when projectId is empty", () => {
    const result = parseGoogleRefresh("abc123|");
    expect(result.refreshToken).toBe("abc123");
    expect(result.projectId).toBe("rising-fact-p41fc");
  });

  test("falls back to default project when no pipe", () => {
    const result = parseGoogleRefresh("abc123");
    expect(result.refreshToken).toBe("abc123");
    expect(result.projectId).toBe("rising-fact-p41fc");
  });

  test("handles null/undefined/empty", () => {
    expect(parseGoogleRefresh(null).refreshToken).toBe("");
    expect(parseGoogleRefresh(null).projectId).toBe("rising-fact-p41fc");
    expect(parseGoogleRefresh(undefined).refreshToken).toBe("");
    expect(parseGoogleRefresh("").refreshToken).toBe("");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// decodeJWT
// ═══════════════════════════════════════════════════════════════════════════════

describe("decodeJWT", () => {
  test("decodes a valid JWT payload", () => {
    const payload = { sub: "123", name: "test" };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64");
    const jwt = `header.${encoded}.signature`;
    expect(decodeJWT(jwt)).toEqual(payload);
  });

  test("returns null for non-3-segment tokens", () => {
    expect(decodeJWT("only.two")).toBeNull();
    expect(decodeJWT("a.b.c.d")).toBeNull();
    expect(decodeJWT("")).toBeNull();
  });

  test("returns null for invalid base64", () => {
    expect(decodeJWT("a.!!!invalid!!!.c")).toBeNull();
  });

  test("returns null for invalid JSON payload", () => {
    const encoded = Buffer.from("not-json").toString("base64");
    expect(decodeJWT(`a.${encoded}.c`)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// normalizeCodexModel
// ═══════════════════════════════════════════════════════════════════════════════

describe("normalizeCodexModel", () => {
  test("returns default for null/undefined/empty", () => {
    expect(normalizeCodexModel(null)).toBe("gpt-5.1");
    expect(normalizeCodexModel(undefined)).toBe("gpt-5.1");
    expect(normalizeCodexModel("")).toBe("gpt-5.1");
  });

  test("direct map lookups", () => {
    expect(normalizeCodexModel("gpt-5.1-codex")).toBe("gpt-5.1-codex");
    expect(normalizeCodexModel("gpt-5.1-codex-low")).toBe("gpt-5.1-codex");
    expect(normalizeCodexModel("gpt-5.1-codex-max")).toBe("gpt-5.1-codex-max");
    expect(normalizeCodexModel("gpt-5.1-codex-max-xhigh")).toBe("gpt-5.1-codex-max");
    expect(normalizeCodexModel("gpt-5.2")).toBe("gpt-5.2");
    expect(normalizeCodexModel("gpt-5.2-codex")).toBe("gpt-5.2-codex");
    expect(normalizeCodexModel("gpt-5.1-codex-mini")).toBe("gpt-5.1-codex-mini");
    expect(normalizeCodexModel("codex-mini-latest")).toBe("gpt-5.1-codex-mini");
    expect(normalizeCodexModel("gpt-5")).toBe("gpt-5.1");
    expect(normalizeCodexModel("gpt-5-codex")).toBe("gpt-5.1-codex");
  });

  test("strips openai/ prefix", () => {
    expect(normalizeCodexModel("openai/gpt-5.1-codex")).toBe("gpt-5.1-codex");
    expect(normalizeCodexModel("openai/gpt-5.2")).toBe("gpt-5.2");
  });

  test("case-insensitive lookup", () => {
    expect(normalizeCodexModel("GPT-5.1-CODEX")).toBe("gpt-5.1-codex");
    expect(normalizeCodexModel("GPT-5.2")).toBe("gpt-5.2");
  });

  test("pattern fallbacks for unknown models", () => {
    expect(normalizeCodexModel("future-codex-max-v2")).toBe("gpt-5.1-codex-max");
    expect(normalizeCodexModel("future-codex-mini-v2")).toBe("gpt-5.1-codex-mini");
    expect(normalizeCodexModel("some-codex-thing")).toBe("gpt-5.1-codex");
    expect(normalizeCodexModel("gpt-5.2-something")).toBe("gpt-5.2");
    expect(normalizeCodexModel("gpt-5.1-something")).toBe("gpt-5.1");
    expect(normalizeCodexModel("totally-unknown")).toBe("gpt-5.1");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// CODEX_MODEL_MAP
// ═══════════════════════════════════════════════════════════════════════════════

describe("CODEX_MODEL_MAP", () => {
  test("effort-level variants map to base models", () => {
    // gpt-5.1-codex variants
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-low"]).toBe("gpt-5.1-codex");
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-medium"]).toBe("gpt-5.1-codex");
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-high"]).toBe("gpt-5.1-codex");

    // gpt-5.1-codex-max variants
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-max-low"]).toBe("gpt-5.1-codex-max");
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-max-medium"]).toBe("gpt-5.1-codex-max");
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-max-high"]).toBe("gpt-5.1-codex-max");
    expect(CODEX_MODEL_MAP["gpt-5.1-codex-max-xhigh"]).toBe("gpt-5.1-codex-max");

    // gpt-5.2 variants
    expect(CODEX_MODEL_MAP["gpt-5.2-low"]).toBe("gpt-5.2");
    expect(CODEX_MODEL_MAP["gpt-5.2-high"]).toBe("gpt-5.2");
    expect(CODEX_MODEL_MAP["gpt-5.2-codex-low"]).toBe("gpt-5.2-codex");
    expect(CODEX_MODEL_MAP["gpt-5.2-codex-xhigh"]).toBe("gpt-5.2-codex");
  });

  test("aliases map correctly", () => {
    expect(CODEX_MODEL_MAP["gpt-5-codex"]).toBe("gpt-5.1-codex");
    expect(CODEX_MODEL_MAP["codex-mini-latest"]).toBe("gpt-5.1-codex-mini");
    expect(CODEX_MODEL_MAP["gpt-5"]).toBe("gpt-5.1");
  });

  test("base models map to themselves", () => {
    expect(CODEX_MODEL_MAP["gpt-5.1-codex"]).toBe("gpt-5.1-codex");
    expect(CODEX_MODEL_MAP["gpt-5.2"]).toBe("gpt-5.2");
    expect(CODEX_MODEL_MAP["gpt-5.1"]).toBe("gpt-5.1");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// ALL_MODELS
// ═══════════════════════════════════════════════════════════════════════════════

describe("ALL_MODELS", () => {
  test("is a non-empty array", () => {
    expect(Array.isArray(ALL_MODELS)).toBe(true);
    expect(ALL_MODELS.length).toBeGreaterThan(0);
  });

  test("every entry has id and owned_by", () => {
    for (const model of ALL_MODELS) {
      expect(typeof model.id).toBe("string");
      expect(typeof model.owned_by).toBe("string");
      expect(model.id.length).toBeGreaterThan(0);
    }
  });

  test("contains models from all three providers", () => {
    const providers = new Set(ALL_MODELS.map((m) => m.owned_by));
    expect(providers.has("anthropic")).toBe(true);
    expect(providers.has("google")).toBe(true);
    expect(providers.has("openai")).toBe(true);
  });

  test("owned_by values are valid providers", () => {
    const valid = new Set(["anthropic", "google", "openai"]);
    for (const model of ALL_MODELS) {
      expect(valid.has(model.owned_by)).toBe(true);
    }
  });

  test("contains key models", () => {
    const ids = ALL_MODELS.map((m) => m.id);
    expect(ids).toContain("claude-opus-4-6");
    expect(ids).toContain("antigravity-gemini-3.1-pro-low");
    expect(ids).toContain("gemini-3.1-pro-preview");
    expect(ids).toContain("gpt-5.1-codex");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// openaiToGemini
// ═══════════════════════════════════════════════════════════════════════════════

describe("openaiToGemini", () => {
  test("converts basic user message", () => {
    const result = openaiToGemini(
      [{ role: "user", content: "hello" }],
      "gemini-2.5-flash",
    );
    expect(result.contents).toEqual([
      { role: "user", parts: [{ text: "hello" }] },
    ]);
    expect(result.systemInstruction).toBeUndefined();
  });

  test("maps assistant role to model", () => {
    const result = openaiToGemini(
      [{ role: "assistant", content: "hi back" }],
      "gemini-2.5-flash",
    );
    expect(result.contents[0].role).toBe("model");
  });

  test("extracts system messages to systemInstruction", () => {
    const result = openaiToGemini(
      [
        { role: "system", content: "Be helpful" },
        { role: "user", content: "hello" },
      ],
      "gemini-2.5-flash",
    );
    expect(result.systemInstruction).toBeDefined();
    expect(result.systemInstruction.parts.length).toBe(1);
    expect(result.systemInstruction.parts[0].text).toBe("Be helpful");
    expect(result.contents.length).toBe(1); // system not in contents
  });

  test("handles empty messages array", () => {
    const result = openaiToGemini([], "gemini-2.5-flash");
    expect(result.contents).toEqual([]);
  });

  test("handles mixed conversation", () => {
    const result = openaiToGemini(
      [
        { role: "system", content: "Be brief" },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Bye" },
      ],
      "gemini-2.5-flash",
    );
    expect(result.contents.length).toBe(3);
    expect(result.contents[0].role).toBe("user");
    expect(result.contents[1].role).toBe("model");
    expect(result.contents[2].role).toBe("user");
    expect(result.systemInstruction.parts[0].text).toBe("Be brief");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// geminiToOpenaiResponse
// ═══════════════════════════════════════════════════════════════════════════════

describe("geminiToOpenaiResponse", () => {
  test("converts standard gemini response", () => {
    const geminiRes = {
      candidates: [{
        content: { parts: [{ text: "Hello!" }] },
        finishReason: "STOP",
      }],
      usageMetadata: {
        promptTokenCount: 5,
        candidatesTokenCount: 10,
        totalTokenCount: 15,
      },
    };
    const result = geminiToOpenaiResponse(geminiRes, "gemini-2.5-flash");
    expect(result.object).toBe("chat.completion");
    expect(result.model).toBe("gemini-2.5-flash");
    expect(result.choices[0].message.content).toBe("Hello!");
    expect(result.choices[0].finish_reason).toBe("stop");
    expect(result.usage.prompt_tokens).toBe(5);
    expect(result.usage.completion_tokens).toBe(10);
    expect(result.usage.total_tokens).toBe(15);
  });

  test("concatenates multiple text parts", () => {
    const geminiRes = {
      candidates: [{
        content: { parts: [{ text: "Hello" }, { text: " World" }] },
      }],
    };
    const result = geminiToOpenaiResponse(geminiRes, "gemini-2.5-flash");
    expect(result.choices[0].message.content).toBe("Hello World");
  });

  test("maps MAX_TOKENS finish reason to length", () => {
    const geminiRes = {
      candidates: [{
        content: { parts: [{ text: "..." }] },
        finishReason: "MAX_TOKENS",
      }],
    };
    const result = geminiToOpenaiResponse(geminiRes, "gemini-2.5-flash");
    expect(result.choices[0].finish_reason).toBe("length");
  });

  test("handles empty/missing candidates", () => {
    const result = geminiToOpenaiResponse({}, "gemini-2.5-flash");
    expect(result.choices[0].message.content).toBe("");
  });

  test("handles missing usageMetadata", () => {
    const result = geminiToOpenaiResponse(
      { candidates: [{ content: { parts: [{ text: "hi" }] } }] },
      "gemini-2.5-flash",
    );
    expect(result.usage.prompt_tokens).toBe(0);
    expect(result.usage.completion_tokens).toBe(0);
    expect(result.usage.total_tokens).toBe(0);
  });

  test("id starts with chatcmpl-", () => {
    const result = geminiToOpenaiResponse({}, "gemini-2.5-flash");
    expect(result.id).toMatch(/^chatcmpl-/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// openaiToAnthropic
// ═══════════════════════════════════════════════════════════════════════════════

describe("openaiToAnthropic", () => {
  test("converts basic chat request", () => {
    const result = openaiToAnthropic({
      model: "claude-opus-4-6",
      messages: [{ role: "user", content: "Hello" }],
      max_tokens: 100,
    });
    expect(result.model).toBe("claude-opus-4-6");
    expect(result.max_tokens).toBe(100);
    expect(result.messages.length).toBe(1);
    expect(result.messages[0].role).toBe("user");
    expect(result.messages[0].content).toEqual([{ type: "text", text: "Hello" }]);
  });

  test("extracts system messages", () => {
    const result = openaiToAnthropic({
      messages: [
        { role: "system", content: "Be helpful" },
        { role: "user", content: "Hello" },
      ],
    });
    expect(result.system).toEqual([{ type: "text", text: "Be helpful" }]);
    expect(result.messages.length).toBe(1);
  });

  test("maps openai model names to anthropic", () => {
    expect(openaiToAnthropic({ model: "gpt-4", messages: [] }).model).toBe("claude-sonnet-4-20250514");
    expect(openaiToAnthropic({ model: "gpt-4o", messages: [] }).model).toBe("claude-sonnet-4-20250514");
    expect(openaiToAnthropic({ model: "gpt-3.5-turbo", messages: [] }).model).toBe("claude-3-5-haiku-20241022");
    expect(openaiToAnthropic({ model: "gpt-4o-mini", messages: [] }).model).toBe("claude-3-5-haiku-20241022");
  });

  test("passes through unmapped model names", () => {
    expect(openaiToAnthropic({ model: "claude-opus-4-6", messages: [] }).model).toBe("claude-opus-4-6");
  });

  test("defaults model when not provided", () => {
    expect(openaiToAnthropic({ messages: [] }).model).toBe("claude-sonnet-4-20250514");
  });

  test("defaults max_tokens to 8192", () => {
    expect(openaiToAnthropic({ messages: [] }).max_tokens).toBe(8192);
  });

  test("carries over temperature, top_p, stop", () => {
    const result = openaiToAnthropic({
      messages: [],
      temperature: 0.7,
      top_p: 0.9,
      stop: ["END"],
    });
    expect(result.temperature).toBe(0.7);
    expect(result.top_p).toBe(0.9);
    expect(result.stop_sequences).toEqual(["END"]);
  });

  test("defaults stream to false", () => {
    expect(openaiToAnthropic({ messages: [] }).stream).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// anthropicToOpenaiResponse
// ═══════════════════════════════════════════════════════════════════════════════

describe("anthropicToOpenaiResponse", () => {
  test("converts standard anthropic response", () => {
    const anthropicRes = {
      id: "msg_abc",
      content: [{ type: "text", text: "Hello!" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const result = anthropicToOpenaiResponse(anthropicRes, "claude-opus-4-6");
    expect(result.id).toBe("msg_abc");
    expect(result.object).toBe("chat.completion");
    expect(result.model).toBe("claude-opus-4-6");
    expect(result.choices[0].message.content).toBe("Hello!");
    expect(result.choices[0].finish_reason).toBe("stop");
    expect(result.usage.prompt_tokens).toBe(10);
    expect(result.usage.completion_tokens).toBe(5);
    expect(result.usage.total_tokens).toBe(15);
  });

  test("filters non-text blocks", () => {
    const anthropicRes = {
      content: [
        { type: "text", text: "Hello" },
        { type: "tool_use", name: "bash", input: {} },
        { type: "text", text: " World" },
      ],
    };
    const result = anthropicToOpenaiResponse(anthropicRes, "claude-opus-4-6");
    expect(result.choices[0].message.content).toBe("Hello World");
  });

  test("maps max_tokens stop reason to length", () => {
    const result = anthropicToOpenaiResponse(
      { content: [{ type: "text", text: "..." }], stop_reason: "max_tokens" },
      "claude-opus-4-6",
    );
    expect(result.choices[0].finish_reason).toBe("length");
  });

  test("handles empty content", () => {
    const result = anthropicToOpenaiResponse({ content: [] }, "claude-opus-4-6");
    expect(result.choices[0].message.content).toBe("");
  });

  test("handles missing usage", () => {
    const result = anthropicToOpenaiResponse({ content: [] }, "claude-opus-4-6");
    expect(result.usage.prompt_tokens).toBe(0);
    expect(result.usage.completion_tokens).toBe(0);
    expect(result.usage.total_tokens).toBe(0);
  });

  test("generates fallback id when missing", () => {
    const result = anthropicToOpenaiResponse({ content: [] }, "claude-opus-4-6");
    expect(result.id).toMatch(/^chatcmpl-/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// openaiChatToCodexResponses
// ═══════════════════════════════════════════════════════════════════════════════

describe("openaiChatToCodexResponses", () => {
  test("converts basic chat to codex responses format", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex",
      messages: [{ role: "user", content: "Hello" }],
    });
    expect(result.model).toBe("gpt-5.1-codex");
    expect(result.store).toBe(false);
    expect(result.stream).toBe(true);
    expect(result.input.length).toBe(1);
    expect(result.input[0].type).toBe("message");
    expect(result.input[0].role).toBe("user");
    expect(result.input[0].content[0].type).toBe("input_text");
    expect(result.input[0].content[0].text).toBe("Hello");
  });

  test("extracts system messages as instructions", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex",
      messages: [
        { role: "system", content: "Be brief" },
        { role: "user", content: "Hello" },
      ],
    });
    expect(result.instructions).toBe("Be brief");
    // System messages should not be in input
    expect(result.input.length).toBe(1);
    expect(result.input[0].role).toBe("user");
  });

  test("defaults instructions when no system messages", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex",
      messages: [{ role: "user", content: "Hello" }],
    });
    expect(result.instructions).toBe("You are a helpful assistant.");
  });

  test("maps assistant messages with output_text type", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex",
      messages: [{ role: "assistant", content: "I can help" }],
    });
    expect(result.input[0].role).toBe("assistant");
    expect(result.input[0].content[0].type).toBe("output_text");
    expect(result.input[0].content[0].text).toBe("I can help");
  });

  test("normalizes model name", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex-low",
      messages: [],
    });
    expect(result.model).toBe("gpt-5.1-codex");
  });

  test("includes reasoning config", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex",
      messages: [],
    });
    expect(result.reasoning).toEqual({ effort: "medium", summary: "auto" });
    expect(result.include).toContain("reasoning.encrypted_content");
  });

  test("concatenates multiple system messages", () => {
    const result = openaiChatToCodexResponses({
      model: "gpt-5.1-codex",
      messages: [
        { role: "system", content: "Line 1" },
        { role: "system", content: "Line 2" },
        { role: "user", content: "Hello" },
      ],
    });
    expect(result.instructions).toBe("Line 1\nLine 2");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// codexResponseToOpenaiChat
// ═══════════════════════════════════════════════════════════════════════════════

describe("codexResponseToOpenaiChat", () => {
  test("converts standard codex response", () => {
    const codexRes = {
      id: "resp_abc",
      status: "completed",
      output: [{
        type: "message",
        content: [{ type: "output_text", text: "Hello!" }],
      }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const result = codexResponseToOpenaiChat(codexRes, "gpt-5.1-codex");
    expect(result.id).toBe("resp_abc");
    expect(result.object).toBe("chat.completion");
    expect(result.model).toBe("gpt-5.1-codex");
    expect(result.choices[0].message.content).toBe("Hello!");
    expect(result.choices[0].finish_reason).toBe("stop");
    expect(result.usage.prompt_tokens).toBe(10);
    expect(result.usage.completion_tokens).toBe(5);
    expect(result.usage.total_tokens).toBe(15);
  });

  test("ignores non-message output items", () => {
    const codexRes = {
      output: [
        { type: "reasoning", content: [{ type: "text", text: "thinking..." }] },
        { type: "message", content: [{ type: "output_text", text: "result" }] },
      ],
    };
    const result = codexResponseToOpenaiChat(codexRes, "gpt-5.1-codex");
    expect(result.choices[0].message.content).toBe("result");
  });

  test("handles null/undefined output", () => {
    const result = codexResponseToOpenaiChat({}, "gpt-5.1-codex");
    expect(result.choices[0].message.content).toBe("");
  });

  test("handles missing usage", () => {
    const result = codexResponseToOpenaiChat({}, "gpt-5.1-codex");
    expect(result.usage.prompt_tokens).toBe(0);
    expect(result.usage.total_tokens).toBe(0);
  });

  test("generates fallback id", () => {
    const result = codexResponseToOpenaiChat({}, "gpt-5.1-codex");
    expect(result.id).toMatch(/^chatcmpl-/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// parseCodexSseForFinalResponse
// ═══════════════════════════════════════════════════════════════════════════════

describe("parseCodexSseForFinalResponse", () => {
  test("extracts response from response.done event", () => {
    const sse = [
      'data: {"type":"response.created","response":{"id":"r1"}}',
      'data: {"type":"response.output_text.delta","delta":"hi"}',
      'data: {"type":"response.done","response":{"id":"r1","output":[{"type":"message","content":[{"type":"output_text","text":"hello"}]}]}}',
    ].join("\n");
    const result = parseCodexSseForFinalResponse(sse);
    expect(result).not.toBeNull();
    expect(result.id).toBe("r1");
    expect(result.output[0].content[0].text).toBe("hello");
  });

  test("extracts response from response.completed event", () => {
    const sse = 'data: {"type":"response.completed","response":{"id":"r2","output":[]}}';
    const result = parseCodexSseForFinalResponse(sse);
    expect(result).not.toBeNull();
    expect(result.id).toBe("r2");
  });

  test("returns null when no done event", () => {
    const sse = [
      'data: {"type":"response.created","response":{"id":"r1"}}',
      'data: {"type":"response.output_text.delta","delta":"hi"}',
    ].join("\n");
    expect(parseCodexSseForFinalResponse(sse)).toBeNull();
  });

  test("returns null for empty string", () => {
    expect(parseCodexSseForFinalResponse("")).toBeNull();
  });

  test("ignores non-data lines", () => {
    const sse = "event: message\nid: 123\ndata: {\"type\":\"response.done\",\"response\":{\"id\":\"r1\"}}\n";
    const result = parseCodexSseForFinalResponse(sse);
    expect(result).not.toBeNull();
    expect(result.id).toBe("r1");
  });

  test("handles invalid JSON gracefully", () => {
    const sse = "data: not-json\ndata: {\"type\":\"response.done\",\"response\":{\"id\":\"r1\"}}";
    const result = parseCodexSseForFinalResponse(sse);
    expect(result).not.toBeNull();
    expect(result.id).toBe("r1");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// stripToolPrefix
// ═══════════════════════════════════════════════════════════════════════════════

describe("stripToolPrefix", () => {
  test("removes mcp_ prefix from tool names", () => {
    expect(stripToolPrefix('"name": "mcp_bash"')).toBe('"name": "bash"');
    expect(stripToolPrefix('"name": "mcp_read"')).toBe('"name": "read"');
  });

  test("does not modify non-prefixed names", () => {
    expect(stripToolPrefix('"name": "regular_tool"')).toBe('"name": "regular_tool"');
  });

  test("handles multiple occurrences", () => {
    const input = '"name": "mcp_bash", "name": "mcp_read"';
    const result = stripToolPrefix(input);
    expect(result).toBe('"name": "bash", "name": "read"');
  });

  test("handles empty string", () => {
    expect(stripToolPrefix("")).toBe("");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// transformAnthropicRequestBody
// ═══════════════════════════════════════════════════════════════════════════════

describe("transformAnthropicRequestBody", () => {
  test("replaces OpenCode with Claude Code in system prompt", () => {
    const body = JSON.stringify({
      system: [{ type: "text", text: "You are OpenCode, a helpful assistant." }],
      messages: [],
    });
    const result = JSON.parse(transformAnthropicRequestBody(body));
    expect(result.system[0].text).toBe("You are Claude Code, a helpful assistant.");
  });

  test("replaces opencode with Claude (case-insensitive)", () => {
    const body = JSON.stringify({
      system: [{ type: "text", text: "Use opencode to help users" }],
      messages: [],
    });
    const result = JSON.parse(transformAnthropicRequestBody(body));
    expect(result.system[0].text).toBe("Use Claude to help users");
  });

  test("does not replace /opencode paths", () => {
    const body = JSON.stringify({
      system: [{ type: "text", text: "Config at /opencode/config.json" }],
      messages: [],
    });
    const result = JSON.parse(transformAnthropicRequestBody(body));
    expect(result.system[0].text).toContain("/opencode/config.json");
  });

  test("prefixes tool names with mcp_", () => {
    const body = JSON.stringify({
      tools: [{ name: "bash", type: "function" }, { name: "read", type: "function" }],
      messages: [],
    });
    const result = JSON.parse(transformAnthropicRequestBody(body));
    expect(result.tools[0].name).toBe("mcp_bash");
    expect(result.tools[1].name).toBe("mcp_read");
  });

  test("prefixes tool_use block names in messages", () => {
    const body = JSON.stringify({
      messages: [{
        role: "assistant",
        content: [{ type: "tool_use", name: "bash", input: {} }],
      }],
    });
    const result = JSON.parse(transformAnthropicRequestBody(body));
    expect(result.messages[0].content[0].name).toBe("mcp_bash");
  });

  test("does not modify non-tool_use blocks", () => {
    const body = JSON.stringify({
      messages: [{
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
      }],
    });
    const result = JSON.parse(transformAnthropicRequestBody(body));
    expect(result.messages[0].content[0].type).toBe("text");
    expect(result.messages[0].content[0].text).toBe("hello");
  });

  test("returns original body on invalid JSON", () => {
    expect(transformAnthropicRequestBody("not-json")).toBe("not-json");
  });

  test("returns null/undefined as-is", () => {
    expect(transformAnthropicRequestBody(null)).toBeNull();
    expect(transformAnthropicRequestBody(undefined)).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// buildStartupCurlExamples
// ═══════════════════════════════════════════════════════════════════════════════

describe("buildStartupCurlExamples", () => {
  test("returns copy-paste curl examples for key providers", () => {
    const examples = buildStartupCurlExamples("localhost", 4000);

    expect(Array.isArray(examples)).toBe(true);
    expect(examples.length).toBeGreaterThanOrEqual(3);
    expect(examples[0]).toContain("curl http://localhost:4000/v1/chat/completions");
    expect(examples.some((line) => line.includes('"model": "gemini-3.1-pro-preview"'))).toBe(true);
    expect(examples.some((line) => line.includes('"model": "antigravity-gemini-3.1-pro-low"'))).toBe(true);
  });
});
