// Phone page: registers the controller side of each game and hands them to the SDK's controller shell.
import { controller as flap } from '@tvgame/example-flap/controller'
import { controller as pictionary } from '@tvgame/example-pictionary/controller'
import { controller as quiz } from '@tvgame/example-quiz/controller'
import { controller as reaction } from '@tvgame/example-reaction/controller'
import { controller as snakes } from '@tvgame/example-snakes/controller'
import { installErrorReporter } from '@tvgame/ui'
import { ControllerShell } from '@tvgame/ui/controller'
import { render } from 'preact'
import '@tvgame/ui/controller.css'
import '@tvgame/example-quiz/controller.css'
import '@tvgame/example-pictionary/controller.css'
import '@tvgame/example-reaction/controller.css'
import '@tvgame/example-snakes/controller.css'
import '@tvgame/example-flap/controller.css'

installErrorReporter({ url: '/api/clientlog', app: 'controller' })

// The QR code opens /j/ABCD; a phone that typed the address arrives at /j/ and enters the code by hand.
const code = /^\/j\/([^/]+)/.exec(location.pathname)?.[1]

render(
  <ControllerShell
    games={{ quiz, pictionary, snakes, reaction, flap }}
    code={code ? decodeURIComponent(code) : undefined}
    onCode={(next) => history.replaceState(null, '', next ? `/j/${next}` : '/j/')}
  />,
  document.getElementById('app')!,
)
