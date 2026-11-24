import type { CallDirection, CallStatus } from "@gsm2sip-telephony/database";

export type CallbackMethod = "POST" | "GET";

/** Wire fields sent to a callback, as form body (POST) or query string (GET). */
export type CallbackParams = Record<
  string,
  string | number | boolean | null | undefined
>;

/** The call fields every call callback carries. */
export interface CallbackCall {
  callUuid: string;
  fromNumber: string;
  toNumber: string;
  direction: CallDirection;
  callStatus: CallStatus;
  startedAt?: Date | string | null;
  answeredAt?: Date | string | null;
  endedAt?: Date | string | null;
}

export interface CallbackTarget {
  url: string | null | undefined;
  method?: CallbackMethod | null;
}
