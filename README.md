# Multi-Provider Auth Proxy

A local proxy server that authenticates with **Anthropic Claude**, **Google Antigravity (Gemini)**, and **OpenAI Codex (ChatGPT)** via OAuth, then serves requests in an **OpenAI-compatible** format. Use your existing subscriptions (Claude Pro/Max, Google AI, ChatGPT Plus/Pro) without paying per-token API fees.

Run it once, authenticate, and point any client at `http://localhost:4000`.

## Quick Start

```bash
# Install dependencies
bun install

# Start the proxy (interactive — prompts for authentication)
bun start

# Or start in background (daemon mode, no prompts)
PROXY_NO_PROMPT=1 nohup bun server.mjs > /tmp/proxy-server.log 2>&1 &
```

On first run you'll be prompted to authenticate with one or more providers:

```
Select provider to authenticate:

  1) Anthropic (Claude Pro/Max/API key)
  2) Google Antigravity (Gemini via Google OAuth)
  3) OpenAI Codex (ChatGPT Plus/Pro)
  4) Authenticate all providers
  5) Skip (use already saved tokens)
```

Tokens are saved to `~/.config/claude-proxy/tokens.json` and auto-refreshed on subsequent runs.

## Providers

### Anthropic Claude
- **Auth**: OAuth (Claude Pro/Max subscription) or manual API key
- **Models**: `claude-opus-4-6`, `claude-sonnet-4-20250514`, `claude-3-5-haiku-20241022`, etc.
- **Formats**: Both `/v1/messages` (native) and `/v1/chat/completions` (OpenAI-compat)

### Google Antigravity (Gemini)
- **Auth**: Google OAuth (uses Gemini/Cloud Code Assist)
- **Models**: `antigravity-gemini-3-pro`, `antigravity-gemini-3-flash`, `antigravity-gemini-2.5-pro`, `antigravity-claude-sonnet-4-5`, etc.
- **Format**: `/v1/chat/completions` (OpenAI-compat, auto-translates to Gemini API)

### OpenAI Codex (ChatGPT)
- **Auth**: OpenAI OAuth (ChatGPT Plus/Pro subscription)
- **Models**: `gpt-5.2`, `gpt-5.2-codex`, `gpt-5.1-codex`, `gpt-5.1-codex-max`, `gpt-5.1-codex-mini`, `gpt-5.1`
- **Format**: `/v1/chat/completions` (OpenAI-compat, auto-translates to Codex Responses API)

## Endpoints

| Method | Path | Format | Description |
|--------|------|--------|-------------|
| `GET` | `/` | — | Health check and provider status |
| `GET` | `/v1/models` | OpenAI | List all available models (all providers) |
| `POST` | `/v1/messages` | Anthropic | Anthropic Messages API (Anthropic provider only) |
| `POST` | `/v1/chat/completions` | OpenAI | OpenAI Chat Completions API (auto-routes by model) |

## Provider Routing

The `/v1/chat/completions` endpoint automatically routes to the correct provider based on the model name:

| Model Pattern | Provider |
|---|---|
| `antigravity-*`, `gemini-*` | Google Antigravity |
| `gpt-*`, `*codex*` | OpenAI Codex |
| `claude-*`, everything else | Anthropic Claude |

## Usage Examples

### Anthropic Claude (OpenAI format)

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

### Google Gemini

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "antigravity-gemini-2.5-flash",
    "messages": [{"role": "user", "content": "Hello"}],
    "max_tokens": 200
  }'
```

### OpenAI Codex

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "gpt-5.1-codex",
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

### Streaming

All three providers support streaming via `"stream": true`:

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "stream": true,
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

Streaming responses use the OpenAI SSE format (`data: {...}\n\n`) regardless of which provider handles the request.

### Anthropic Native Format

```bash
curl http://localhost:4000/v1/messages \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "max_tokens": 1024,
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

## Client Configuration

### Docker Container (via host.docker.internal)

```
LLM_BASE_URL=http://host.docker.internal:4000/v1
LLM_API_KEY="unused"
```

### OpenAI Python SDK

