// ═════════════════════════════════════════════════════════════════════════════
// FORMAT CONVERSION UTILITIES
// All pure functions for converting between API formats.
// ═════════════════════════════════════════════════════════════════════════════

import { TOOL_PREFIX } from "./constants.mjs";
import { normalizeCodexModel } from "./models.mjs";

// ── Anthropic request/response transforms ────────────────────────────────────

export function transformAnthropicRequestBody(body) {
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

export function stripToolPrefix(text) {
  return text.replace(/"name"\s*:\s*"mcp_([^"]+)"/g, '"name": "$1"');
}

// ── OpenAI ↔ Anthropic ──────────────────────────────────────────────────────

export function openaiToAnthropic(openaiBody) {
  const system = [];
  const messages = [];

  for (const msg of openaiBody.messages || []) {
    if (msg.role === "system") {
      system.push({ type: "text", text: msg.content });
    } else if (msg.role === "user") {
      messages.push({
        role: "user",
        content:
          typeof msg.content === "string"
            ? [{ type: "text", text: msg.content }]
            : msg.content,
      });
    } else if (msg.role === "assistant") {
      messages.push({
        role: "assistant",
        content:
          typeof msg.content === "string"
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
    max_tokens:
      openaiBody.max_tokens || openaiBody.max_completion_tokens || 8192,
    messages,
    stream: openaiBody.stream ?? false,
  };

  if (system.length > 0) anthropicBody.system = system;
  if (openaiBody.temperature != null)
    anthropicBody.temperature = openaiBody.temperature;
  if (openaiBody.top_p != null) anthropicBody.top_p = openaiBody.top_p;
  if (openaiBody.stop) anthropicBody.stop_sequences = openaiBody.stop;

  return anthropicBody;
}

export function anthropicToOpenaiResponse(anthropicRes, model) {
  const content = (anthropicRes.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  return {
    id: anthropicRes.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason:
          anthropicRes.stop_reason === "end_turn"
            ? "stop"
            : anthropicRes.stop_reason === "max_tokens"
              ? "length"
              : "stop",
      },
    ],
    usage: {
      prompt_tokens: anthropicRes.usage?.input_tokens || 0,
      completion_tokens: anthropicRes.usage?.output_tokens || 0,
      total_tokens:
        (anthropicRes.usage?.input_tokens || 0) +
        (anthropicRes.usage?.output_tokens || 0),
    },
  };
}

// ── Gemini Schema Sanitization ───────────────────────────────────────────────

/**
 * Gemini only accepts a subset of OpenAPI 3.0 Schema Object fields.
 * The AI SDK / OpenAI format may include fields like `$schema`, `propertyNames`,
 * `exclusiveMinimum`, `additionalProperties`, `patternProperties`, etc.
 * that Gemini rejects with "Unknown name" errors.
 *
 * This function recursively strips all unsupported fields.
 */
const GEMINI_SUPPORTED_SCHEMA_FIELDS = new Set([
  "type",
  "format",
  "description",
  "nullable",
  "enum",
  "items",
  "properties",
  "required",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "anyOf",
  "oneOf",
  "default",
  "example",
  "title",
]);

export function sanitizeSchemaForGemini(schema) {
  if (schema === null || schema === undefined) return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeSchemaForGemini);
  if (typeof schema !== "object") return schema;

  const result = {};
  for (const key of Object.keys(schema)) {
    if (!GEMINI_SUPPORTED_SCHEMA_FIELDS.has(key)) continue;
    const value = schema[key];

    if (key === "properties" && typeof value === "object" && value !== null) {
      const props = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = sanitizeSchemaForGemini(propSchema);
      }
      result[key] = props;
    } else if (key === "items") {
      result[key] = sanitizeSchemaForGemini(value);
    } else if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
      result[key] = value.map(sanitizeSchemaForGemini);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Convert OpenAI-format tools to Gemini functionDeclarations format.
 */
export function openaiToolsToGemini(tools) {
  const functionDeclarations = tools
    .filter((t) => t.type === "function")
    .map((t) => {
      const decl = { name: t.function.name };
      if (t.function.description) decl.description = t.function.description;
      if (t.function.parameters)
        decl.parameters = sanitizeSchemaForGemini(t.function.parameters);
      return decl;
    });
  return { functionDeclarations };
}

/**
 * Convert OpenAI-format tool_choice to Gemini toolConfig.
 */
export function openaiToolChoiceToGemini(toolChoice) {
  if (toolChoice === "auto") return { functionCallingConfig: { mode: "AUTO" } };
  if (toolChoice === "none") return { functionCallingConfig: { mode: "NONE" } };
  if (toolChoice === "required")
    return { functionCallingConfig: { mode: "ANY" } };
  if (
    typeof toolChoice === "object" &&
    toolChoice !== null &&
    toolChoice.type === "function"
  ) {
    return {
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: [toolChoice.function.name],
      },
    };
  }
  return undefined;
}

// ── OpenAI ↔ Gemini ──────────────────────────────────────────────────────────

/**
 * Convert OpenAI-style chat messages to Gemini API format.
 * Handles text messages, assistant messages with tool_calls, and tool-result messages.
 */
export function openaiToGemini(messages, model) {
  const systemParts = [];
  const contents = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      systemParts.push({
        text:
          typeof msg.content === "string"
            ? msg.content
            : JSON.stringify(msg.content),
      });
      continue;
    }

    // Assistant message with tool_calls (OpenAI format)
    if (
      msg.role === "assistant" &&
      Array.isArray(msg.tool_calls) &&
      msg.tool_calls.length > 0
    ) {
      const parts = [];
      // Include text content if present
      if (msg.content && typeof msg.content === "string") {
        parts.push({ text: msg.content });
      }
      for (const tc of msg.tool_calls) {
        let args = {};
        try {
          args = JSON.parse(tc.function.arguments);
        } catch {
          args = { __raw: tc.function.arguments };
        }
        parts.push({ functionCall: { name: tc.function.name, args } });
      }
      contents.push({ role: "model", parts });
      continue;
    }

    // Tool result message (OpenAI format: role=tool, tool_call_id, content)
    if (msg.role === "tool") {
      const name = msg.name || "unknown_tool";
      let resultContent = msg.content;
      if (typeof resultContent === "string") {
        try {
          resultContent = JSON.parse(resultContent);
        } catch {
          /* keep as string */
        }
      }
      contents.push({
        role: "user",
        parts: [
          {
            functionResponse: {
              name,
              response: { name, content: resultContent },
            },
          },
        ],
      });
      continue;
    }

    // Regular text message (user or assistant)
    const role = msg.role === "assistant" ? "model" : "user";
    const text =
      typeof msg.content === "string"
        ? msg.content
        : JSON.stringify(msg.content);
    contents.push({ role, parts: [{ text }] });
  }

  const body = { contents };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }

  return body;
}

