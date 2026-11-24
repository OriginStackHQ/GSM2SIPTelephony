import { Injectable } from "@nestjs/common";
import type {
  Application,
  CallDirection,
  Gateway,
} from "@gsm2sip-telephony/database";

export interface CallSession {
  callUuid: string;
  direction: CallDirection;
  gsmChannelId: string;
  appChannelId: string;
  bridgeId?: string;
  application: Application;
  gateway: Gateway;
  fromNumber: string;
  toNumber: string;
  answered: boolean;
  ended: boolean;
  /** call.ringing is emitted once even if ARI repeats the Ringing state. */
  ringingNotified?: boolean;
  /** Effective `key1=value1,key2=value2` context for the current application leg. */
  extraHeaders: string | null;
  watchdog?: NodeJS.Timeout;
  /** Replacement application leg in flight (transfer); applied when it answers. */
  pendingTransfer?: {
    channelId: string;
    application: Application;
    extraHeaders: string | null;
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