```python
from openai import OpenAI

# Anthropic
client = OpenAI(base_url="http://localhost:4000/v1", api_key="unused")
response = client.chat.completions.create(
    model="claude-opus-4-6",
    messages=[{"role": "user", "content": "Hello"}],
)

# Google Gemini
response = client.chat.completions.create(
    model="antigravity-gemini-2.5-flash",
    max_tokens=200,
    messages=[{"role": "user", "content": "Hello"}],
)

# OpenAI Codex
response = client.chat.completions.create(
    model="gpt-5.1-codex",
    messages=[{"role": "user", "content": "Hello"}],
)
```

### Anthropic Python SDK

```python
import anthropic

client = anthropic.Anthropic(base_url="http://localhost:4000", api_key="unused")
response = client.messages.create(
    model="claude-opus-4-6",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello"}],
)
```

### Cursor / Continue / Aider / OpenCode

Set the base URL to `http://localhost:4000/v1` and use any string as the API key.

```bash
# Aider
aider --openai-api-base http://localhost:4000/v1 --openai-api-key unused

# OpenCode (opencode.jsonc)
# {
#   "provider": {
#     "proxy": {
#       "type": "openai",
#       "baseURL": "http://localhost:4000/v1",
#       "apiKey": "unused"
#     }
#   }
# }
```

## Configuration

| Env Var | Default | Description |
|---------|---------|-------------|
| `PORT` | `4000` | Port to listen on |
| `HOST` | `0.0.0.0` | Bind address (`0.0.0.0` for Docker/remote access) |
| `PROXY_NO_PROMPT` | — | Set to `1` to skip interactive auth prompts (daemon mode) |

CLI flag: `--no-prompt` is equivalent to `PROXY_NO_PROMPT=1`.

## Background / Daemon Mode

To run the proxy as a background service:

```bash
# Using the helper script
./start-bg.sh

# Or manually
PROXY_NO_PROMPT=1 nohup bun server.mjs > /tmp/proxy-server.log 2>&1 &

# Check logs
tail -f /tmp/proxy-server.log

# Stop
kill $(pgrep -f "bun.*server.mjs")
```

Note: You must authenticate at least once interactively before running in daemon mode. The daemon will use saved tokens from `~/.config/claude-proxy/tokens.json`.

## Token Storage

Tokens are stored at `~/.config/claude-proxy/tokens.json`. Delete this file to force re-authentication:

```bash
rm ~/.config/claude-proxy/tokens.json
```

## Testing

```bash
# Run the unit test suite (85 tests)
bun test
```

Tests cover all format conversion functions, model routing, model normalization, JWT decoding, and request/response translation between OpenAI, Anthropic, and Gemini formats.

## How It Works

1. **Authentication**: On first run, authenticates with one or more providers via OAuth (PKCE flow) or accepts a manual API key (Anthropic only).
2. **Token management**: OAuth tokens are persisted to disk and auto-refreshed when expired.
3. **Provider routing**: The model name in each request determines which provider to use.
4. **Format translation**: All providers accept OpenAI chat/completions format. The proxy translates:
   - **Anthropic**: OpenAI messages → Anthropic Messages API, including streaming SSE translation
   - **Google**: OpenAI messages → Gemini generativeLanguage API via Antigravity wrapper
   - **OpenAI**: OpenAI messages → Codex Responses API format

### Provider-specific behaviors

**Anthropic OAuth mode:**
- Injects `Bearer` token and required OAuth beta headers
- Sets `User-Agent` to match official Claude CLI
- Appends `?beta=true` to upstream requests
- Handles tool name prefixing (`mcp_`) and stripping
- Rewrites `OpenCode` → `Claude Code` in system prompts

**Google Antigravity:**
- Uses prod endpoint with Gemini CLI headers and Antigravity project wrapping
- Endpoint fallback with deprecation message detection (prod → daily → autopush)
- Resolves project ID via `loadCodeAssist` on first auth
- Supports both Gemini native and Claude-via-Antigravity models

**OpenAI Codex:**
- Rewrites to ChatGPT backend API (`chatgpt.com/backend-api/codex/responses`)
- Extracts `chatgpt-account-id` from JWT token
- Always uses `store=false`, `stream=true` (converts SSE→JSON for non-streaming callers)
- Model name normalization (e.g., `gpt-5.1-codex-low` → `gpt-5.1-codex`)
- Requires non-empty `instructions` field (extracted from system messages)

## Requirements

- [Bun](https://bun.sh) runtime (v1.0+)

## License

MIT
