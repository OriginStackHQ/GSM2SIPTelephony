import type { CallDirection, CallStatus } from "@gsm2sip-telephony/database";

export type HangupSource =
  "gsm" | "app" | "api" | "timeout" | "unrouted" | "control" | "answer_url";

export interface EndInput {
  direction: CallDirection;
  answered: boolean;
  /** Q.850 cause from ARI ChannelDestroyed (or a synthetic one). */
  cause: number | null;
  source: HangupSource;
}

/** The end cause/source, without the call's static direction/answered state. */
export type CallEnd = Pick<EndInput, "cause" | "source">;

/** Final status for a call record. Q.850: 17 busy, 18/19 no answer, 21 rejected. */
export function resolveEndStatus(i: EndInput): CallStatus {
  // Standard CDR semantics: once the call was answered it counts as completed,
  // even if an application leg dies afterwards (the cause still records that).
  if (i.answered) return "completed";
  if (i.source === "api") return "cancelled";
  if (i.source === "timeout") return "no-answer";
  if (
    i.source === "unrouted" ||
    i.source === "control" ||
    i.source === "answer_url"
  )
    return "failed";

  if (i.direction === "outbound") {
    if (i.cause === 17) return "busy";
    if (i.cause === 18 || i.cause === 19) return "no-answer";
    return "failed";
  }
  // inbound, never answered
  if (i.source === "gsm") return "cancelled"; // caller gave up while the app leg was still coming up
  return i.cause === 17 ? "busy" : "failed"; // application leg failed
}

export const TERMINAL: CallStatus[] = [
  "completed",
  "busy",
  "no-answer",
  "failed",
  "cancelled",
];
