# syntax=docker/dockerfile:1
# Multi-stage build: compile in a full image, ship only what's needed to run.
# The same image runs every role (web / worker / scheduler) and migrations.

ARG NODE_IMAGE=node:24-alpine

# ---- build: install all deps (incl. TypeScript) and compile to dist/ ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: same as our local allowScripts denials (esbuild, msgpackr-extract
# both work without them). It also means no compiler toolchain is needed in the image.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# ---- prod-deps: runtime dependencies only (no TypeScript, Vitest, Biome...) ----
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ---- runtime: small final image ----
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Files stay owned by root, but the process runs as the unprivileged `node` user:
# if the app is ever compromised, it can't modify its own code or the system.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
# Run node directly (not via `npm start`) so SIGTERM reaches our shutdown handler.
ENTRYPOINT ["node"]
CMD ["dist/main.js", "--role=web"]
