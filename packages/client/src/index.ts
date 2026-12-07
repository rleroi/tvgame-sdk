export { connect, LINK_BAD_MS, LINK_SLOW_MS } from './client.ts'
export type {
  LinkQuality,
  ClientError,
  ClientEvents,
  ConnectOptions,
  GameView,
  RoomClient,
  RoomState,
  Status,
  StorageLike,
  TimerApi,
  WebSocketConstructor,
  WebSocketLike,
} from './client.ts'
export { Emitter } from './emitter.ts'
export { createGameHandle } from './handle.ts'
export type { ClientContract, ControllerGame, DisposableGameHandle, GameClient, GameHandle, HostGame, ViewOf } from './handle.ts'
export type { ErrorCode, GameInfo, JoinInfo, PlayerInfo, Role, RoomPhase } from '@tvgame/protocol'
