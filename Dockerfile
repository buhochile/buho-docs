FROM node:21-alpine AS base
LABEL org.opencontainers.image.source="https://github.com/buhochile/buho-docs"

FROM base AS builder

WORKDIR /app

# The Nx daemon cannot start in a container build and its failure surfaces as a project graph error.
ENV NX_DAEMON=false

COPY . .

RUN npm install -g pnpm
RUN pnpm install --frozen-lockfile
# The server imports @docmost/editor-ext but Nx has no dependency edge for it, so building it first
# avoids a race in `pnpm build` where the server compiles before editor-ext/dist exists.
RUN pnpm editor-ext:build
RUN pnpm build

FROM base AS installer

RUN apk add --no-cache curl bash

WORKDIR /app

# Copy apps
COPY --from=builder /app/apps/server/dist /app/apps/server/dist
COPY --from=builder /app/apps/client/dist /app/apps/client/dist
COPY --from=builder /app/apps/server/package.json /app/apps/server/package.json

# Copy packages
COPY --from=builder /app/packages/editor-ext/dist /app/packages/editor-ext/dist
COPY --from=builder /app/packages/editor-ext/package.json /app/packages/editor-ext/package.json

# Copy root package files
COPY --from=builder /app/package.json /app/package.json
COPY --from=builder /app/pnpm*.yaml /app/

# Copy patches
COPY --from=builder /app/patches /app/patches

RUN npm install -g pnpm

RUN chown -R node:node /app

USER node

RUN pnpm install --frozen-lockfile --prod

RUN mkdir -p /app/data/storage

VOLUME ["/app/data/storage"]

EXPOSE 3000

CMD ["pnpm", "start"]
