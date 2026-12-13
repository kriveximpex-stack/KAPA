#!/usr/bin/env bash
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Install Node.js 22.16+ from https://nodejs.org, then run npm ci."; exit 1; }
test -d node_modules/google-auth-library || { echo "Run npm ci in this folder first."; exit 1; }
( sleep 1; (xdg-open http://localhost:4000 || open http://localhost:4000) >/dev/null 2>&1 ) &
node --env-file-if-exists=.env dashboard/server.js
