import legacy from '@vitejs/plugin-legacy'
import { defaultClientConditions, defineConfig } from 'vite'

/**
 * TV page. Built legacy-only for old TV engines: floor Chromium 53 (2018 Samsung and LG sets).
 * No modern chunks are emitted, so every TV runs the same code we test against.
 */
export const TV_TARGETS = ['chrome >= 53']

export default defineConfig({
  root: 'host',
  base: '/',
  // Resolve workspace packages to their TypeScript sources, so no package build is needed first.
  resolve: { conditions: ['@tvgame/source', ...defaultClientConditions] },
  // Set here rather than through tsconfig, so every .tsx file in every workspace package compiles the same way.
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  plugins: [legacy({ targets: TV_TARGETS, renderModernChunks: false })],
  build: {
    outDir: '../dist/host',
    emptyOutDir: true,
    cssTarget: 'chrome53',
  },
})
