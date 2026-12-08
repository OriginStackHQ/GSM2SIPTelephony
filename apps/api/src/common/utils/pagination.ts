import { randomUUID } from "node:crypto";

/** Plivo-style page defaults: 20 results per page, hard cap 20. */
export const PAGE_DEFAULT = 20;
export const PAGE_MAX = 20;

/** Clamp a caller-supplied page size into Plivo's 1..20 range. */
export const clampLimit = (limit?: number, max = PAGE_MAX): number => {
  if (limit === undefined) return Math.min(PAGE_DEFAULT, max);
  return Math.max(1, Math.min(limit, max));
};

/** Clamp a caller-supplied offset; negatives collapse to 0. */
export const clampOffset = (offset?: number): number =>
  Math.max(0, Math.trunc(offset ?? 0));

export interface PageMeta {
  limit: number;
  offset: number;
  total_count: number;
  next: string | null;
  previous: string | null;
}

/** Plivo list envelope: `{ api_id, meta, objects }`. */
export interface PageEnvelope<T> {
  api_id: string;
  meta: PageMeta;
  objects: T[];
}

export type PageFilters = Record<
  string,
  string | number | boolean | undefined | null
>;

function pageUrl(
  basePath: string,
  filters: PageFilters,
  limit: number,
  offset: number,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    params.set(key, String(value));
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return `${basePath}?${params.toString()}`;
}

/** Build a Plivo-shaped page; `limit`/`offset` are echoed in `meta`. */
export function pageEnvelope<T>(
  basePath: string,
  filters: PageFilters,
  limit: number,
  offset: number,
  total: number,
  objects: T[],
): PageEnvelope<T> {
  return {
    api_id: randomUUID(),
    meta: {
      limit,
      offset,
      total_count: total,
      next:
        offset + limit < total
          ? pageUrl(basePath, filters, limit, offset + limit)
          : null,
      previous:
        offset > 0
          ? pageUrl(basePath, filters, limit, Math.max(0, offset - limit))
          : null,
    },
    objects,
  };
}
