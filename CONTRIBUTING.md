# Contributing to AuthGate AI Proxy

Thanks for your interest in contributing! This guide covers the basics.

## Prerequisites

- [Bun](https://bun.sh/) v1.1+ (runtime and test runner)
- An active subscription with at least one supported provider (Anthropic, Google, or OpenAI) for manual testing

## Getting Started

```bash
git clone git@github.com:AlaeddineMessadi/authgate-ai-proxy.git
cd authgate-ai-proxy
bun install
```

## Project Structure

```
server.mjs              # Entry point (~99 lines, thin wrapper)
lib/
  constants.mjs         # Config: ports, client IDs, endpoints, paths
  tokens.mjs            # Token persistence (load/save)
  models.mjs            # Provider detection, model maps, ALL_MODELS
  transforms.mjs        # OpenAI <-> Anthropic format conversion & stream transformers
  handler.mjs           # HTTP request handler
  cli.mjs               # Interactive CLI authentication
  providers/
    anthropic.mjs       # Anthropic OAuth + proxy logic
    google.mjs          # Google dual-path (Antigravity + Gemini CLI) OAuth + proxy
    openai.mjs          # OpenAI Codex OAuth + proxy
server.test.mjs         # Unit tests (93 tests)
start-bg.sh             # Helper: start server in background (PROXY_NO_PROMPT=1)
```

## Running

```bash
# Start the server (interactive — prompts for OAuth)
bun run server.mjs

# Start in background / daemon mode (no auth prompts)
PROXY_NO_PROMPT=1 bun run server.mjs
# or
bun run server.mjs --no-prompt
```

## Running Tests

```bash
bun test
```

All 93 tests should pass. Tests are pure unit tests — no network calls, no tokens required.

## How the Proxy Works

1. User authenticates with providers via OAuth (browser-based, one-time)
2. Tokens are persisted to `~/.config/claude-proxy/tokens.json`
3. Incoming requests to `http://localhost:4000` are routed by model name:
   - `claude-*` / default → Anthropic
   - `antigravity-*` / `gemini-*` → Google (dual routing: Antigravity daily vs Gemini CLI prod endpoints)
   - `gpt-*` / `*codex*` → OpenAI
4. Requests are transformed to each provider's native format, proxied, and responses are streamed back

## Making Changes

### Adding a New Provider

1. Create `lib/providers/<name>.mjs` with `authenticate()` and `proxy()` exports
2. Add provider detection to `detectProvider()` in `lib/models.mjs`
3. Add models to `ALL_MODELS` in `lib/models.mjs`
4. Wire into `lib/handler.mjs` request routing
5. Add token handling in `lib/cli.mjs`
6. Add tests in `server.test.mjs`

### Modifying Request/Response Transforms

All format conversions live in `lib/transforms.mjs`:
- `toAnthropicFormat()` / `toOpenAIFormat()` — request body transforms
- `AnthropicToOpenAIStream` / `GoogleToOpenAIStream` / `CodexToOpenAIStream` — streaming response transformers

### Adding Models

Update `ALL_MODELS` in `lib/models.mjs`. For Google, also check whether the model needs the Antigravity (daily) or Gemini CLI (prod) endpoint — see `isAntigravityModel()` and `resolveGoogleModel()`.

## Code Style

- ES modules (`.mjs` extension, `"type": "module"`)
- No TypeScript, no build step — plain JavaScript
- No external dependencies beyond `@openauthjs/openauth` (used only for OpenAI PKCE)
- Keep modules focused: one responsibility per file
- Prefer explicit over clever

## Commit Messages

Follow conventional commits:

- `feat:` — new feature
- `fix:` — bug fix
- `refactor:` — code restructuring (no behavior change)
- `test:` — adding or updating tests
- `docs:` — documentation changes

## Submitting Changes

1. Fork the repo
2. Create a feature branch (`git checkout -b feat/my-feature`)
3. Make your changes and add tests
4. Run `bun test` — all tests must pass
5. Commit with a descriptive message
6. Open a pull request against `main`

## Security Notes

- **Never commit tokens or credentials.** The token file (`~/.config/claude-proxy/tokens.json`) is user-local and must never be checked in.
- OAuth client IDs/secrets in `lib/constants.mjs` are public (they're embedded in the official CLI clients we're compatible with). This is by design.
- Report security issues privately — do not open public issues for vulnerabilities.
