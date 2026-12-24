FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY services/gateway/package.json services/gateway/
COPY services/mock/package.json services/mock/
COPY apps/dashboard/package.json apps/dashboard/
RUN npm ci -w services/gateway
COPY services/gateway services/gateway
RUN npm run build -w services/gateway && npm prune --omit=dev -w services/gateway

FROM node:22-alpine
ENV NODE_ENV=production MANIFEST_DIR=/app/integrations MIGRATION_DIR=/app/services/gateway/migrations
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/services/gateway services/gateway
COPY integrations integrations
USER node
CMD ["node", "services/gateway/dist/main.js"]
