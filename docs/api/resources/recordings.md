# Recordings

Whole-call recordings of the bridged audio, stored in S3. A recording is started/stopped through the call endpoints ([calls.md](calls.md)) or from `<Record>` in the Answer XML. The resource is Plivo-shaped (snake_case).

## The Recording object

```json
{
  "recording_id": "e3f1…",
  "call_uuid": "c1f0…",
  "conference_name": null,
  "recording_url": "/v1/recordings/e3f1…/stream",
  "recording_format": "wav",
  "recording_type": "normal",
  "recording_duration_ms": "64000.00000",
  "recording_start_ms": "1000.00000",
  "recording_end_ms": "65000.00000",
  "from_number": "+919876543210",
  "to_number": "+14155550100",
  "resource_uri": "/v1/recordings/e3f1…",
  "add_time": "2026-12-09 10:00:00.000000+00:00",
  "rounded_recording_duration": 60
}
```

| Field                                                               | Description                                                       |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `recording_id`                                                      | Recording id (= Asterisk recording name).                         |
| `call_uuid`                                                         | The recorded call.                                                |
| `recording_url`                                                     | `/v1/recordings/{id}/stream`, or `null` until the file is stored. |
| `recording_format`                                                  | `wav`.                                                            |
| `recording_type`                                                    | `normal`.                                                         |
| `recording_duration_ms` / `recording_start_ms` / `recording_end_ms` | Decimal strings (milliseconds).                                   |
| `add_time`                                                          | Plivo-style UTC timestamp.                                        |
| `rounded_recording_duration`                                        | Billing duration, rounded to a minute (min 60).                   |

Internally a recording is `recording` → `available` or `failed`, then `deleted`. Deleted recordings are hidden from the API.

## Start / stop

See [calls.md](calls.md#record-a-call):

- `POST /v1/calls/{uuid}/record` → `{ api_id, message, recording_id, url }`
- `DELETE /v1/calls/{uuid}/record` → `204`

## List recordings

`GET /v1/recordings?call_uuid=&from_number=&to_number=&limit=&offset=`

Filters are optional. Returns a [paginated envelope](../conventions/pagination.md) of Recording objects, newest first.

## Get a recording

`GET /v1/recordings/{id}` → Recording object (`404` if not yours or deleted).

## Stream the audio

`GET /v1/recordings/{id}/stream` → `302` redirect to a short-lived presigned S3 URL (`Cache-Control: no-store`). `404` if the recording is not available.

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -L -o call.wav \
  http://localhost:3080/v1/recordings/e3f1…/stream
```

## Delete a recording

`DELETE /v1/recordings/{id}` → `204`. Deletes the S3 object and soft-deletes the row.

## Completion callback

When a recording finishes, the `callbackUrl` given at start (or the `<Record>` `callbackUrl`) receives a form-encoded, signed callback:

```
CallUUID, RecordingID, RecordUrl, RecordingDuration, RecordingDurationMs,
RecordingStartMs, RecordingEndMs, Event=Recording
```

On failure it also carries `RecordingFailed=true` and `ErrorReason`. See [signatures.md](../webhooks/signatures.md).

## Notes

- Storage is S3-only (`S3_*` env); the API refuses to boot without it.
- Files are kept until deleted; there is no retention job.
- `stereo` is not supported yet (a mixing bridge yields one stream).
