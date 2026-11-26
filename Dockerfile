# syntax=docker/dockerfile:1
FROM node:24-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:24-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
# Migrations ship with the image: the readiness probe refuses traffic until the
# schema this build depends on is present.
COPY --from=build /app/migrations ./migrations
# The demo client is served by the API itself, so it is same-origin and needs
# neither a build step nor CORS.
COPY --from=build /app/harness ./harness
USER node
EXPOSE 3000
CMD ["node", "dist/main"]
