#!/bin/bash
# Start the proxy server in background, auto-answering "n" to prompts
cd "$(dirname "$0")"
export PROXY_NO_PROMPT=1
exec bun server.mjs "$@"
