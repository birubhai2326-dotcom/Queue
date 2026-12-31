#!/bin/sh
# Builds the patient website. Inside Cloudflare Workers Builds it also applies
# pending D1 migrations before the new Worker goes live.
set -e
npx vite build web
if [ "$WORKERS_CI" = "1" ]; then
  npx wrangler d1 migrations apply DB --remote
fi
