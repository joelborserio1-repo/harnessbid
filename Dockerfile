# syntax=docker/dockerfile:1
# Two images from one build:
#   docker build --target web    -t harnessbid-web .     (Next.js server, port 3000)
#   docker build --target worker -t harnessbid-worker .  (engine worker; also runs migrations)
# Secrets (DATABASE_URL, BETTER_AUTH_SECRET, ...) come from the environment at run time,
# never from the image.

ARG NODE_VERSION=22.22-alpine

FROM node:${NODE_VERSION} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# NEXT_PUBLIC_* values are baked into the browser bundle at build time.
ARG NEXT_PUBLIC_BASE_PATH=""
ARG NEXT_PUBLIC_SENTRY_DSN=""
ARG NEXT_PUBLIC_CENTRIFUGO_URL=""
ENV NEXT_PUBLIC_BASE_PATH=$NEXT_PUBLIC_BASE_PATH \
    NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN \
    NEXT_PUBLIC_CENTRIFUGO_URL=$NEXT_PUBLIC_CENTRIFUGO_URL
RUN npm run build

# --- Web: the standalone Next.js server only (no dev dependencies, no source).
FROM node:${NODE_VERSION} AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public
USER app
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]

# --- Worker: TypeScript scripts run with tsx. Same image runs migrations:
#   docker run --rm harnessbid-worker npm run db:migrate
FROM node:${NODE_VERSION} AS worker
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app
COPY --from=deps --chown=app:app /app/node_modules ./node_modules
COPY --chown=app:app package.json tsconfig.json ./
COPY --chown=app:app lib ./lib
COPY --chown=app:app scripts ./scripts
COPY --chown=app:app db ./db
USER app
# tsx (not npm) is PID 1's child, so SIGTERM reaches the worker and it shuts down gracefully.
CMD ["node_modules/.bin/tsx", "scripts/engine-worker.ts"]
