# Build with the repository root as context:
#   docker build -f services/external-provider/Dockerfile .
# No --platform: each machine builds for its native architecture (arm64 or amd64).

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/otel-common/package.json packages/otel-common/
COPY packages/service-kit/package.json packages/service-kit/
COPY services/external-provider/package.json services/external-provider/
RUN npm ci --no-audit --no-fund --include-workspace-root \
      --workspace=packages/otel-common --workspace=packages/service-kit \
      --workspace=services/external-provider
COPY packages/otel-common/ packages/otel-common/
COPY packages/service-kit/ packages/service-kit/
COPY services/external-provider/ services/external-provider/
RUN npm run build --workspace=packages/otel-common \
 && npm run build --workspace=packages/service-kit \
 && npm run build --workspace=services/external-provider

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/otel-common/package.json packages/otel-common/
COPY packages/service-kit/package.json packages/service-kit/
COPY services/external-provider/package.json services/external-provider/
RUN npm ci --no-audit --no-fund --omit=dev \
      --workspace=packages/otel-common --workspace=packages/service-kit \
      --workspace=services/external-provider \
 && npm cache clean --force
COPY --from=build /app/packages/otel-common/dist packages/otel-common/dist
COPY --from=build /app/packages/service-kit/dist packages/service-kit/dist
COPY --from=build /app/services/external-provider/dist services/external-provider/dist
WORKDIR /app/services/external-provider
USER node
EXPOSE 3004
CMD ["node", "--import", "./dist/instrumentation.js", "./dist/index.js"]
