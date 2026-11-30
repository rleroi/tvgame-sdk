// Enforces the SDK's coupling rules. Run by `npm run lint`.
//
//  1. A package imports only what its package.json declares (npm hoisting would otherwise hide a missing entry).
//  2. Layering: protocol and game depend on nothing; server on protocol + game; client on protocol; ui on protocol + client.
//     No SDK package imports an example or an app.
//  3. A game's view files never import its logic or its secret data, not even as types: they use the contract module.
//  4. Relative imports stay inside their own package.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Workspace packages each SDK package may import at runtime. Tests may add devDependencies. */
const LAYERS = {
  '@tvgame/protocol': [],
  '@tvgame/game': [],
  '@tvgame/server': ['@tvgame/protocol', '@tvgame/game'],
  '@tvgame/client': ['@tvgame/protocol'],
  '@tvgame/ui': ['@tvgame/protocol', '@tvgame/client'],
}
/** In a game package: files that run in browsers, and files that must stay on the server. */
const VIEW_FILE = /^(host|controller|draw)\.tsx?$/
const SERVER_ONLY = /^\.\/(logic|questions|words)(\.tsx?)?$/

const problems = []

function sourceFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'test-results') continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx|mjs)$/.test(name) && !name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function importsOf(code) {
  const found = []
  const patterns = [/\bfrom\s+['"]([^'"]+)['"]/g, /\bimport\s+['"]([^'"]+)['"]/g, /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g]
  // Comments can mention imports in prose; drop them before matching.
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (const pattern of patterns) for (const match of stripped.matchAll(pattern)) found.push(match[1])
  return found
}

function packageNameOf(specifier) {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

const workspaces = []
for (const group of ['packages', 'examples', 'apps']) {
  for (const name of readdirSync(path.join(root, group))) {
    const dir = path.join(root, group, name)
    try {
      workspaces.push({ group, dir, manifest: JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) })
    } catch {
      /* not a package */
    }
  }
}

for (const { group, dir, manifest } of workspaces) {
  const runtime = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])
  const dev = new Set(Object.keys(manifest.devDependencies ?? {}))
  for (const file of sourceFiles(dir)) {
    const relative = path.relative(root, file)
    const base = path.basename(file)
    const isTest = /\.test\.tsx?$/.test(base) || /(^|\/)testing\.ts$/.test(relative)
    const isConfig = /(^|\/)(vite\.[\w.]+|playwright)\.config\.ts$/.test(relative) || relative.includes('/scripts/')
    for (const specifier of importsOf(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) {
        const target = path.resolve(path.dirname(file), specifier)
        if (target !== dir && !target.startsWith(dir + path.sep)) problems.push(`${relative}: relative import "${specifier}" leaves its package`)
        if (group === 'examples' && VIEW_FILE.test(base) && SERVER_ONLY.test(specifier)) {
          problems.push(`${relative}: view code imports server-only "${specifier}"; use ./contract instead`)
        }
        continue
      }
      if (specifier.startsWith('node:') || builtinModules.includes(specifier)) continue
      const name = packageNameOf(specifier)
      if (name === manifest.name) continue
      const declared = runtime.has(name) || ((isTest || isConfig) && (dev.has(name) || ['vitest', 'vite', '@vitejs/plugin-legacy', '@playwright/test'].includes(name)))
      if (!declared) problems.push(`${relative}: imports "${name}", which ${manifest.name} does not declare`)
      const allowed = LAYERS[manifest.name]
      if (allowed && name.startsWith('@tvgame/') && !allowed.includes(name) && !isTest) {
        problems.push(`${relative}: ${manifest.name} must not depend on ${name} (allowed: ${allowed.join(', ') || 'nothing'})`)
      }
    }
  }
}

if (problems.length > 0) {
  console.error(`check-deps: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`check-deps: ${workspaces.length} packages follow the dependency rules`)
