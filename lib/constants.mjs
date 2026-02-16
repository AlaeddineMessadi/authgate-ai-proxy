// ═════════════════════════════════════════════════════════════════════════════
// CONFIG CONSTANTS
// ═════════════════════════════════════════════════════════════════════════════

import { join } from "path";
import { homedir } from "os";

export const PORT = parseInt(process.env.PORT || "4000", 10);
export const HOST = process.env.HOST || "0.0.0.0";
export const CONFIG_DIR = join(homedir(), ".config", "claude-proxy");
export const TOKEN_FILE = join(CONFIG_DIR, "tokens.json");
export const TOOL_PREFIX = "mcp_";

// ── Anthropic ────────────────────────────────────────────────────────────────

export const ANTHROPIC_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
export const ANTHROPIC_API = "https://api.anthropic.com";
export const ANTHROPIC_TOKEN_ENDPOINT = "https://console.anthropic.com/v1/oauth/token";
export const ANTHROPIC_REDIRECT_URI = "https://console.anthropic.com/oauth/code/callback";

// ── Google Antigravity ───────────────────────────────────────────────────────

export const GOOGLE_CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
export const GOOGLE_CLIENT_SECRET = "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";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REDIRECT_URI = "http://localhost:51121/oauth-callback";
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
];
export const GOOGLE_ENDPOINT_DAILY = "https://daily-cloudcode-pa.sandbox.googleapis.com";
export const GOOGLE_ENDPOINT_PROD = "https://cloudcode-pa.googleapis.com";
export const GOOGLE_ENDPOINT_AUTOPUSH = "https://autopush-cloudcode-pa.sandbox.googleapis.com";
export const GOOGLE_DEFAULT_PROJECT_ID = "rising-fact-p41fc";

// ── OpenAI Codex ─────────────────────────────────────────────────────────────

export const OPENAI_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OPENAI_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
export const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const OPENAI_REDIRECT_URI = "http://localhost:1455/auth/callback";
export const OPENAI_SCOPE = "openid profile email offline_access";
export const CODEX_BASE_URL = "https://chatgpt.com/backend-api";
