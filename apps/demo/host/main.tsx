// TV page: registers the host side of each game and hands them to the SDK's host shell.
import { host as flap } from '@tvgame/example-flap/host'
import { host as pictionary } from '@tvgame/example-pictionary/host'
import { host as quiz } from '@tvgame/example-quiz/host'
import { host as reaction } from '@tvgame/example-reaction/host'
import { host as snakes } from '@tvgame/example-snakes/host'
import { installErrorReporter } from '@tvgame/ui'
import { HostShell } from '@tvgame/ui/host'
import { render } from 'preact'
import '@tvgame/ui/host.css'
import '@tvgame/example-quiz/host.css'
import '@tvgame/example-pictionary/host.css'
import '@tvgame/example-reaction/host.css'
import '@tvgame/example-snakes/host.css'
import '@tvgame/example-flap/host.css'

// TV browsers have no devtools: uncaught errors are posted to the server log instead.
installErrorReporter({ url: '/api/clientlog', app: 'host' })

const debug = /[?&]debug=1(&|$)/.test(location.search)

render(<HostShell title="tvgame demo" games={{ quiz, pictionary, snakes, reaction, flap }} debug={debug} />, document.getElementById('app')!)
