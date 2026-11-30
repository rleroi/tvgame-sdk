import type { HostGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { ReactionContract, ReactionResult } from './contract.ts'

function timeOf(result: ReactionResult): string {
  if (result.ms !== null) return `${result.ms} ms`
  return result.tooEarly ? 'too early' : 'no tap'
}

function ReactionHost({ game, view }: GameProps<ReactionContract, 'host'>): JSX.Element {
  const seconds = useCountdown(game, view.phase === 'result' ? view.nextAt : null)

  // Flash when someone jumps the gun. The event is only a cue: who is out is in the view,
  // so a TV that misses the event (it was reconnecting, say) still shows the right thing.
  const [flash, setFlash] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = game.onEvent('falseStart', () => {
      setFlash(true)
      clearTimeout(timer)
      timer = setTimeout(() => setFlash(false), 400)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [game])

  if (view.phase === 'final') {
    return (
      <div class="rx">
        <div class="rx-head">Final scores</div>
        <ol class="rx-list">
          {view.scores.map((entry) => (
            <li key={entry.name} class="rx-row">
              <span class="rx-name">{entry.name}</span>
              <span class="rx-points">{entry.score}</span>
            </li>
          ))}
        </ol>
      </div>
    )
  }

  if (view.phase === 'result') {
    return (
      <div class="rx">
        <div class="rx-head">
          Round {view.round} of {view.rounds}
        </div>
        <ol class="rx-list">
          {view.results.map((result) => (
            <li key={result.name} class="rx-row">
              <span class="rx-name">{result.name}</span>
              <span class="rx-time">{timeOf(result)}</span>
              <span class="rx-points">{result.points > 0 ? `+${result.points}` : ''}</span>
            </li>
          ))}
        </ol>
        <div class="rx-foot">{view.round < view.rounds ? `Next round in ${seconds}` : `Final scores in ${seconds}`}</div>
      </div>
    )
  }

  return (
    <div class="rx">
      <div class="rx-head">
        Round {view.round} of {view.rounds}
      </div>
      <div class={`rx-light rx-light-${view.phase}${flash ? ' rx-light-flash' : ''}`} data-testid="reaction-light">
        {view.phase === 'go' ? 'TAP!' : 'Wait for green'}
      </div>
      <div class="rx-foot">
        {view.tooEarly.length > 0 ? `Too early: ${view.tooEarly.join(', ')}` : `${view.tapped} of ${view.players} tapped`}
      </div>
    </div>
  )
}

export const host: HostGame<ReactionContract> = preactGame(ReactionHost)
