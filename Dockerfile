# Stage 1: Build Frontend (React + Vite)
FROM node:22-bookworm-slim AS web-builder
WORKDIR /build/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Build Backend (TypeScript -> ESM)
FROM node:22-bookworm-slim AS server-builder
WORKDIR /build/server
COPY server/package*.json ./
RUN npm ci
COPY server/ ./
RUN npm run build

# Stage 3: Hardened Production Runtime (Node 22 + FFmpeg + tini + non-root UID 1000)
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends tini ffmpeg p7zip-full ca-certificates tzdata \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=512"
ENV PORT=3000
ENV DOWNLOAD_DIR=/downloads
ENV DATA_DIR=/app/data
ENV WEB_DIST_DIR=/app/public

COPY --chown=node:node server/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node --from=server-builder /build/server/dist ./dist
COPY --chown=node:node --from=web-builder /build/web/dist ./public

RUN mkdir -p /app/data /downloads && chown -R node:node /app /downloads

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
