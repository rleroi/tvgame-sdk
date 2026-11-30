// Checks TV (host) stylesheets against the TV-safe CSS subset. Run by `npm run lint`.
//
// Floor is Chromium 53 (2018 Samsung and LG TVs). CSS cannot be polyfilled, and a TV shows a broken
// layout silently, so anything newer than the floor is rejected here. Phone stylesheets are not checked.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** [pattern, what it is, first Chromium version that has it] */
const BANNED = [
  [/(^|[;{\s])(row-|column-)?gap\s*:/, 'gap (flexbox gap needs 84; use margins)', 84],
  [/display\s*:\s*(inline-)?grid/, 'CSS grid', 57],
  [/grid-(template|area|column|row|auto)/, 'CSS grid', 57],
  [/aspect-ratio\s*:/, 'aspect-ratio', 88],
  [/\bclamp\(/, 'clamp()', 79],
  [/(^|[^-\w])(min|max)\(/, 'min() / max()', 79],
  [/(^|[;{\s])inset(-inline|-block)?\s*:/, 'inset', 87],
  [/:(is|where|has|focus-visible|focus-within)\b/, 'newer selector (:is, :where, :has, :focus-visible, :focus-within)', 60],
  [/position\s*:\s*sticky/, 'position: sticky', 56],
  [/backdrop-filter/, 'backdrop-filter', 76],
  [/(margin|padding|border)-(inline|block)/, 'logical properties', 69],
  [/place-(items|content|self)/, 'place-* shorthands', 59],
  [/#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{4}\b(?![0-9a-fA-F])/, 'hex colour with alpha', 62],
  [/rgba?\([^,)]*\s[^,)]*\)/, 'space-separated rgb() syntax', 65],
  [/\b\d*\.?\d+(dvh|svh|lvh|dvw|svw|lvw)\b/, 'dynamic viewport units', 108],
  [/@(container|layer|property)\b/, '@container / @layer / @property', 99],
  [/color-mix\(|oklch\(|oklab\(/, 'newer colour functions', 111],
  [/conic-gradient\(/, 'conic-gradient', 69],
  [/overflow\s*:\s*clip/, 'overflow: clip', 90],
  [/&\s*[.:#[>+~]/, 'CSS nesting', 112],
]

function tvStylesheets() {
  const files = [path.join(root, 'packages/ui/src/host.css')]
  for (const name of readdirSync(path.join(root, 'examples'))) files.push(path.join(root, 'examples', name, 'src/host.css'))
  return files
}

const problems = []
let checked = 0
for (const file of tvStylesheets()) {
  let css
  try {
    css = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  checked++
  // Blank out comments but keep line breaks, so reported line numbers stay right.
  const lines = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')).split('\n')
  lines.forEach((line, index) => {
    for (const [pattern, what, since] of BANNED) {
      if (pattern.test(line)) problems.push(`${path.relative(root, file)}:${index + 1}: ${what} needs Chromium ${since}+: ${line.trim()}`)
    }
  })
}

if (problems.length > 0) {
  console.error(`check-tv-css: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`check-tv-css: ${checked} TV stylesheets stay within the Chromium 53 subset`)
