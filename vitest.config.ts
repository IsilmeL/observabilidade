import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Load the shared package from source, so its coverage is measured and tests don't need a build first.
    alias: [
      { find: /^@proto\/otel-common\/logger$/, replacement: fileURLToPath(new URL('./packages/otel-common/src/logger.ts', import.meta.url)) },
      { find: /^@proto\/otel-common$/, replacement: fileURLToPath(new URL('./packages/otel-common/src/index.ts', import.meta.url)) },
    ],
  },
  test: {
    // One child process per test file: each service module keeps its state (balance, rate windows) per file.
    pool: 'forks',
    env: { LOG_LEVEL: 'silent' },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['packages/*/src/**/*.ts', 'services/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.ts', '**/*.test.tsx'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts', 'services/*/src/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.test.ts'],
          // The files share one live stack (credits, rate limit), so they run one at a time.
          fileParallelism: false,
          testTimeout: 90_000,
          hookTimeout: 90_000,
        },
      },
    ],
  },
});
