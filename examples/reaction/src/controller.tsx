import type { ControllerGame } from '@tvgame/client'
import { preactGame } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import type { ReactionContract, ReactionPlayerView } from './contract.ts'

function messageOf(view: ReactionPlayerView): string {
  if (view.phase === 'final') return 'Game over'
  if (view.status === 'tooEarly') return 'Too early. You sit this round out'
  if (view.status === 'tapped') return `${view.ms} ms`
  return view.phase === 'play' ? 'Tap when the TV turns green' : 'No tap'
}

function ReactionController({ game, view }: GameProps<ReactionContract, 'player'>): JSX.Element {
  const tap = (): void => void game.act('tap', { round: view.round })
  const canTap = view.phase === 'play' && view.status === 'ready'

  return (
    <div class="rxc">
      <p class="rxc-message" role="status">
        {messageOf(view)}
      </p>
      <button
        type="button"
        class="rxc-button"
        disabled={!canTap}
        // Act on touch-down. Waiting for the finger to lift, as a click does, would add to the reaction time.
        onPointerDown={tap}
        // A click with detail 0 came from the keyboard, so no pointer press went before it.
        onClick={(event) => {
          if (event.detail === 0) tap()
        }}
      >
        Tap
      </button>
      <p class="rxc-score">{view.score} points</p>
    </div>
  )
}

export const controller: ControllerGame<ReactionContract> = preactGame(ReactionController)
