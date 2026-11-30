// Development loop: rebuilds both web apps on change and restarts the server on change.
// The TV page is always served as its real legacy build, because that is what TVs run.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const children = []
function run(name, command, args) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' })
  const tag = (chunk) => String(chunk).split('\n').filter(Boolean).forEach((line) => console.log(`[${name}] ${line}`))
  child.stdout.on('data', tag)
  child.stderr.on('data', tag)
  child.on('exit', (code) => {
    if (code) console.log(`[${name}] exited with code ${code}`)
  })
  children.push(child)
  return child
}

run('host', 'npx', ['vite', 'build', '-c', 'vite.host.config.ts', '--watch'])
run('controller', 'npx', ['vite', 'build', '-c', 'vite.controller.config.ts', '--watch'])

// The server needs the first builds on disk before it can start.
const started = Date.now()
const wait = setInterval(() => {
  const ready = existsSync('dist/host/index.html') && existsSync('dist/controller/index.html')
  if (!ready && Date.now() - started < 120_000) return
  clearInterval(wait)
  if (!ready) {
    console.error('web builds did not appear within 2 minutes; see the output above')
    stop()
    return
  }
  run('server', process.execPath, ['--watch', '--conditions=@tvgame/source', 'server/main.ts'])
}, 300)

function stop() {
  clearInterval(wait)
  for (const child of children) child.kill()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
