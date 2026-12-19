#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../worker/private"
npx wrangler deploy --config wrangler.jsonc
