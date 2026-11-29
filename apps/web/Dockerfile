FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
RUN bun --filter @kipivo/i18n compile && bun --filter @kipivo/web build

FROM oven/bun:1.4.4-alpine AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/ ./packages/
RUN bun install --production --frozen-lockfile --ignore-scripts --filter @kipivo/web --filter '@kipivo/*' --filter '!@kipivo/api' --filter '!@kipivo/mobile' --filter '!@kipivo/desktop'

FROM oven/bun:1.4.4-alpine AS runtime
WORKDIR /app/apps/web
ENV NODE_ENV=production PORT=3001
COPY --from=dependencies /app/ /app/
COPY --from=build /app/apps/web/dist ./dist
COPY --from=build /app/apps/web/serve.ts ./serve.ts
USER bun
EXPOSE 3001
CMD ["bun", "serve.ts"]
