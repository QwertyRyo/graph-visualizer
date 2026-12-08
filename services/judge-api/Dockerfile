# judge-api: the judge's HTTP front (Cloud Run in production).
# Build from the repository root:  docker build -f services/judge-api/Dockerfile .

FROM node:24-bookworm-slim AS bundle
WORKDIR /repository
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
# the origins of the app and its sandbox site, shared with src/domain/sandbox
COPY sandbox/site.ts ./sandbox/site.ts
COPY services ./services
RUN node services/build.mjs judge-api

FROM node:24-bookworm-slim
ENV NODE_ENV=production
COPY --from=bundle /repository/services/judge-api/dist/index.cjs /app/index.cjs
USER node
EXPOSE 8080
CMD ["node", "/app/index.cjs"]
