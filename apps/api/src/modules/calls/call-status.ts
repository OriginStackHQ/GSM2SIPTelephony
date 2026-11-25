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

/**
 * Q.850 cause names carried by the hangup callback. Unknown causes fall back
 * to `Q850_<code>` so the callback always carries a name.
 */
const HANGUP_CAUSE_NAMES: Record<number, string> = {
  1: "UNALLOCATED_NUMBER",
  2: "NO_ROUTE_TO_NETWORK",
  3: "NO_ROUTE_TO_DESTINATION",
  16: "NORMAL_CLEARING",
  17: "USER_BUSY",
  18: "NO_USER_RESPONSE",
  19: "NO_ANSWER",
  20: "SUBSCRIBER_ABSENT",
  21: "CALL_REJECTED",
  22: "NUMBER_CHANGED",
  27: "DESTINATION_OUT_OF_ORDER",
  28: "INVALID_NUMBER_FORMAT",
  29: "FACILITY_REJECTED",
  31: "NORMAL_UNSPECIFIED",
  34: "NO_CIRCUIT_AVAILABLE",
  38: "NETWORK_OUT_OF_ORDER",
  41: "TEMPORARY_FAILURE",
  42: "SWITCHING_EQUIPMENT_CONGESTION",
  44: "REQUESTED_CIRCUIT_UNAVAILABLE",
  47: "RESOURCE_UNAVAILABLE",
  50: "REQUESTED_FACILITY_NOT_SUBSCRIBED",
  55: "INCOMING_CALL_BARRED",
  57: "BEARER_CAPABILITY_NOT_AUTHORIZED",
  58: "BEARER_CAPABILITY_NOT_PRESENTLY_AVAILABLE",
  63: "SERVICE_OR_OPTION_NOT_AVAILABLE",
  65: "BEARER_SERVICE_NOT_IMPLEMENTED",
  69: "FACILITY_NOT_IMPLEMENTED",
  70: "RESTRICTED_DIGITAL_INFO_BEARER_CAPABILITY_ONLY",
  79: "SERVICE_OR_OPTION_NOT_IMPLEMENTED",
  81: "INVALID_CALL_REFERENCE_VALUE",
  82: "IDENTIFIED_CHANNEL_DOES_NOT_EXIST",
  83: "A_SUSPENDED_CALL_EXISTS_BUT_NO_CALL_IDENTIFIED",
  84: "CALL_IDENTITY_IN_USE",
  85: "NO_CALL_SUSPENDED",
  86: "CALL_IDENTITY_NOT_CLEAR",
  87: "USER_NOT_MEMBER_OF_CUG",
  88: "INCOMPATIBLE_DESTINATION",
  90: "NON_EXISTENT_CUG",
  91: "INVALID_TRANSIT_NETWORK_SELECTION",
  95: "INVALID_MESSAGE_UNSPECIFIED",
  96: "MANDATORY_INFORMATION_ELEMENT_MISSING",
  97: "MESSAGE_TYPE_NON_EXISTENT_OR_NOT_IMPLEMENTED",
  98: "MESSAGE_NOT_COMPATIBLE_WITH_CALL_STATE",
  99: "INFORMATION_ELEMENT_NON_EXISTENT_OR_NOT_IMPLEMENTED",
  100: "INVALID_INFORMATION_ELEMENT_CONTENTS",
  101: "MESSAGE_NOT_COMPATIBLE_WITH_CALL_STATE",
  102: "RECOVERY_ON_TIMER_EXPIRY",
  103: "PARAMETER_NON_EXISTENT_OR_NOT_IMPLEMENTED",
  110: "MESSAGE_WITH_UNRECOGNIZED_PARAMETER_DISCARDED",
  111: "PROTOCOL_ERROR",
  127: "INTERWORKING_UNSPECIFIED",
};

export function hangupCauseName(cause: number | null): string | null {
  if (cause === null) return null;
  return HANGUP_CAUSE_NAMES[cause] ?? `Q850_${cause}`;
}

/**
 * Map the internal hangup source onto the callback vocabulary:
 * `Caller | Callee | GSM2SIP | API Request | Answer XML | Error | Unknown`.
 * The DB keeps the internal values (`gsm`, `app`, `api`, ...).
 */
export function hangupSourceName(
  source: HangupSource | null,
  direction: CallDirection,
): string | null {
  if (!source) return null;

  switch (source) {
    case "gsm":
      return direction === "inbound" ? "Caller" : "Callee";
    case "app":
      // The application leg ended the call: that is the platform, not the
      // human callee; the platform side is reported as `GSM2SIP`.
      return "GSM2SIP";
    case "api":
      return "API Request";
    case "timeout":
      return "GSM2SIP";
    case "unrouted":
    case "control":
      return "Error";
    case "answer_url":
      return "Answer XML";
    default:
      return "Unknown";
  }
}

/** Final status for a call record. Q.850: 17 busy, 18/19 no answer, 21 rejected. */
export function resolveEndStatus(i: EndInput): CallStatus {
  // Standard CDR semantics: once the call was answered it counts as completed,
  // even if an application leg dies afterwards (the cause still records that).
  if (i.answered) return "completed";
  if (i.source === "api") return "canceled";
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
  if (i.source === "gsm") return "canceled"; // caller gave up while the app leg was still coming up
  return i.cause === 17 ? "busy" : "failed"; // application leg failed
}

export const TERMINAL: CallStatus[] = [
  "completed",
  "busy",
  "no-answer",
  "failed",
  "canceled",
];
