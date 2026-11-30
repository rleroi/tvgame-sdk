import type { GameContract, GameDefinition } from './types.ts'

export { GameSession } from './session.ts'
export { invalid, v } from './validate.ts'
export type { Infer, Invalid, Validator } from './validate.ts'
export type {
  ActionContext,
  ActionDefinition,
  AnyGame,
  AttachOutput,
  Audience,
  ClientRef,
  GameContext,
  GameContract,
  GameDefinition,
  Keys,
  Output,
  Player,
  Recipient,
  SessionOptions,
  SessionSnapshot,
  SetupContext,
  StreamOptions,
  Target,
  ViewContext,
} from './types.ts'

const GAME_ID = /^[a-z0-9][a-z0-9-]{0,31}$/

/**
 * Declares a game. Checks the definition's shape once, at startup, and returns it unchanged.
 *
 * `C` is the game's contract (shared with its views), `S` its server-side state.
 */
export function defineGame<C extends GameContract, S>(definition: GameDefinition<C, S>): GameDefinition<C, S> {
  const fail = (problem: string): never => {
    throw new TypeError(`defineGame(${JSON.stringify(definition.id)}): ${problem}`)
  }
  if (typeof definition.id !== 'string' || !GAME_ID.test(definition.id)) {
    fail('id must be 1-32 characters of lowercase letters, digits and dashes')
  }
  const { min, max } = definition.players
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) {
    fail('players.min and players.max must be integers with 1 <= min <= max')
  }
  if (typeof definition.setup !== 'function') fail('setup must be a function')
  if (typeof definition.views?.host !== 'function' || typeof definition.views?.player !== 'function') {
    fail('views.host and views.player must be functions')
  }
  for (const [name, action] of Object.entries(definition.actions as Record<string, { input?: unknown; run?: unknown }>)) {
    if (typeof action?.input !== 'function' || typeof action?.run !== 'function') {
      fail(`action "${name}" needs an input validator and a run function`)
    }
  }
  for (const [name, handler] of Object.entries(definition.timers ?? {})) {
    if (typeof handler !== 'function') fail(`timer "${name}" must be a function`)
  }
  return definition
}
