// Checks the built web apps. Run `npm run build` first, then `npm run check:bundles`.
//
//  1. The TV bundle parses as ES2016: nothing newer than Chromium 53 can run survived the build.
//  2. The TV bundle does not call browser APIs that old TV engines lack and that cannot be polyfilled by the build.
//  3. No bundle sent to a browser contains quiz questions or pictionary words. Those live on the server only.
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WORDS } from '../examples/pictionary/src/words.ts'
import { QUESTIONS } from '../examples/quiz/src/questions.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'apps/demo/dist')
const problems = []

function assets(app) {
  const dir = path.join(dist, app, 'assets')
  try {
    return readdirSync(dir).map((name) => path.join(dir, name))
  } catch {
    console.error(`check-bundles: ${path.relative(root, dir)} is missing. Run "npm run build" first.`)
    process.exit(1)
  }
}

// 1. Syntax level of the TV bundle.
const hostScripts = assets('host').filter((file) => file.endsWith('.js'))
const syntax = spawnSync('npx', ['es-check', 'es2016', ...hostScripts], { cwd: root, encoding: 'utf8' })
if (syntax.status !== 0) problems.push(`TV bundle is not ES2016:\n${(syntax.stdout + syntax.stderr).trim()}`)

// 2. Runtime APIs the TV floor does not have. The polyfill chunk is core-js and is skipped: it names many APIs it feature-detects.
const MISSING_ON_OLD_TVS = [
  'ResizeObserver',
  'IntersectionObserver',
  'AbortController',
  'structuredClone',
  'requestIdleCallback',
  'BroadcastChannel',
  'replaceChildren',
  'getCoalescedEvents',
  'queueMicrotask',
]
for (const file of hostScripts.filter((name) => !path.basename(name).startsWith('polyfills'))) {
  const code = readFileSync(file, 'utf8')
  for (const api of MISSING_ON_OLD_TVS) {
    if (new RegExp(`\\b${api}\\b`).test(code)) problems.push(`${path.relative(root, file)} uses ${api}, which Chromium 53 lacks`)
  }
}

// 3. Secrets.
const secrets = [...QUESTIONS.map((question) => question.text), ...WORDS]
for (const app of ['host', 'controller']) {
  for (const file of assets(app)) {
    const code = readFileSync(file, 'utf8')
    const leaked = secrets.filter((secret) => code.includes(JSON.stringify(secret)) || code.includes(`'${secret}'`) || (secret.includes(' ') && code.includes(secret)))
    if (leaked.length > 0) problems.push(`${path.relative(root, file)} contains server-only game data: ${leaked.slice(0, 3).join(', ')}`)
  }
}

if (problems.length > 0) {
  console.error(`check-bundles: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`check-bundles: TV bundle is ES2016 and avoids missing APIs; ${secrets.length} secret strings appear in no bundle`)