/**
 * Convert Gemini response to OpenAI chat completion format.
 * Parses both text parts and functionCall parts.
 */
export function geminiToOpenaiResponse(geminiRes, model) {
  let content = null;
  const toolCalls = [];

  if (geminiRes.candidates?.[0]?.content?.parts) {
    const parts = geminiRes.candidates[0].content.parts;

    // Extract text parts (exclude functionCall parts)
    const textParts = parts
      .filter((p) => p.text && !p.functionCall)
      .map((p) => p.text);
    content = textParts.length > 0 ? textParts.join("") : null;

    // Extract function calls
    for (const part of parts) {
      if (
        part.functionCall &&
        typeof part.functionCall === "object" &&
        part.functionCall.name
      ) {
        toolCalls.push({
          id: `call_${crypto.randomUUID().slice(0, 24)}`,
          type: "function",
          function: {
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args || {}),
          },
        });
      }
    }
  }

  const usageMetadata = geminiRes.usageMetadata || {};
  const hasToolCalls = toolCalls.length > 0;
  const message = { role: "assistant", content: content || "" };
  if (hasToolCalls) message.tool_calls = toolCalls;

  return {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: hasToolCalls
          ? "tool_calls"
          : geminiRes.candidates?.[0]?.finishReason === "MAX_TOKENS"
            ? "length"
            : "stop",
      },
    ],
    usage: {
      prompt_tokens: usageMetadata.promptTokenCount || 0,
      completion_tokens: usageMetadata.candidatesTokenCount || 0,
      total_tokens: usageMetadata.totalTokenCount || 0,
    },
  };
}

// ── OpenAI ↔ Codex Responses ─────────────────────────────────────────────────

/**
 * Convert OpenAI chat/completions messages to Codex Responses API format.
 * The Codex backend uses /codex/responses with the Responses API format.
 */
