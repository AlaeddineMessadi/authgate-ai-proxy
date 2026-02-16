# AuthGate AI Proxy

A local OAuth proxy server that authenticates with **Anthropic Claude**, **Google Antigravity (Gemini)**, and **OpenAI Codex (ChatGPT)** via OAuth and serves requests through a unified **OpenAI-compatible** API. Use your existing subscriptions (Claude Pro/Max, Google AI/Gemini Code Assist, ChatGPT Plus/Pro) without paying per-token API fees.

Run it once, authenticate, and point any client at `http://localhost:4000`.

## Prerequisites

Before running AuthGate, you need an active account with at least one of these providers:

| Provider | What You Need | Sign Up |
|----------|--------------|---------|
| **Anthropic Claude** | Claude Pro or Max subscription | [console.anthropic.com](https://console.anthropic.com) |
| **Google Gemini** | Google account with Gemini / Code Assist access | [ai.google.dev](https://ai.google.dev) |
| **OpenAI ChatGPT** | ChatGPT Plus or Pro subscription | [chat.openai.com](https://chat.openai.com) |

You don't need all three. AuthGate works with any combination of providers. Authenticate with the ones you have.

## Quick Start

### 1. Install

```bash
git clone https://github.com/AlaeddineMessadi/authgate-ai-proxy.git
cd authgate-ai-proxy
bun install
```

### 2. Authenticate

```bash
bun start
```

On first run, you'll be prompted to authenticate with one or more providers:

```
Select provider to authenticate:

  1) Anthropic (Claude Pro/Max/API key)
  2) Google Antigravity (Gemini via Google OAuth)
  3) OpenAI Codex (ChatGPT Plus/Pro)
  4) Authenticate all providers
  5) Skip (use already saved tokens)
```

For each provider, AuthGate prints an OAuth URL. Copy it, open it in your browser, sign in, and paste the callback URL back. Tokens are saved to `~/.config/claude-proxy/tokens.json` and auto-refreshed on subsequent runs.

### 3. Use

```bash
# The proxy is now running on http://localhost:4000
# Point any OpenAI-compatible client at it:

curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'
```

## Available Models

### Anthropic Claude

| Model | Description |
|-------|-------------|
| `claude-opus-4-6` | Claude Opus 4.6 (latest) |
| `claude-opus-4-20250514` | Claude Opus 4 |
| `claude-sonnet-4-20250514` | Claude Sonnet 4 |
| `claude-3-5-haiku-20241022` | Claude 3.5 Haiku (fast) |

### Google Gemini (Antigravity + CLI)

**Antigravity models** (require Gemini Code Assist license):

| Model | Description |
|-------|-------------|
| `antigravity-gemini-3-pro` | Gemini 3 Pro with thinking |
| `antigravity-gemini-3-flash` | Gemini 3 Flash with thinking |
| `antigravity-claude-sonnet-4-5` | Claude Sonnet 4.5 via Google |
| `antigravity-claude-opus-4-5-thinking` | Claude Opus 4.5 with thinking via Google |
| `antigravity-claude-opus-4-6-thinking` | Claude Opus 4.6 with thinking via Google |

**Gemini CLI models** (standard Google account):

| Model | Description |
|-------|-------------|
| `gemini-2.5-pro` | Gemini 2.5 Pro |
| `gemini-2.5-flash` | Gemini 2.5 Flash |
| `gemini-2.5-flash-lite` | Gemini 2.5 Flash Lite |
| `gemini-2.0-flash` | Gemini 2.0 Flash |
| `gemini-3-pro-preview` | Gemini 3 Pro (preview) |
| `gemini-3-flash-preview` | Gemini 3 Flash (preview) |

### OpenAI Codex (ChatGPT)

| Model | Description |
|-------|-------------|
| `gpt-5.2` | GPT-5.2 |
| `gpt-5.2-codex` | GPT-5.2 Codex |
| `gpt-5.1-codex` | GPT-5.1 Codex |
| `gpt-5.1-codex-max` | GPT-5.1 Codex Max |
| `gpt-5.1-codex-mini` | GPT-5.1 Codex Mini |
| `gpt-5.1` | GPT-5.1 |

## Endpoints

| Method | Path | Format | Description |
|--------|------|--------|-------------|
| `GET` | `/` | -- | Health check and provider status |
| `GET` | `/v1/models` | OpenAI | List all available models |
| `POST` | `/v1/messages` | Anthropic | Anthropic Messages API (Claude only) |
| `POST` | `/v1/chat/completions` | OpenAI | Chat Completions API (all providers) |

## Provider Routing

The `/v1/chat/completions` endpoint automatically routes to the correct provider based on the model name:

| Model Pattern | Provider |
|---|---|
| `antigravity-*`, `gemini-*` | Google (Antigravity or CLI) |
| `gpt-*`, `*codex*` | OpenAI Codex |
| `claude-*`, everything else | Anthropic Claude |

## Usage Examples

### Anthropic Claude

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
    "model": "antigravity-gemini-3-flash",
    "messages": [{"role": "user", "content": "Hello"}],
    "max_tokens": 500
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

All providers support streaming via `"stream": true`. Responses use the standard OpenAI SSE format (`data: {...}\n\n`):

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "stream": true,
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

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

### OpenAI Python SDK

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:4000/v1", api_key="unused")

# Any provider works with the same client:
response = client.chat.completions.create(
    model="claude-opus-4-6",  # or "gemini-2.5-flash", "gpt-5.1-codex"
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

### Docker Container

```
LLM_BASE_URL=http://host.docker.internal:4000/v1
LLM_API_KEY="unused"
```

### Cursor / Continue / Aider / OpenCode

Set the base URL to `http://localhost:4000/v1` and use any string as the API key:

```bash
# Aider
aider --openai-api-base http://localhost:4000/v1 --openai-api-key unused

# OpenCode (opencode.json)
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
| `PROXY_NO_PROMPT` | -- | Set to `1` to skip interactive auth prompts (daemon mode) |

CLI flag: `--no-prompt` is equivalent to `PROXY_NO_PROMPT=1`.

## Background / Daemon Mode

You must authenticate at least once interactively before running in daemon mode. The daemon will use saved tokens from `~/.config/claude-proxy/tokens.json`.

```bash
# Using the helper script
./start-bg.sh

# Or manually
PROXY_NO_PROMPT=1 nohup bun server.mjs > /tmp/authgate.log 2>&1 &

# Check logs
tail -f /tmp/authgate.log

# Stop
kill $(pgrep -f "bun.*server.mjs")
```

## Token Storage

Tokens are stored at `~/.config/claude-proxy/tokens.json`. Delete this file to force re-authentication:

```bash
rm ~/.config/claude-proxy/tokens.json
```

## Testing

```bash
bun test
```

93 tests covering format conversion, model routing, model normalization, JWT decoding, and request/response translation between OpenAI, Anthropic, and Gemini formats.

## How It Works

1. **Authentication**: On first run, authenticates with one or more providers via OAuth (PKCE flow) or accepts a manual API key (Anthropic only).
2. **Token management**: OAuth tokens are persisted to disk and auto-refreshed when expired.
3. **Provider routing**: The model name in each request determines which provider handles it.
4. **Format translation**: All providers accept OpenAI chat/completions format. The proxy translates to each provider's native API format and translates responses back.

### Google Dual Routing

Google models use two separate paths:

- **Antigravity** (`antigravity-*` prefix): Routes to the daily sandbox endpoint with Antigravity headers. Required for Gemini 3 models and Claude-via-Google models.
- **Gemini CLI** (bare `gemini-*` prefix): Routes to the production endpoint with Gemini CLI headers. Used for Gemini 2.x and `*-preview` models.

## Architecture

```
lib/
  constants.mjs           Config constants (ports, client IDs, endpoints)
  tokens.mjs              Token persistence (load/save)
  models.mjs              Provider detection, model maps, routing logic
  transforms.mjs          Format conversions and stream transformers
  providers/
    anthropic.mjs          Anthropic OAuth and proxy
    google.mjs             Google Antigravity/CLI OAuth and proxy
    openai.mjs             OpenAI Codex OAuth and proxy
  handler.mjs             HTTP request handler
  cli.mjs                 Interactive CLI authentication
server.mjs                Entry point (re-exports for testing)
server.test.mjs           Unit tests (93 tests)
```

## Requirements

- [Bun](https://bun.sh) runtime (v1.0+)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, coding standards, and how to add new providers.

## License

MIT
