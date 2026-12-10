# ReChord on the web. Fetches ReChord (github.com/dabestakoh/ReChord), adds
# the hosted app from this repository (hosted/, overlay/), builds the player,
# and runs the small server that serves it (hosted/server/server.mjs).

FROM node:22-bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build

# Which ReChord to build: a branch, tag or commit.
ARG RECHORD_REF=main
RUN git init -q rechord \
 && git -C rechord remote add origin https://github.com/dabestakoh/ReChord.git \
 && git -C rechord fetch -q --depth 1 origin "$RECHORD_REF" \
 && git -C rechord checkout -q FETCH_HEAD \
 && echo "ReChord at $(git -C rechord rev-parse --short HEAD): $(git -C rechord log -1 --format=%s)"

COPY overlay overlay
COPY hosted hosted
RUN node overlay/prepare.mjs rechord

WORKDIR /build/rechord/web
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
RUN corepack enable && pnpm install --no-frozen-lockfile

# Optional: ReChord's Listen Together server (https://…). Without it Listen Together is off.
ARG VITE_PARTY_SERVER_URL=
RUN node hosted/scripts/build.mjs

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=10000
WORKDIR /app
COPY --from=build /build/rechord/web/hosted/www ./www
COPY --from=build /build/rechord/web/hosted/server ./server
USER node
EXPOSE 10000
CMD ["node", "server/server.mjs"]
