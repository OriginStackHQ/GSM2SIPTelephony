export async function waitFor<T>(
  fn: () => T | Promise<T>,
  what: string,
  ms = 4000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(
    `timed out waiting for: ${what}${last ? ` (${(last as Error).message})` : ""}`,
  );
}
