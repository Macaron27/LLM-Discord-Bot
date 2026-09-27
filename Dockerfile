# syntax=docker/dockerfile:1
# Pure-JS deps (no native modules), so the same file builds for linux/amd64 and linux/arm64.
FROM node:24-alpine

ENV NODE_ENV=production
WORKDIR /app

# Deps layer first: only rebuilt when the lockfile changes. npm cache stays out of the image.
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund

COPY src ./src

# Code stays root-owned (read-only for the bot); the process runs unprivileged.
USER node
CMD ["node", "src/index.js"]
