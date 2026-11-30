// Builds the LG webOS package (.ipk) for the tvgame host screen.
//
//   npm run package -w @tvgame/webos -- --url=http://192.168.1.20:8787/
//
// --url is the address of the game server as the TV can reach it. It is baked into the package.
// Add ?debug=1 to it to get the host screen's debug panel on the TV.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = path.join(here, 'app')
const out = path.join(here, 'dist')
const staged = path.join(out, 'app')

const given = process.argv.slice(2).find((arg) => arg.startsWith('--url='))?.slice('--url='.length) ?? process.env.TVGAME_URL
if (!given) {
  console.error('Missing server address. Example:\n  npm run package -w @tvgame/webos -- --url=http://192.168.1.20:8787/')
  process.exit(1)
}
let server
try {
  server = new URL(given)
} catch {
  console.error(`"${given}" is not a URL. It should look like http://192.168.1.20:8787/`)
  process.exit(1)
}
if (server.protocol !== 'http:' && server.protocol !== 'https:') {
  console.error(`The server address must start with http:// or https://, got ${server.protocol}`)
  process.exit(1)
}
if (['localhost', '127.0.0.1', '[::1]'].includes(server.hostname)) {
  console.error(`"${server.hostname}" would point at the TV itself. Use this computer's address on the local network.`)
  process.exit(1)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(staged, { recursive: true })
cpSync(source, staged, { recursive: true })

// The address lands inside a single-quoted JavaScript string in an HTML page: escape for both.
const embedded = JSON.stringify(server.href).slice(1, -1).replace(/'/g, "\\'").replace(/</g, '\\x3c')
const shell = path.join(staged, 'index.html')
const html = readFileSync(shell, 'utf8')
if (!html.includes("'__TVGAME_URL__'")) {
  console.error('app/index.html no longer contains the __TVGAME_URL__ placeholder')
  process.exit(1)
}
writeFileSync(shell, html.replace("'__TVGAME_URL__'", `'${embedded}'`))

const manifest = JSON.parse(readFileSync(path.join(staged, 'appinfo.json'), 'utf8'))
console.log(`Staged ${manifest.id} ${manifest.version} for server ${server.href}`)

// Package with LG's CLI: a globally installed one if present, otherwise fetched through npx.
const direct = spawnSync('ares-package', ['--version'], { encoding: 'utf8' })
const [command, prefix] = direct.status === 0 ? ['ares-package', []] : ['npx', ['--yes', '-p', '@webos-tools/cli', 'ares-package']]
const packed = spawnSync(command, [...prefix, '--no-minify', staged, '-o', out], { stdio: 'inherit' })
const ipk = packed.status === 0 ? readdirSync(out).find((name) => name.endsWith('.ipk')) : undefined

if (!ipk) {
  console.error(
    [
      '',
      'Packaging did not produce an .ipk.',
      "LG's CLI (@webos-tools/cli) is known to fail on some Node versions; Node 22 works.",
      `The app folder is ready at ${path.relative(process.cwd(), staged)}. Package it yourself with:`,
      `  ares-package --no-minify ${path.relative(process.cwd(), staged)} -o ${path.relative(process.cwd(), out)}`,
    ].join('\n'),
  )
  process.exit(1)
}

const file = path.join(out, ipk)
console.log(
  [
    '',
    `Package: ${file}`,
    '',
    'Install on the TV (device "tv" set up once with ares-setup-device):',
    `  ares-install --device tv ${file}`,
    `  ares-launch --device tv ${manifest.id}`,
    'or open the .ipk with webOS Dev Manager.',
  ].join('\n'),
)
