FROM node:22.23.5-alpine3.24 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json tsconfig.server.json tsconfig.web.json vite.config.ts ./
COPY shared ./shared
COPY server ./server
COPY web ./web
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22.23.5-alpine3.24
ENV NODE_ENV=production \
    COCKPIT_DATA_DIR=/data/projects \
    COCKPIT_LISTEN_HOST=0.0.0.0 \
    COCKPIT_LISTEN_PORT=4790 \
    COCKPIT_STATIC_DIR=/app/dist/web
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 4790
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null --header "Host: 127.0.0.1:4790" http://127.0.0.1:4790/api/health || exit 1
CMD ["node", "dist/server/server/src/main.js"]
