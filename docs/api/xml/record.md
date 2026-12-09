# `<Record>`

Starts a whole-session recording of the bridged call. It must accompany a `<Stream>` in the same `<Response>`; a standalone `<Record>` is rejected.

```xml
<Record recordSession="true"
        maxLength="60"
        fileFormat="wav"
        callbackUrl="https://bot.example.com/recording"
        callbackMethod="POST"/>
```

## Required

- `recordSession="true"` **or** `startOnDialAnswer="true"`. A bare `<Record>` is rejected. Recording starts once the application leg is bridged.

## Attributes

| Attribute           | Default | Description                                                                                                    |
| ------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `recordSession`     | —       | Record the whole session.                                                                                      |
| `startOnDialAnswer` | —       | Alternative to `recordSession`; start when the dialed leg answers.                                             |
| `maxLength`         | `60`    | Time limit in seconds (1–14400).                                                                               |
| `fileFormat`        | `wav`   | Must be `wav` (mp3 is not supported).                                                                          |
| `callbackUrl`       | —       | Notified when the file is ready, with final durations.                                                         |
| `callbackMethod`    | `POST`  | `POST` or `GET`.                                                                                               |
| `action`            | —       | Plivo's "initial request" URL: called once at start with `-1` durations. Its returned XML is **not** executed. |
| `method`            | `POST`  | Method for `action`.                                                                                           |

`timeout`, `finishOnKey` and `playBeep` are parsed for validation but ignored during session recording. `recordChannelType` must be `mono` (stereo is rejected).

## Completion callback

Sent to `callbackUrl` (or `action`):

```
CallUUID, RecordingID, RecordUrl, RecordingDuration, RecordingDurationMs,
RecordingStartMs, RecordingEndMs, Event=Recording
```

On failure: `RecordingFailed=true` and `ErrorReason`. The initial `action` request carries `RecordUrl=null` and `-1` durations. See [recordings.md](../resources/recordings.md).
