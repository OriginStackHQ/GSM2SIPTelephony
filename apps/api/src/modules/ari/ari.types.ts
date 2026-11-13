export interface AriChannel {
  id: string;
  name: string;
  state: string;
  caller?: { name: string; number: string };
  connected?: { name: string; number: string };
}

export interface AriEventBase {
  type: string;
  application: string;
  timestamp: string;
}

export interface StasisStartEvent extends AriEventBase {
  type: "StasisStart";
  args: string[];
  channel: AriChannel;
}

export interface ChannelStateChangeEvent extends AriEventBase {
  type: "ChannelStateChange";
  channel: AriChannel;
}

export interface ChannelDestroyedEvent extends AriEventBase {
  type: "ChannelDestroyed";
  cause: number;
  cause_txt: string;
  channel: AriChannel;
}

export interface TextMessageReceivedEvent extends AriEventBase {
  type: "TextMessageReceived";
  endpoint: { technology: string; resource: string; state?: string };
  message: {
    from: string;
    to: string;
    body: string;
    variables?: { key: string; value: string }[] | Record<string, string>;
  };
}

export interface OriginateParams {
  endpoint: string;
  app: string;
  appArgs?: string;
  callerId?: string;
  timeout?: number;
  channelId?: string;
  variables?: Record<string, string>;
}

export interface SendMessageParams {
  to: string;
  from: string;
  body: string;
  variables?: Record<string, string>;
}

export class AriError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
    detail: string,
  ) {
    super(`ARI ${status} on ${path}: ${detail}`);
  }
}
