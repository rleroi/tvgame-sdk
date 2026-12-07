# tvgame wire protocol, version 1

How a TV host screen and phone controllers talk to the room server. The TypeScript types in
`packages/protocol/src/index.ts` are the source of truth; this page explains them. Any language
with WebSocket and JSON can implement a client.

## Transport

- One WebSocket per client, by default at `/ws`.
- Text frames only. Each frame is one JSON object with a string field `t` (the message type).
- A client may send at most 16 KiB per frame and, by default, 30 messages per second (burst 60).
- The server closes a connection that sends nothing for 30 seconds. The reference client pings every
  2 seconds; a phone in a running game pings every second, and every 100 ms while its link shows slow
  answers and its player is using the controls (see "Keeping a phone's radio awake" in the README).
- A connection must send `create`, `join` or `resume` within 10 seconds of opening.

## Roles

- **host**: the TV. Opens a room and shows it. A room may have several host connections (extra screens).
- **player**: a phone. Joins a room by its 4-letter code.

The first player to join is the **VIP** and controls the lobby (pick game, start, end, remove players).
Host connections may send the same lobby commands. If the VIP stays offline for 20 seconds, the role
passes to another connected player.

## Client to server

| `t` | Fields | Who | Meaning |
| --- | --- | --- | --- |
| `create` | `v` | host | Open a new room. |
| `join` | `v`, `code`, `name` | player | Join a room. `code` is matched case-insensitively. |
| `resume` | `v`, `code`, `token` | either | Reattach after a reconnect or page reload. |
| `lobby` | `a: "selectGame"`, `game` | host, VIP | Pick the game for the next round. |
| `lobby` | `a: "start"` | host, VIP | Start the selected game. |
| `lobby` | `a: "end"` | host, VIP | End the running game and return to the lobby. |
| `lobby` | `a: "kick"`, `player` | host, VIP | Remove a player from the room. |
| `act` | `a`, `p` (optional) | player | Game action `a` with payload `p`. The game validates `p`. |
| `ping` | `c` | either | Liveness and clock sync. `c` is the client clock in ms. |

`v` is the protocol version the client speaks. The server accepts the current version and the previous one.

## Server to client

| `t` | Fields | Meaning |
| --- | --- | --- |
| `welcome` | `v`, `role`, `code`, `token`, `playerId` (players), `join`, `games`, `s` | Reply to create, join and resume. Store `code` and `token` to resume later. |
| `room` | `code`, `phase`, `game`, `players` | Room state. Sent on every change. `phase` is `lobby` or `playing`. |
| `view` | `g`, `s`, `d` | Full snapshot of this client's view of game `g`. `s` is the server clock in ms. |
| `evt` | `g`, `e`, `d` | Transient game event `e`. Never replayed. |
| `stream` | `g`, `n`, `r` (optional), `d` | Items `d` appended to stream `n`. `r: 1` means: drop what you have first. |
| `pong` | `c`, `s` | Echo of a ping's `c`, plus the server clock `s`. |
| `err` | `code`, `msg` | Something was refused. `msg` is written for the person holding the device. |

`join` in `welcome` is `{ url, qr }`: the address a phone opens, and the same address as a QR code,
one string of `0` and `1` per row (`1` = dark). The TV draws the QR from this and needs no QR library.

`players` entries are `{ id, name, connected, vip, playing }`. `playing` is false for someone who joined
mid-game when the game does not allow late joins; they wait for the next round.

## The three ways game data reaches a client

1. **View** (`view`). A small JSON snapshot, computed by the game separately for the host and for each
   player. It is always complete: the newest view replaces the previous one. Secrets go only into the
   views of clients allowed to see them. Views are resent after every reconnect.
2. **Event** (`evt`). A one-off message such as "play the correct-answer sound". Lossy by design: a client
   that is offline, or too slow, simply misses it. Never use an event for something that must arrive.
