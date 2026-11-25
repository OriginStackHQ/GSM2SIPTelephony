import type { CallbackMethod } from "@gsm2sip-telephony/database";
import { XMLParser } from "fast-xml-parser";

/** Normalised `<Response><Stream>` / JSON answer. */
export interface AnswerSpec {
  uri: string;
  extraHeaders?: string;
  contentType?: string;
  bidirectional?: boolean;
  keepCallAlive?: boolean;
  statusCallbackUrl?: string;
  statusCallbackMethod?: CallbackMethod;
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

function parseMethod(raw: string | undefined): CallbackMethod | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toUpperCase();
  if (v === "POST" || v === "GET") return v;
  throw new AnswerParseError("statusCallbackMethod must be POST or GET");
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
  const raw =
    typeof response === "object"
      ? (response as Record<string, unknown>).Stream
      : undefined;
  if (raw === undefined || raw === null)
    throw new AnswerParseError("response has no <Stream> element");
  if (Array.isArray(raw))
    throw new AnswerParseError("response has more than one <Stream> element");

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
  };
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
  return {
    uri,
    extraHeaders: str("extraHeaders"),
    contentType: str("contentType"),
    bidirectional: bool("bidirectional"),
    keepCallAlive: bool("keepCallAlive"),
    statusCallbackUrl: str("statusCallbackUrl"),
    statusCallbackMethod: parseMethod(method),
  };
}

/** Parse an answer: XML `<Response><Stream>` or the JSON variant. */
export function parseAnswer(body: string): AnswerSpec {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) return parseJson(trimmed);
  return parseXml(trimmed);
}
