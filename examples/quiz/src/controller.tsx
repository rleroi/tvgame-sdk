import type { ControllerGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import type { QuizContract } from './contract.ts'

const LETTERS = ['A', 'B', 'C', 'D']

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

function QuizController({ game, view }: GameProps<QuizContract, 'player'>): JSX.Element {
  const seconds = useCountdown(game, view.phase === 'question' ? view.endsAt : null)

  if (view.phase === 'final') {
    return (
      <div class="quizc quizc-center">
        <p class="quizc-big">
          {ordinal(view.rank)} of {view.of}
        </p>
        <p>{view.score} points</p>
      </div>
    )
  }

  if (view.phase === 'reveal') {
    const right = view.picked === view.correct
    return (
      <div class={`quizc quizc-center ${right ? 'quizc-right' : 'quizc-wrong'}`}>
        <p class="quizc-big">{view.picked === null ? 'Too slow' : right ? 'Correct' : 'Wrong'}</p>
        <p>
          Answer: {LETTERS[view.correct]}. {view.choices[view.correct]}
        </p>
        <p>
          {view.gained > 0 ? `+${view.gained}, ` : ''}
          {view.score} points
        </p>
      </div>
    )
  }

  return (
    <div class="quizc">
      <p class="quizc-status" role="status">
        {view.picked === null ? `Pick an answer. ${seconds}s left` : `Locked in: ${LETTERS[view.picked]}`}
      </p>
      <div class="quizc-choices">
        {view.choices.map((choice, index) => (
          <button
            key={index}
            type="button"
            class={`quizc-choice quizc-choice-${index}${view.picked === index ? ' quizc-picked' : ''}`}
            disabled={view.picked !== null}
            onClick={() => game.act('answer', { q: view.index, choice: index })}
          >
            <span class="quizc-letter">{LETTERS[index]}</span>
            <span>{choice}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export const controller: ControllerGame<QuizContract> = preactGame(QuizController)
