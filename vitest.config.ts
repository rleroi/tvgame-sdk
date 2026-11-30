import { defineConfig } from 'vitest/config'

// Tests run against package sources (the "@tvgame/source" export condition), so no build is needed first.
export default defineConfig({
  resolve: { conditions: ['@tvgame/source'] },
  ssr: { resolve: { conditions: ['@tvgame/source'] } },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'examples/*/src/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    environment: 'node',
  },
})
