/** S3 object key for a recording file. */
export function recordingStorageKey(
  prefix: string,
  accountId: string,
  recordingId: string,
  ext: string,
): string {
  return `${prefix.replace(/\/+$/, "")}/${accountId}/${recordingId}.${ext}`;
}

export interface WavInfo {
  durationMs: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

/**
 * Read a RIFF/WAVE header. Asterisk writes 8 kHz 16-bit WAV for recordings; the
 * duration comes from the `data` chunk and the `fmt ` byte rate, which is more
 * reliable than the ARI event's optional duration field.
 */
export function parseWav(buf: Buffer): WavInfo | null {
  if (
    buf.length < 12 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  )
    return null;

  let fmt: { channels: number; sampleRate: number; bits: number } | undefined;
  let dataSize: number | undefined;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      fmt = {
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      // On a truncated file the declared size can exceed what is present.
      dataSize = Math.min(size, buf.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!fmt || dataSize === undefined) return null;

  const byteRate = fmt.sampleRate * fmt.channels * (fmt.bits / 8);
  if (!byteRate) return null;
  return {
    durationMs: Math.round((dataSize / byteRate) * 1000),
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bits,
  };
}

/** Duration of a WAV buffer in ms, or null when it is not a readable WAV. */
export const wavDurationMs = (buf: Buffer): number | null =>
  parseWav(buf)?.durationMs ?? null;
