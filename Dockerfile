# syntax=docker/dockerfile:1.7
# ---------- build stage ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# Optional corporate/proxy CA for registry access:  docker build --secret id=npm_ca,src=/path/ca.crt .
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund
COPY server ./server
COPY web ./web
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

# ---------- runtime stage ----------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_DIR=/var/lib/rsc/storage
WORKDIR /app
RUN groupadd --system rsc && useradd --system --gid rsc --home /app rsc \
 && mkdir -p /var/lib/rsc/storage && chown -R rsc:rsc /var/lib/rsc
COPY --from=build --chown=rsc:rsc /app/package.json ./package.json
COPY --from=build --chown=rsc:rsc /app/node_modules ./node_modules
COPY --from=build --chown=rsc:rsc /app/server/dist ./server/dist
COPY --from=build --chown=rsc:rsc /app/server/migrations ./server/migrations
COPY --from=build --chown=rsc:rsc /app/web/dist ./web/dist
USER rsc
EXPOSE 3000
VOLUME ["/var/lib/rsc/storage"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
