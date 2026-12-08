import type { CallbackMethod } from "@gsm2sip-telephony/database";
import { XMLParser } from "fast-xml-parser";

export interface RecordSpec {
  fileFormat?: "wav";
  maxLength?: number;
  timeout?: number;
  finishOnKey?: string;
  playBeep?: boolean;
  recordSession?: boolean;
  startOnDialAnswer?: boolean;
  recordChannelType?: string;
  callbackUrl?: string;
  callbackMethod?: CallbackMethod;
  action?: string;
  actionMethod?: CallbackMethod;
}

/** Normalised `<Response><Stream>` / JSON answer. */
export interface AnswerSpec {
  uri: string;
  extraHeaders?: string;
  contentType?: string;
  bidirectional?: boolean;
  keepCallAlive?: boolean;
  statusCallbackUrl?: string;
  statusCallbackMethod?: CallbackMethod;
  record?: RecordSpec;
}

export class AnswerParseError extends Error {}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  htmlEntities: false,
  trimValues: true,
  allowBooleanAttributes: false,
});

function parseBool(
  raw: string | undefined,
  field: string,
): boolean | undefined {
  if (raw === undefined || raw === "") return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  throw new AnswerParseError(`${field} must be true or false`);
}

function parseMethod(
  raw: string | undefined,
  field = "statusCallbackMethod",
): CallbackMethod | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toUpperCase();
  if (v === "POST" || v === "GET") return v;
  throw new AnswerParseError(`${field} must be POST or GET`);
}

function parseFinishOnKey(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "none") return "none";
  if (!/^[0-9*#]$/.test(v))
    throw new AnswerParseError(
      "finishOnKey must be a single digit, *, #, or none",
    );
  return v;
}

function parseRecordElement(raw: unknown): RecordSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (Array.isArray(raw))
    throw new AnswerParseError("response has more than one <Record> element");

  const attrs = typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const get = (name: string): string | undefined => {
    const value = attrs[`@_${name}`] ?? attrs[`@_${name.toLowerCase()}`];
    return typeof value === "string" ? value : undefined;
  };
  const int = (name: string): number | undefined => {
    const value = get(name);
    if (value === undefined || value === "") return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0)
      throw new AnswerParseError(`${name} must be a non-negative integer`);
    return n;
  };

  const format = get("fileFormat")?.toLowerCase();
  if (format !== undefined && format !== "wav")
    throw new AnswerParseError("fileFormat must be wav");

  return {
    fileFormat: format,
    maxLength: int("maxLength"),
    timeout: int("timeout"),
    finishOnKey: parseFinishOnKey(get("finishOnKey")),
    playBeep: parseBool(get("playBeep"), "playBeep"),
    recordSession: parseBool(get("recordSession"), "recordSession"),
    startOnDialAnswer: parseBool(get("startOnDialAnswer"), "startOnDialAnswer"),
    recordChannelType: get("recordChannelType"),
    callbackUrl: get("callbackUrl"),
    callbackMethod: parseMethod(get("callbackMethod"), "callbackMethod"),
    action: get("action"),
    actionMethod: parseMethod(get("method"), "method"),
  };
}

