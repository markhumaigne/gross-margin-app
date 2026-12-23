# syntax=docker/dockerfile:1
# Images for deploy/compose.yaml. Build from the repository root: the workspaces share one lockfile.
#   migrate  applies the Prisma migrations, then exits
#   api      the NestJS API on port 3000
#   web      nginx: the Angular build, with /api forwarded to the API

ARG NODE_IMAGE=node:24-bookworm-slim
# The base image's package managers, with packages of their own. The two Node images that are
# deployed don't use them once they are built, so they are removed there.
ARG PACKAGE_MANAGERS="/usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*"

# ---- API ----

FROM ${NODE_IMAGE} AS api-deps
# Debian's fixes since the base image was built. The Prisma CLI (generate, migrate deploy) needs OpenSSL.
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/prisma.config.ts backend/
COPY frontend/package.json frontend/
COPY backend/prisma backend/prisma
RUN npm ci -w backend --no-audit --no-fund

FROM api-deps AS migrate
ARG PACKAGE_MANAGERS
RUN rm -rf $PACKAGE_MANAGERS
USER node
WORKDIR /app/backend
# As "npm run db:deploy", without npm.
CMD ["../node_modules/.bin/prisma", "migrate", "deploy"]

FROM api-deps AS api-build
COPY shared shared
COPY backend backend
RUN npm run build -w backend

FROM ${NODE_IMAGE} AS api
ARG PACKAGE_MANAGERS
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
# As in api-deps. Node itself stays at the image's version.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
# The Prisma client is compiled into dist, so the Prisma CLI is not needed here. It and TypeScript
# are optional peers of @prisma/client as well as dev dependencies, so only --omit=optional keeps
# them (and what they pull in) out of the image.
RUN npm ci -w backend --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force && rm -rf $PACKAGE_MANAGERS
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
# A mistake in the settings stops the build instead of the site.
RUN nginx -t
COPY --from=web-build /app/frontend/dist/browser /usr/share/nginx/html
