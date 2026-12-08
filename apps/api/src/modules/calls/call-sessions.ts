import { Injectable } from "@nestjs/common";
import type { CallDirection, Gateway } from "@gsm2sip-telephony/database";
import type { CallMedia } from "./call-media.js";
import type { RecordSpec } from "./answer.js";

export interface CallSession {
  callUuid: string;
  direction: CallDirection;
  gsmChannelId: string;
  appChannelId: string;
  bridgeId?: string;
  /** Media config for the current application leg. */
  media: CallMedia;
  gateway: Gateway;
  fromNumber: string;
  toNumber: string;
  answered: boolean;
  ended: boolean;
  /** The ring callback is emitted once even if ARI repeats the Ringing state. */
  ringingNotified?: boolean;
  /** Effective `key1=value1,key2=value2` `extraHeaders` for the current application leg. */
  extraHeaders: string | null;
  /** `<Record>` from the Answer XML of the initial application leg. */
  recordSpec?: RecordSpec | null;
  /** The XML recording has been started (once per call). */
  recordStarted?: boolean;
  watchdog?: NodeJS.Timeout;
  /** Replacement application leg in flight (transfer); applied when it answers. */
  pendingTransfer?: {
    channelId: string;
    media: CallMedia;
    extraHeaders: string | null;
    record?: RecordSpec | null;
    /** Cleared if the replacement leg never answers. */
    timer?: NodeJS.Timeout;
  };
}

type Role = "gsm" | "app";

/** In-memory index of live calls. Lost on restart: see CallSweeperService. */
@Injectable()
export class CallSessions {
  private readonly byCall = new Map<string, CallSession>();
  private readonly byChannel = new Map<
    string,
    { session: CallSession; role: Role }
  >();
  private draining = false;

  /** Stop accepting new calls; live ones are finalized by CallLifecycleService. */
  beginDrain() {
    this.draining = true;
  }

  isDraining() {
    return this.draining;
  }

  list(): CallSession[] {
    return [...this.byCall.values()];
  }

  add(s: CallSession) {
    this.byCall.set(s.callUuid, s);
    this.bind(s.gsmChannelId, s, "gsm");
    this.bind(s.appChannelId, s, "app");
  }

  bind(channelId: string, session: CallSession, role: Role) {
    this.byChannel.set(channelId, { session, role });
  }

  unbind(channelId: string) {
    this.byChannel.delete(channelId);
  }

  get(callUuid: string) {
    return this.byCall.get(callUuid);
  }

  findByChannel(channelId: string) {
    return this.byChannel.get(channelId);
  }

  remove(s: CallSession) {
    this.byCall.delete(s.callUuid);
    for (const [id, v] of this.byChannel)
      if (v.session === s) this.byChannel.delete(id);
  }
}
