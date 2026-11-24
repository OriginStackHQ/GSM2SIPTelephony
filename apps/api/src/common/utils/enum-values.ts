/**
 * `["inbound", "outbound"]` -> `{ inbound: "inbound", outbound: "outbound" }`.
 * `ParseEnumPipe` takes an enum-like object, not an array; this adapts the
 * runtime lists exported by the database schema.
 */
export const enumValues = <T extends string>(
  values: readonly T[],
): Record<T, T> =>
  Object.fromEntries(values.map((value) => [value, value])) as Record<T, T>;
