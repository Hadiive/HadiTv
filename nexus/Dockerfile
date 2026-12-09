# syntax=docker/dockerfile:1.7
# NEXUS+ — one image: Fastify server + built web app (Activity / web / PWA).

FROM node:22-trixie-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
RUN pnpm build \
 && pnpm --filter @nexus/server deploy --prod --legacy /out \
 && cp -r apps/server/dist /out/dist \
 && cp -r apps/web/dist /out/web

FROM node:22-trixie-slim AS runtime
# postgresql-client-17 (Debian 13): pg_dump / pg_restore / psql for built-in backups; must be >= the DB server's major version.
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-17 tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 WEB_DIST=/app/web MEDIA_DIR=/data/media BACKUP_DIR=/data/backups TRUST_PROXY=true
WORKDIR /app
COPY --from=build --chown=node:node /out /app
RUN mkdir -p /data/media /data/backups && chown -R node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/index.js"]
