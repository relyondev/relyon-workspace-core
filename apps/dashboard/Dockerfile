FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY services/gateway/package.json services/gateway/
COPY services/mock/package.json services/mock/
COPY apps/dashboard/package.json apps/dashboard/
RUN npm ci -w apps/dashboard
COPY apps/dashboard apps/dashboard
RUN npm run build -w apps/dashboard

FROM node:22-alpine
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /app/apps/dashboard/.next/standalone ./
COPY --from=build /app/apps/dashboard/.next/static apps/dashboard/.next/static
USER node
CMD ["node", "apps/dashboard/server.js"]
