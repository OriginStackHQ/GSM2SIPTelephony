import type { CallbackParams } from "./callback-types.js";

/** Callback timestamps: `YYYY-MM-DD HH:MM:SS` in UTC. */
export function callbackTime(
  value: Date | string | null | undefined,
): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime())
    ? undefined
    : date.toISOString().slice(0, 19).replace("T", " ");
}

/** Form/query encoding for a callback body. */
export function encodeCallbackParams(params: CallbackParams): string {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== null && v !== undefined) form.set(k, String(v));
  return form.toString();
}
