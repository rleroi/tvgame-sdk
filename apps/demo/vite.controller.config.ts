import { defaultClientConditions, defineConfig } from 'vite'

/** Phone page. Phones run current browsers, so this is a normal modern build, served under /j/. */
export default defineConfig({
  root: 'controller',
  base: '/j/',
  resolve: { conditions: ['@tvgame/source', ...defaultClientConditions] },
  // Set here rather than through tsconfig, so every .tsx file in every workspace package compiles the same way.
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: {
    outDir: '../dist/controller',
    emptyOutDir: true,
  },
})
