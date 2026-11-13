/** Clamp a caller-supplied page size into a safe range. */
export const clampLimit = (limit: number, max = 200) =>
  Math.max(1, Math.min(limit, max));
