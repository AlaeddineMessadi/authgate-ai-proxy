#!/bin/bash
# Start the proxy server in background mode
cd "$(dirname "$0")"
exec bun server.mjs --background --no-prompt "$@"
