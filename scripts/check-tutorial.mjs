// Keeps the documentation honest. Run by `npm run lint`.
//
// In docs/*.md, a code block that follows a marker such as
//     <!-- from: examples/reaction/src/logic.ts -->
// must appear, character for character, somewhere in that file. A tutorial whose code has
// drifted from the code that is tested is worse than no tutorial.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const docs = path.join(root, 'docs')
const MARKED_BLOCK = /<!-- from: ([^\s>]+) -->\s*\n```[a-z]*\n([\s\S]*?)\n```/g

const problems = []
let checked = 0

for (const name of readdirSync(docs).filter((file) => file.endsWith('.md'))) {
  const text = readFileSync(path.join(docs, name), 'utf8')
  for (const match of text.matchAll(MARKED_BLOCK)) {
    const [, file, snippet] = match
    const line = text.slice(0, match.index).split('\n').length
    const where = `docs/${name}:${line}`
    let source
    try {
      source = readFileSync(path.join(root, file), 'utf8')
    } catch {
      problems.push(`${where}: quotes ${file}, which does not exist`)
      continue
    }
    checked++
    if (source.includes(snippet)) continue

    // Say where the two part ways: find the snippet's first line in the file, then walk down.
    const wanted = snippet.split('\n')
    const actual = source.split('\n')
    const start = actual.indexOf(wanted[0])
    if (start < 0) {
      problems.push(`${where}: first line of the block is not in ${file}: ${wanted[0].trim().slice(0, 80)}`)
      continue
    }
    const offset = wanted.findIndex((wantedLine, index) => actual[start + index] !== wantedLine)
    problems.push(
      `${where}: block differs from ${file} at its line ${offset + 1}\n      doc:  ${wanted[offset]}\n      file: ${actual[start + offset] ?? '(end of file)'}`,
    )
  }
}

if (problems.length > 0) {
  console.error(`check-tutorial: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`check-tutorial: ${checked} quoted code blocks match the files they come from`)