export function openaiChatToCodexResponses(chatBody) {
  const model = normalizeCodexModel(chatBody.model);
  const input = [];

  for (const msg of chatBody.messages || []) {
    const text =
      typeof msg.content === "string"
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
      const text = item.content?.map((c) => c.text || "").join("") || "";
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
export function parseCodexSseForFinalResponse(sseText) {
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
export function codexResponseToOpenaiChat(codexRes, model) {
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
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: codexRes.status === "completed" ? "stop" : "stop",
      },
    ],
    usage: {
      prompt_tokens: codexRes.usage?.input_tokens || 0,
      completion_tokens: codexRes.usage?.output_tokens || 0,
      total_tokens:
        (codexRes.usage?.input_tokens || 0) +
        (codexRes.usage?.output_tokens || 0),
    },
  };
}

// ── Stream Transformers ──────────────────────────────────────────────────────

export function transformAnthropicStreamToOpenAI(anthropicStream, model) {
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
              if (
                event.type === "content_block_delta" &&
                event.delta?.type === "text_delta"
              ) {
                const chunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [
                    {
                      index: 0,
                      delta: { content: event.delta.text },
                      finish_reason: null,
                    },
                  ],
                };
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
                );
              } else if (event.type === "message_stop") {
                const chunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                };
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
                );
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
 * Handles both text parts and functionCall parts (tool calling).
 */
export function transformGeminiStreamToOpenAI(geminiStream, model) {
  const reader = geminiStream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const sentId = `chatcmpl-${Date.now()}`;
  // Track tool call index across SSE chunks for multi-call responses
  let toolCallIndex = 0;
  let hasEmittedToolCalls = false;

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

              if (event.candidates?.[0]?.content?.parts) {
                const parts = event.candidates[0].content.parts;

                // Emit text parts (filter out thought/thinking parts)
                const text = parts
                  .filter((p) => p.text && !p.thought && !p.thoughtSignature)
                  .map((p) => p.text)
                  .join("");
                if (text) {
                  const sseChunk = {
                    id: sentId,
                    object: "chat.completion.chunk",
                    created: Math.floor(Date.now() / 1000),
                    model,
                    choices: [
                      {
                        index: 0,
                        delta: { content: text },
                        finish_reason: null,
                      },
                    ],
                  };
                  controller.enqueue(
                    encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`),
                  );
                }

                // Emit function call parts as OpenAI tool_calls delta
                for (const part of parts) {
                  if (
                    part.functionCall &&
                    typeof part.functionCall === "object"
                  ) {
                    const fc = part.functionCall;
                    const sseChunk = {
                      id: sentId,
                      object: "chat.completion.chunk",
                      created: Math.floor(Date.now() / 1000),
                      model,
                      choices: [
                        {
                          index: 0,
                          delta: {
                            tool_calls: [
                              {
                                index: toolCallIndex,
                                id: `call_${crypto.randomUUID().slice(0, 24)}`,
                                type: "function",
                                function: {
                                  name: fc.name,
                                  arguments: JSON.stringify(fc.args || {}),
                                },
                              },
                            ],
                          },
                          finish_reason: null,
                        },
                      ],
                    };
                    controller.enqueue(
                      encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`),
                    );
                    toolCallIndex++;
                    hasEmittedToolCalls = true;
                  }
                }
              }

              // Check for finish
              if (event.candidates?.[0]?.finishReason) {
                const usageMeta = event.usageMetadata || {};
                const sseChunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [
                    {
                      index: 0,
                      delta: {},
                      finish_reason: hasEmittedToolCalls
                        ? "tool_calls"
                        : "stop",
                    },
                  ],
                  usage: {
                    prompt_tokens: usageMeta.promptTokenCount || 0,
                    completion_tokens: usageMeta.candidatesTokenCount || 0,
                    total_tokens: usageMeta.totalTokenCount || 0,
                  },
                };
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`),
                );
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
 * Transform Codex SSE stream to OpenAI chat completion SSE format.
 */
export function transformCodexStreamToOpenAI(codexStream, model) {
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
                  choices: [
                    {
                      index: 0,
                      delta: { content: event.delta },
                      finish_reason: null,
                    },
                  ],
                };
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`),
                );
              } else if (
                event.type === "response.done" ||
                event.type === "response.completed"
              ) {
                const sseChunk = {
                  id: sentId,
                  object: "chat.completion.chunk",
                  created: Math.floor(Date.now() / 1000),
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                };
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(sseChunk)}\n\n`),
                );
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
