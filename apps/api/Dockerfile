FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
RUN bun --filter @kipivo/i18n compile && bun --filter @kipivo/api build

FROM oven/bun:1.4.4-alpine AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY apps/mobile/bun-patches/ apps/mobile/bun-patches/
COPY packages/ ./packages/
RUN bun install --production --frozen-lockfile --ignore-scripts --filter @kipivo/api --filter @kipivo/agent-runtime --filter @kipivo/db --filter @kipivo/env --filter @kipivo/i18n --filter @kipivo/protocol

FROM oven/bun:1.4.4-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 KIPIVO_STORAGE_DIR=/data
COPY --from=dependencies /app/ /app/
COPY --from=build /app/packages/i18n/generated /app/packages/i18n/generated
COPY --from=build /app/apps/api/src /app/apps/api/src
COPY --from=build /app/apps/api/dist /app/apps/api/dist
COPY apps/api/docker-entrypoint.sh /usr/local/bin/kipivo-api-entrypoint
RUN chmod 755 /usr/local/bin/kipivo-api-entrypoint \
  && apk add --no-cache su-exec ffmpeg && mkdir /data \
  && kipivo-api-entrypoint sh -ec 'test "$(id -u)" -ne 0 && test -w /data'
ENTRYPOINT ["kipivo-api-entrypoint"]
EXPOSE 3000
CMD ["bun", "apps/api/dist/index.js"]
