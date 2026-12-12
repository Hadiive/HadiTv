#!/usr/bin/env bash
# NEXUS+ on your own Mac/Linux computer (needs Docker Desktop or Docker Engine running).
set -euo pipefail
cd "$(dirname "$0")"
docker version >/dev/null 2>&1 || { echo "Start Docker Desktop first: https://www.docker.com/products/docker-desktop/"; exit 1; }
if [ ! -f .env ]; then
  docker run --rm -it -e NEXUS_DEFAULT_MODE=2 -v "$PWD":/w -w /w node:22-slim node scripts/setup.mjs
fi
echo "Building and starting (first time: 5-15 minutes)..."
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
echo "Ready: http://localhost:8080"
(command -v open >/dev/null && open http://localhost:8080) || (command -v xdg-open >/dev/null && xdg-open http://localhost:8080) || true
echo "To stop: docker compose -f docker-compose.yml -f docker-compose.local.yml stop"
