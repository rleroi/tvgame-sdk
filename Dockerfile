# syntax=docker/dockerfile:1

# ---- build: compile the packages and both web apps --------------------------
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.base.json ./
COPY packages packages
COPY examples examples
COPY apps apps
# Listed as a workspace, so npm needs its manifest; its tests are not part of the image.
COPY e2e/package.json e2e/package.json
RUN npm ci
RUN npm run build
RUN npm prune --omit=dev

# ---- run: the demo server, as an unprivileged user --------------------------
FROM node:24-alpine
ENV NODE_ENV=production \
    PORT=8080 \
    LOG_DIR=/home/node/logs
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
# Workspace packages are symlinked from node_modules, so their folders must exist at the same paths.
COPY --from=build /app/packages packages
COPY --from=build /app/examples examples
COPY --from=build /app/apps/demo/package.json apps/demo/package.json
COPY --from=build /app/apps/demo/dist apps/demo/dist
COPY --from=build /app/apps/probe/public apps/probe/public
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "apps/demo/dist/server/main.js"]