function parseXml(body: string): AnswerSpec {
  // No DTD/external entities: refuse them outright (XXE).
  if (/<!DOCTYPE|<!ENTITY/i.test(body))
    throw new AnswerParseError("DTD/ENTITY is not allowed");

  let doc: unknown;
  try {
    doc = parser.parse(body);
  } catch {
    throw new AnswerParseError("response is not valid XML");
  }
  if (!doc || typeof doc !== "object")
    throw new AnswerParseError("response is not valid XML");

  // The response requires a <Response> root; other instructions may precede the
  // single <Stream>.
  const root = doc as Record<string, unknown>;
  const response = root.Response;
  if (response === undefined || response === null)
    throw new AnswerParseError("response has no <Response> element");
  const element =
    typeof response === "object" ? (response as Record<string, unknown>) : {};
  const record = parseRecordElement(element.Record);
  const raw = element.Stream;
  if (raw === undefined || raw === null) {
    if (record)
      throw new AnswerParseError(
        "standalone <Record> is not supported yet; include a <Stream> element",
      );
    throw new AnswerParseError("response has no <Stream> element");
  }
  if (Array.isArray(raw))
    throw new AnswerParseError("response has more than one <Stream> element");
  if (record && !record.recordSession && !record.startOnDialAnswer)
    throw new AnswerParseError(
      '<Record> requires recordSession="true" or startOnDialAnswer="true"',
    );

  const stream = raw as Record<string, unknown> | string;
  const attrs: Record<string, unknown> =
    typeof stream === "object" ? stream : {};
  const text = typeof stream === "string" ? stream : stream["#text"];
  const uri = typeof text === "string" ? text.trim() : "";
  if (!uri) throw new AnswerParseError("<Stream> has no URL");

  const get = (name: string): string | undefined => {
    const value = attrs[`@_${name}`] ?? attrs[`@_${name.toLowerCase()}`];
    return typeof value === "string" ? value : undefined;
  };

  return {
    uri,
    extraHeaders: get("extraHeaders"),
    contentType: get("contentType"),
    bidirectional: parseBool(get("bidirectional"), "bidirectional"),
    keepCallAlive: parseBool(get("keepCallAlive"), "keepCallAlive"),
    statusCallbackUrl: get("statusCallbackUrl"),
    statusCallbackMethod: parseMethod(get("statusCallbackMethod")),
    ...(record ? { record } : {}),
  };
}

function parseJsonRecord(raw: unknown): RecordSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw))
    throw new AnswerParseError("record must be an object");
  const r = raw as Record<string, unknown>;
  const str = (k: string) => {
    const v = r[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string")
      throw new AnswerParseError(`record.${k} must be a string`);
    return v;
  };
  const bool = (k: string) => {
    const v = r[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "boolean")
      throw new AnswerParseError(`record.${k} must be a boolean`);
    return v;
  };
  const int = (k: string) => {
    const v = r[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0)
      throw new AnswerParseError(`record.${k} must be a non-negative integer`);
    return v;
  };
  const format = str("fileFormat")?.toLowerCase();
  if (format !== undefined && format !== "wav")
    throw new AnswerParseError("record.fileFormat must be wav");
  const record: RecordSpec = {
    fileFormat: format,
    maxLength: int("maxLength"),
    timeout: int("timeout"),
    finishOnKey: parseFinishOnKey(str("finishOnKey")),
    playBeep: bool("playBeep"),
    recordSession: bool("recordSession"),
    startOnDialAnswer: bool("startOnDialAnswer"),
    recordChannelType: str("recordChannelType"),
    callbackUrl: str("callbackUrl"),
    callbackMethod: parseMethod(str("callbackMethod"), "record.callbackMethod"),
    action: str("action"),
    actionMethod: parseMethod(
      str("actionMethod") ?? str("method"),
      "record.actionMethod",
    ),
  };
  if (!record.recordSession && !record.startOnDialAnswer)
    throw new AnswerParseError(
      "record requires recordSession or startOnDialAnswer",
    );
  return record;
}

function parseJson(body: string): AnswerSpec {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new AnswerParseError("response is not valid JSON");
  }
  if (!raw || typeof raw !== "object")
    throw new AnswerParseError("response must be a JSON object");
  const o = raw as Record<string, unknown>;
  const str = (k: string) => {
    const v = o[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string")
      throw new AnswerParseError(`${k} must be a string`);
    return v;
  };
  const bool = (k: string) => {
    const v = o[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "boolean")
      throw new AnswerParseError(`${k} must be a boolean`);
    return v;
  };
  const uri = str("uri");
  if (!uri) throw new AnswerParseError('response must include "uri"');
  const method = str("statusCallbackMethod");
  const record = parseJsonRecord(o.record);
  return {
    uri,
    extraHeaders: str("extraHeaders"),
    contentType: str("contentType"),
    bidirectional: bool("bidirectional"),
    keepCallAlive: bool("keepCallAlive"),
    statusCallbackUrl: str("statusCallbackUrl"),
    statusCallbackMethod: parseMethod(method),
    ...(record ? { record } : {}),
  };
}

/** Parse an answer: XML `<Response><Stream>` or the JSON variant. */
export function parseAnswer(body: string): AnswerSpec {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) return parseJson(trimmed);
  return parseXml(trimmed);
}
