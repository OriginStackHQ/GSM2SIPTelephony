import { z } from "zod";

/** The gateway app rejects anything but strict +E.164 (CallOrchestrator.kt: 488). */
export const E164_REGEX = /^\+[1-9]\d{6,14}$/;

export const isE164 = (v: unknown): v is string =>
  typeof v === "string" && E164_REGEX.test(v);

/** Zod field for a strict +E.164 string. */
export const e164 = z
  .string()
  .regex(E164_REGEX, "must be strict +E.164 (e.g. +919876543210)");
