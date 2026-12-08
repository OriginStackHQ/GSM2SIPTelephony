import type { Recording } from "@gsm2sip-telephony/database";

/** Plivo-shaped Recording resource (snake_case field names on purpose). */
export interface RecordingObject {
  recording_id: string;
  call_uuid: string;
  conference_name: string | null;
  recording_url: string | null;
  recording_format: "wav";
  recording_type: "normal";
  recording_duration_ms: string;
  recording_start_ms: string;
  recording_end_ms: string;
  from_number: string;
  to_number: string;
  resource_uri: string;
  add_time: string;
  rounded_recording_duration: number;
}

/** Plivo renders durations as decimal strings. */
const msString = (value: number | null | undefined): string =>
  `${(value ?? 0).toFixed(5)}`;

/** `YYYY-MM-DD HH:MM:SS.ffffff+00:00` (Plivo's `add_time` shape, UTC). */
export function plivoTimestamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}.${iso.slice(20, 23)}000+00:00`;
}

/**
 * Duration rounded to the nearest 60-second interval, with anything under a
 * minute rounded up to 60 (Plivo's billing shape). 0 while still recording.
 */
export function roundedDurationSeconds(
  durationMs: number | null | undefined,
): number {
  if (!durationMs || durationMs <= 0) return 0;
  return Math.max(60, Math.round(durationMs / 60_000) * 60);
}

export function toRecordingObject(
  row: Recording,
  opts: { recordingUrl: string | null },
): RecordingObject {
  return {
    recording_id: row.id,
    call_uuid: row.callUuid,
    conference_name: null,
    recording_url: opts.recordingUrl,
    recording_format: row.fileFormat,
    recording_type: "normal",
    recording_duration_ms: msString(row.durationMs),
    recording_start_ms: msString(row.startMs),
    recording_end_ms: msString(row.endMs),
    from_number: row.fromNumber,
    to_number: row.toNumber,
    resource_uri: `/v1/recordings/${row.id}`,
    add_time: plivoTimestamp(row.createdAt),
    rounded_recording_duration: roundedDurationSeconds(row.durationMs),
  };
}
