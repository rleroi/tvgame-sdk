import type { HostGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import type { QuizContract, QuizScore } from './contract.ts'

const LETTERS = ['A', 'B', 'C', 'D']

function Scores({ scores, limit }: { scores: QuizScore[]; limit: number }): JSX.Element {
  return (
    <ol class="quiz-scores">
      {scores.slice(0, limit).map((entry, place) => (
        <li key={entry.id} class="quiz-score">
          <span class="quiz-score-place">{place + 1}</span>
          <span class="quiz-score-name">{entry.name}</span>
          {entry.gained > 0 && <span class="quiz-score-gain">+{entry.gained}</span>}
          <span class="quiz-score-points">{entry.score}</span>
        </li>
      ))}
    </ol>
  )
}

function QuizHost({ game, view }: GameProps<QuizContract, 'host'>): JSX.Element {
  const seconds = useCountdown(game, view.phase === 'question' ? view.endsAt : null)

  if (view.phase === 'final') {
    return (
      <div class="quiz">
        <div class="quiz-head">
          <span class="quiz-progress">Final scores</span>
        </div>
        <div class="quiz-final">
          <Scores scores={view.scores} limit={8} />
        </div>
      </div>
    )
  }

  const revealed = view.phase === 'reveal'
  return (
    <div class="quiz">
      <div class="quiz-head">
        <span class="quiz-progress">
          Question {view.index + 1} of {view.total}
        </span>
        {view.phase === 'question' && (
          <span class={`quiz-timer${seconds <= 5 ? ' quiz-timer-low' : ''}`} data-testid="quiz-timer">
            {seconds}
          </span>
        )}
      </div>
      <div class="quiz-question" data-testid="quiz-question">
        {view.question}
      </div>
      <div class="quiz-body">
        <div class="quiz-choices">
          {view.choices.map((choice, index) => {
            const state = !revealed ? '' : index === view.correct ? ' quiz-choice-right' : ' quiz-choice-wrong'
            return (
              <div key={index} class={`quiz-choice quiz-choice-${index}${state}`}>
                <span class="quiz-letter">{LETTERS[index]}</span>
                <span class="quiz-choice-text">{choice}</span>
                {revealed && <span class="quiz-count">{view.counts[index]}</span>}
              </div>
            )
          })}
        </div>
        {revealed && (
          <div class="quiz-side">
            <Scores scores={view.scores} limit={6} />
          </div>
        )}
      </div>
      <div class="quiz-foot">
        {view.phase === 'question' ? `${view.answered} of ${view.players} answered` : `Answer: ${LETTERS[view.correct]}`}
      </div>
    </div>
  )
}

export const host: HostGame<QuizContract> = preactGame(QuizHost)
