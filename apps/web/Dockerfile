FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
RUN bun --filter @kipivo/i18n compile && bun --filter @kipivo/web build

FROM oven/bun:1.4.4-alpine AS runtime
WORKDIR /app/apps/web
ENV NODE_ENV=production PORT=3001
COPY --from=build /app/apps/web/.output ./.output
USER bun
EXPOSE 3001
CMD ["bun", "./.output/server/index.mjs"]
