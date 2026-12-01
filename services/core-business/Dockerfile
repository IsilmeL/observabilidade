# Build with the repository root as context:
#   docker build -f services/core-business/Dockerfile .
# No --platform: each machine builds for its native architecture (arm64 or amd64).

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/otel-common/package.json packages/otel-common/
COPY packages/service-kit/package.json packages/service-kit/
COPY services/core-business/package.json services/core-business/
RUN npm ci --no-audit --no-fund --include-workspace-root \
      --workspace=packages/otel-common --workspace=packages/service-kit \
      --workspace=services/core-business
COPY packages/otel-common/ packages/otel-common/
COPY packages/service-kit/ packages/service-kit/
COPY services/core-business/ services/core-business/
RUN npm run build --workspace=packages/otel-common \
 && npm run build --workspace=packages/service-kit \
 && npm run build --workspace=services/core-business

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/otel-common/package.json packages/otel-common/
COPY packages/service-kit/package.json packages/service-kit/
COPY services/core-business/package.json services/core-business/
RUN npm ci --no-audit --no-fund --omit=dev \
      --workspace=packages/otel-common --workspace=packages/service-kit \
      --workspace=services/core-business \
 && npm cache clean --force
COPY --from=build /app/packages/otel-common/dist packages/otel-common/dist
COPY --from=build /app/packages/service-kit/dist packages/service-kit/dist
COPY --from=build /app/services/core-business/dist services/core-business/dist
WORKDIR /app/services/core-business
USER node
EXPOSE 3002
CMD ["node", "--import", "./dist/instrumentation.js", "./dist/index.js"]
