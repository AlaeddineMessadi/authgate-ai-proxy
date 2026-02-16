<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/logo.svg">
  <img alt="AuthGate AI Proxy" src="assets/logo.svg" width="480">
</picture>

<br/>

**One local proxy. Three AI providers. Zero API fees.**

Use your existing Claude, Gemini, and ChatGPT subscriptions through a single OpenAI-compatible endpoint. Authenticate once, then point any client at `localhost:4000`.

---

## Why AuthGate?

You're already paying for Claude Pro, Gemini Code Assist, or ChatGPT Plus. But every time you want to use these models in your editor, CLI tool, or custom app, you're told to get an API key and pay per token — _again_.

AuthGate fixes that. It authenticates with your existing subscriptions via OAuth and exposes all three providers through a unified local API. No API keys. No extra billing. Just the subscriptions you already have.

**What you get:**
- **22 models** from 3 providers through one endpoint
- **OpenAI-compatible API** — works with any client that speaks `/v1/chat/completions`
- **Anthropic native API** — `/v1/messages` for Claude models
- **Streaming** — full SSE support for all providers
- **Auto token refresh** — authenticate once, use forever
- **Daemon mode** — run as a background service

---

## Supported Providers

| | Provider | Subscription Required | Models |
|---|---|---|---|
| ![#D97706](https://placehold.co/12x12/D97706/D97706.png) | **Anthropic Claude** | Claude Pro or Max | 4 models |
| ![#4285F4](https://placehold.co/12x12/4285F4/4285F4.png) | **Google Gemini** | Gemini / Code Assist | 11 models |
| ![#10A37F](https://placehold.co/12x12/10A37F/10A37F.png) | **OpenAI Codex** | ChatGPT Plus or Pro | 6 models |

You don't need all three. AuthGate works with **any combination** — authenticate only with the providers you have.

---

## Quick Start

### 1. Install

```bash
git clone https://github.com/AlaeddineMessadi/authgate-ai-proxy.git
cd authgate-ai-proxy
bun install
```

> **Requires [Bun](https://bun.sh) v1.1+** — install with `curl -fsSL https://bun.sh/install | bash`

### 2. Authenticate

```bash
bun start
```

On first run, choose which providers to authenticate:

```
Select provider to authenticate:

  1) Anthropic (Claude Pro/Max/API key)
  2) Google Antigravity (Gemini via Google OAuth)
  3) OpenAI Codex (ChatGPT Plus/Pro)
  4) Authenticate all providers
  5) Skip (use already saved tokens)
```

For each provider, AuthGate prints an OAuth URL. Open it in your browser, sign in, then paste the callback URL back into the terminal. That's it — tokens are saved and auto-refreshed.

### 3. Use

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'
```

Switch providers by changing the model name. Same endpoint, same format:

```bash
# Google Gemini
curl http://localhost:4000/v1/chat/completions \
  -d '{"model": "gemini-2.5-flash", "messages": [{"role":"user","content":"Hello"}]}' \
  -H "content-type: application/json"

# OpenAI
curl http://localhost:4000/v1/chat/completions \
  -d '{"model": "gpt-5.1-codex", "messages": [{"role":"user","content":"Hello"}]}' \
  -H "content-type: application/json"
```

---

## Available Models

<details>
<summary><strong>Anthropic Claude</strong> — 4 models</summary>

| Model | Description |
|-------|-------------|
| `claude-opus-4-6` | Claude Opus 4.6 (latest, most capable) |
| `claude-opus-4-20250514` | Claude Opus 4 |
| `claude-sonnet-4-20250514` | Claude Sonnet 4 |
| `claude-3-5-haiku-20241022` | Claude 3.5 Haiku (fast) |

</details>

<details>
<summary><strong>Google Gemini</strong> — 11 models (Antigravity + CLI)</summary>

**Antigravity models** (Gemini Code Assist license):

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

</details>

<details>
<summary><strong>OpenAI Codex</strong> — 7 models</summary>

| Model | Description |
|-------|-------------|
| `gpt-5.3-codex` | GPT-5.3 Codex (latest) |
| `gpt-5.2` | GPT-5.2 |
| `gpt-5.2-codex` | GPT-5.2 Codex |
| `gpt-5.1-codex` | GPT-5.1 Codex |
| `gpt-5.1-codex-max` | GPT-5.1 Codex Max |
| `gpt-5.1-codex-mini` | GPT-5.1 Codex Mini |
| `gpt-5.1` | GPT-5.1 |

</details>

---

## How Routing Works

The model name in your request determines which provider handles it:

```
                         ┌─────────────────────┐
                         │   /v1/chat/completions   │
                         └──────────┬──────────┘
                                    │
                    ┌───────────────┼───────────────┐
                    │               │               │
             claude-*, default   gemini-*,      gpt-*, *codex*
                    │          antigravity-*         │
                    ▼               ▼               ▼
              ┌──────────┐  ┌──────────────┐  ┌──────────┐
              │ Anthropic │  │    Google     │  │  OpenAI  │
              │  Claude   │  │   Gemini     │  │  Codex   │
              └──────────┘  └──────────────┘  └──────────┘
```

Google models use **dual routing**: `antigravity-*` models go through the Antigravity sandbox endpoint (for Gemini 3 and Claude-via-Google), while bare `gemini-*` models use the production Gemini CLI endpoint.

---

## API Endpoints

| Method | Path | Format | Description |
|--------|------|--------|-------------|
| `GET` | `/` | -- | Health check + provider status |
| `GET` | `/v1/models` | OpenAI | List all available models |
| `POST` | `/v1/chat/completions` | OpenAI | Chat completions (all providers) |
| `POST` | `/v1/messages` | Anthropic | Anthropic Messages API (Claude only) |

---

## Client Integration

### OpenAI Python SDK

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:4000/v1", api_key="unused")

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

### Streaming

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-opus-4-6",
    "stream": true,
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

All providers stream using the standard OpenAI SSE format (`data: {...}\n\n`).

### Cursor / Continue / Aider / OpenCode

Set the base URL to `http://localhost:4000/v1` and any string as the API key:

```bash
# Aider
aider --openai-api-base http://localhost:4000/v1 --openai-api-key unused
```

```jsonc
// OpenCode (opencode.json)
{
  "provider": {
    "proxy": {
      "type": "openai",
      "baseURL": "http://localhost:4000/v1",
      "apiKey": "unused"
    }
  }
}
```

### Docker

```env
LLM_BASE_URL=http://host.docker.internal:4000/v1
LLM_API_KEY=unused
```

The server binds to `0.0.0.0` by default so Docker containers can reach it via `host.docker.internal`.

---

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `4000` | Port to listen on |
| `HOST` | `0.0.0.0` | Bind address |
| `PROXY_NO_PROMPT` | -- | Set to `1` for daemon mode (no interactive prompts) |

CLI equivalent: `--no-prompt`

---

## Daemon Mode

Authenticate at least once interactively, then run in the background:

```bash
# Using the helper script
./start-bg.sh

# Or manually
PROXY_NO_PROMPT=1 nohup bun server.mjs > /tmp/authgate.log 2>&1 &
```

```bash
# Check logs
tail -f /tmp/authgate.log

# Stop
kill $(pgrep -f "bun.*server.mjs")
```

Tokens are persisted at `~/.config/claude-proxy/tokens.json` and auto-refreshed.

---

## Architecture

```
server.mjs                 Entry point
lib/
  constants.mjs            Ports, client IDs, endpoints, paths
  tokens.mjs               Token persistence (load/save)
  models.mjs               Provider detection, model maps, routing
  transforms.mjs           Format conversion + stream transformers
  handler.mjs              HTTP request handler
  cli.mjs                  Interactive CLI authentication
  providers/
    anthropic.mjs          Anthropic OAuth + request proxy
    google.mjs             Google dual-path (Antigravity + CLI)
    openai.mjs             OpenAI Codex OAuth + request proxy
```

### How It Works

1. **OAuth authentication** — PKCE flow for all three providers (one-time, browser-based)
2. **Token management** — tokens saved to disk, auto-refreshed on expiry
3. **Request routing** — model name determines provider
4. **Format translation** — incoming OpenAI format is translated to each provider's native API; responses are translated back to OpenAI format with streaming SSE

---

## Testing

```bash
bun test
```

93 unit tests covering format conversion, model routing, JWT decoding, and request/response translation across all three providers. Pure unit tests — no network calls, no tokens required.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, project structure, and how to add new providers.

---

## License

MIT
