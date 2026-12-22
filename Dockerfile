# syntax=docker/dockerfile:1
# Images for deploy/compose.yaml. Build from the repository root: the workspaces share one lockfile.
#   migrate  applies the Prisma migrations, then exits
#   api      the NestJS API on port 3000
#   web      nginx: the Angular build, with /api forwarded to the API

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- API ----

FROM ${NODE_IMAGE} AS api-deps
# The Prisma CLI (generate, migrate deploy) needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/prisma.config.ts backend/
COPY frontend/package.json frontend/
COPY backend/prisma backend/prisma
RUN npm ci -w backend --no-audit --no-fund

FROM api-deps AS migrate
USER node
WORKDIR /app/backend
CMD ["npm", "run", "db:deploy"]

FROM api-deps AS api-build
COPY shared shared
COPY backend backend
RUN npm run build -w backend

FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
# The Prisma client is compiled into dist, so the Prisma CLI is not needed here. It and TypeScript
# are optional peers of @prisma/client as well as dev dependencies, so only --omit=optional keeps
# them (and what they pull in) out of the image.
RUN npm ci -w backend --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=api-build /app/backend/dist backend/dist
USER node
WORKDIR /app/backend
EXPOSE 3000
CMD ["node", "dist/backend/src/main.js"]

# ---- Web ----

FROM ${NODE_IMAGE} AS web-build
ENV NG_CLI_ANALYTICS=false
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w frontend --no-audit --no-fund
COPY shared shared
COPY frontend frontend
RUN npm run build -w frontend

FROM nginx:stable-alpine AS web
# Alpine's fixes since the base image was built. nginx itself stays at the image's version.
RUN apk upgrade --no-cache
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/frontend/dist/browser /usr/share/nginx/html
