# `<Stream>`

Tells the platform where to send call media and how to treat it. Its text content is the WebSocket URI.

```xml
<Stream bidirectional="true"
        keepCallAlive="true"
        contentType="audio/x-mulaw;rate=8000"
        extraHeaders="tenant=acme;lang=en"
        statusCallbackUrl="https://bot.example.com/stream-status"
        statusCallbackMethod="POST">
  wss://bot.example.com/ws
</Stream>
```

| Attribute              | Default                   | Description                                                                                                                  |
| ---------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| _(element text)_       | —                         | Required. Absolute `wss://` (or `https://`) URI, max 500 chars, no userinfo/fragment/control chars.                          |
| `contentType`          | `audio/x-mulaw;rate=8000` | Only `audio/x-mulaw` at 8000 Hz is supported. L16 is rejected.                                                               |
| `bidirectional`        | `false`                   | When `false`, media still flows **to** the bot but `playAudio` from the bot is ignored. Set `true` for a conversational bot. |
| `keepCallAlive`        | `false`                   | Keep the bot connection for a 30 s reattach window if Asterisk reconnects abnormally.                                        |
| `extraHeaders`         | —                         | `key=value` pairs (`;` or `,` separated), max 512 chars, forwarded as `extra_headers` in the `start`/`media`/`dtmf` events.  |
| `statusCallbackUrl`    | —                         | Receives stream `started`/`stopped`/`failed` callbacks ([stream-status.md](../webhooks/stream-status.md)).                   |
| `statusCallbackMethod` | `POST`                    | `POST` or `GET`.                                                                                                             |

## Behavior

- Audio is 8 kHz μ-law (`audio/x-mulaw`), 20 ms frames (160 bytes). `tracks` is always `["inbound"]` (caller audio); the bot's audio is not echoed back to it.
- `extraHeaders` from the Answer response replaces (does not merge with) the call DTO's value.
- A bot ends the call by closing the WebSocket with `1000` (set `auto_hang_up=False` in `PlivoFrameSerializer`; its default calls Plivo's REST API, which does not exist here).
- Normal Asterisk close (`1000`/`1001`) closes the bot immediately. Abnormal close with `keepCallAlive=true` keeps the bot for up to 30 s so Asterisk can reattach.
