const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True for the canonical 8-4-4-4-12 hex form Postgres stores in a `uuid`
 * column. Also a type guard, so untrusted header values can be narrowed.
 */
export const isUuid = (v: string | undefined): v is string =>
  v !== undefined && UUID_RE.test(v);
