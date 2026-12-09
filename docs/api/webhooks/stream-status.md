# Stream status callbacks

Sent to the `statusCallbackUrl` you returned in `<Stream>` (or the JSON `statusCallbackUrl`) as the media stream's lifecycle changes. Method: `statusCallbackMethod` (`POST` default / `GET`).

## Events

| Event     | When                              | Extra fields                                           |
| --------- | --------------------------------- | ------------------------------------------------------ |
| `started` | The bot WebSocket is open.        | —                                                      |
| `stopped` | The bot closed normally (`1000`). | `StatusReason=completed`, `Duration=<seconds>`         |
| `failed`  | The bot connection failed.        | `StatusReason=connection_failed`, `Duration=<seconds>` |

## Fields

```
CallUUID=<call uuid>
StreamID=<stream uuid>
Event=started|stopped|failed
Timestamp=…
From=+E164
To=+E164
Direction=inbound|outbound
StatusReason=completed|connection_failed   # stopped/failed
Duration=12                                 # stopped/failed, seconds
```

`StreamID` identifies the bot connection; it changes on reconnect.

## Delivery and signing

- 2 s timeout (`STATUS_TIMEOUT_MS`), one attempt.
- Signed with the account's callback secret (copied into the media grant), same V3 headers as every other callback ([signatures.md](signatures.md)).
- The URL must pass the SSRF policy, checked again immediately before sending; redirects are not followed.
- `keepCallAlive`/reconnect behavior is described in the stream page: [../xml/stream.md](../xml/stream.md).
