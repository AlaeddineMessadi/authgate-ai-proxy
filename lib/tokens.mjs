// ═════════════════════════════════════════════════════════════════════════════
// TOKEN PERSISTENCE (multi-provider)
// ═════════════════════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { CONFIG_DIR, TOKEN_FILE } from "./constants.mjs";

// tokens = { anthropic: {...}, google: {...}, openai: {...} }
export let tokens = {};

export function loadTokens() {
  try {
    if (existsSync(TOKEN_FILE)) {
      const data = JSON.parse(readFileSync(TOKEN_FILE, "utf-8"));
      // Migrate old single-provider format
      if (data.access || data.refresh || data.type === "api_key") {
        return { anthropic: data };
      }
      return data;
    }
  } catch {
    // corrupted
  }
  return {};
}

export function saveTokens() {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
}

// Initialize on import
tokens = loadTokens();