3. **Stream** (`stream`). An append-only log the server keeps for the running game, for data that grows
   and is too big to resend whole on each change (pictionary strokes). On every attach the server sends
   the full log in one frame with `r: 1`. A client keeps its copy consistent by this rule: on `r: 1`,
   discard everything for that stream and start from `d`; otherwise append `d`.

Order is guaranteed within one connection, across all three.

## Clock

Timers run on the server. Views carry deadlines as server times (for example `endsAt`). A client turns a
deadline into a countdown by estimating the server clock: `server now ≈ local now + offset`, where
`offset = s + rtt / 2 - local now` from a `pong`, keeping the sample with the smallest round trip.
`welcome.s` and `view.s` give a first estimate before any pong. TV clocks are often wrong by seconds;
never compare a deadline with the local clock directly.

## Reconnecting

1. On any disconnect, reconnect with backoff (0.5 s, 1 s, 2 s, 4 s, then 5 s) and send `resume` with the
   stored `code` and `token`.
2. The server replies `welcome`, `room`, then the current `view` and each stream in full (`r: 1`).
3. A player who resumes while their old connection is still open replaces it; the old one is closed with
   code 4001.
4. If `resume` fails with `BAD_TOKEN` or `ROOM_NOT_FOUND`: a host opens a new room with `create`; a player
   sends `join` with their name again. A seat whose player is offline is given back to whoever joins with
   the same name.

The server keeps a room for 10 minutes after its last connection closes, and for at most 3 hours.

## Errors

`err.code` is one of:

| Code | When |
| --- | --- |
| `BAD_MESSAGE` | Frame was not valid for this protocol. Repeated offences close the connection. |
| `BAD_VERSION` | Client version is not supported. Web clients should reload to update. |
| `BAD_STATE` | Message does not fit the current state (for example `act` before joining). |
| `BAD_TOKEN` | `resume` token unknown. |
| `ROOM_NOT_FOUND` | No room with that code. |
| `ROOM_FULL` | Room has its maximum of players, or of screens. |
| `NAME_TAKEN` | Another connected player has that name. |
| `NAME_INVALID` | Name is empty after cleaning. |
| `NOT_ALLOWED` | Lobby command from someone who is neither host nor VIP. |
| `UNKNOWN_GAME` | `selectGame` with an unknown id, or `start` with no game selected. |
| `PLAYER_COUNT` | Too few or too many players for the selected game. |
| `RATE_LIMITED` | Too many messages, rooms or failed joins. Wait and retry. |
| `SERVER_FULL` | Room limit reached. |
| `KICKED` | This player was removed. The connection closes; do not reconnect. |
| `ROOM_CLOSED` | The room ended. The connection closes. |

Game actions that are invalid, unknown, or arrive between rounds are dropped without a reply: a tap may
legitimately race the end of a round.

## Close codes

| Code | Meaning |
| --- | --- |
| 4000 | No handshake within 10 seconds. |
| 4001 | Replaced by a newer connection for the same player. |
| 4002 | Idle: nothing received for 30 seconds. |
| 4003 | Kicked. |
| 4004 | Room closed. |
| 4005 | Too many malformed messages. |
| 4008 | Too slow: the outgoing backlog kept growing. Reconnect and resume. |
| 4009 | Server shutting down. |
| 1003 | A binary frame was sent. |
| 1009 | Frame larger than the server accepts. |

## Limits and identifiers

- Room code: 4 letters from `BCDFGHJKLMNPQRSTVWXZ`.
- Player name: at most 16 characters after cleaning (control characters removed, whitespace collapsed).
- Tokens: 32 hexadecimal characters. Treat as opaque secrets; never show or log them.
- Game ids and action names: at most 32 characters.

## Versioning

A change that old clients cannot ignore raises `PROTOCOL_VERSION`. The server keeps accepting the previous
version, because TV apps installed from a store update later than the server does. Adding a field that old
clients can ignore does not need a new version.
