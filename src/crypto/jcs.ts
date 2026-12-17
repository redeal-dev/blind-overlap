/** Strict integer-only JSON parser and RFC 8785 JCS canonicalizer (Redeal v2 parity). */
export type Bytes = Uint8Array<ArrayBuffer>;
export type Json = null | boolean | string | bigint | Json[] | JsonObject;

export interface JsonObject {
  [key: string]: Json;
}

export const MAX_JSON_DEPTH = 64;
export const I64_MIN = -9223372036854775808n;
export const U64_MAX = 18446744073709551615n;

export class StrictJsonError extends Error {
  constructor(message = "INVALID_JSON") {
    super(message);
    this.name = "StrictJsonError";
  }
}

const HEX = "0123456789abcdef";
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const SIMPLE_ESC: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

export function lowercaseHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += HEX[bytes[i] >> 4] + HEX[bytes[i] & 15];
  }
  return out;
}

export function hexToBytes(hex: string): Bytes {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) {
    throw new Error("expected lowercase hex");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function utf8(text: string): Bytes {
  return new TextEncoder().encode(text);
}

export function utf8Length(text: string): number {
  return utf8(text).length;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rem = bytes.length - i;
  if (rem > 0) {
    const n = (bytes[i] << 16) | (rem === 2 ? bytes[i + 1] << 8 : 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (rem === 2 ? B64[(n >> 6) & 63] : "");
  }
  return out;
}

/** Strict unpadded Base64url decoder; rejects non-canonical trailing bits. */
export function base64UrlDecodeStrict(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of text) {
    buffer = (buffer << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  const out = new Uint8Array(bytes);
  return (bits > 0 && buffer !== 0) || base64UrlEncode(out) !== text ? null : out;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOwn(obj: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function parseStrictJson(text: string): Json {
  if (typeof text !== "string") throw new StrictJsonError();
  let pos = 0;
  const n = text.length;
  const fail = (): never => {
    throw new StrictJsonError();
  };
  const skipWs = () => {
    while (pos < n) {
      const c = text.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) pos++;
      else break;
    }
  };
  const hex4 = (): number => {
    let v = 0;
    for (let k = 0; k < 4; k++) {
      const c = text.charCodeAt(pos++);
      const d =
        c >= 48 && c <= 57
          ? c - 48
          : c >= 97 && c <= 102
            ? c - 87
            : c >= 65 && c <= 70
              ? c - 55
              : -1;
      if (d < 0) fail();
      v = (v << 4) | d;
    }
    return v;
  };
  const parseString = (): string => {
    pos++;
    let out = "";
    let start = pos;
    while (pos < n) {
      const code = text.charCodeAt(pos);
      if (code === 34) {
        out += text.slice(start, pos++);
        return out;
      }
      if (code === 92) {
        out += text.slice(start, pos++);
        const esc = text[pos++];
        const simple = SIMPLE_ESC[esc];
        if (simple !== undefined) {
          out += simple;
        } else if (esc === "u") {
          const hi = hex4();
          if (hi >= 0xd800 && hi <= 0xdbff) {
            if (text[pos] !== "\\" || text[pos + 1] !== "u") fail();
            pos += 2;
            const lo = hex4();
            if (lo < 0xdc00 || lo > 0xdfff) fail();
            out += String.fromCharCode(hi, lo);
          } else if (hi >= 0xdc00 && hi <= 0xdfff) {
            fail();
          } else {
            out += String.fromCharCode(hi);
          }
        } else {
          fail();
        }
        start = pos;
      } else if (code < 0x20) {
        fail();
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const lo = text.charCodeAt(pos + 1);
        if (!(lo >= 0xdc00 && lo <= 0xdfff)) fail();
        pos += 2;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        fail();
      } else {
        pos++;
      }
    }
    return fail();
  };
  const parseNumber = (): bigint => {
    const neg = text[pos] === "-";
    if (neg) pos++;
    if (pos >= n) fail();
    const first = text.charCodeAt(pos);
    if (first < 48 || first > 57) fail();
    const start = pos;
    if (first === 48) {
      pos++;
      const next = text.charCodeAt(pos);
      if ((next >= 48 && next <= 57) || next === 46 || next === 101 || next === 69) fail();
    } else {
      while (pos < n) {
        const c = text.charCodeAt(pos);
        if (c >= 48 && c <= 57) pos++;
        else if (c === 46 || c === 101 || c === 69) fail();
        else break;
      }
    }
    const digits = text.slice(start, pos);
    if (digits.length > 20) fail();
    const value = neg ? -BigInt(digits) : BigInt(digits);
    if (value < I64_MIN || value > U64_MAX) fail();
    return value === 0n ? 0n : value;
  };
  const expect = (word: string, value: Json): Json => {
    if (text.slice(pos, pos + word.length) !== word) fail();
    pos += word.length;
    return value;
  };
  const parseValue = (depth: number): Json => {
    skipWs();
    if (pos >= n) fail();
    const ch = text[pos];
    if (ch === "{" || ch === "[") {
      if (depth + 1 > MAX_JSON_DEPTH) fail();
      pos++;
      if (ch === "{") {
        const obj: JsonObject = Object.create(null);
        const seen = new Set<string>();
        skipWs();
        if (text[pos] === "}") {
          pos++;
          return obj;
        }
        for (;;) {
          skipWs();
          if (text[pos] !== '"') fail();
          const key = parseString();
          if (seen.has(key)) fail();
          seen.add(key);
          skipWs();
          if (text[pos++] !== ":") fail();
          obj[key] = parseValue(depth + 1);
          skipWs();
          if (text[pos] === ",") {
            pos++;
            continue;
          }
          if (text[pos] === "}") {
            pos++;
            return obj;
          }
          fail();
        }
      }
      const arr: Json[] = [];
      skipWs();
      if (text[pos] === "]") {
        pos++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (text[pos] === ",") {
          pos++;
          continue;
        }
        if (text[pos] === "]") {
          pos++;
          return arr;
        }
        fail();
      }
    }
    if (ch === '"') return parseString();
    if (ch === "t") return expect("true", true);
    if (ch === "f") return expect("false", false);
    if (ch === "n") return expect("null", null);
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    return fail();
  };
  const value = parseValue(0);
  skipWs();
  if (pos !== n) fail();
  return value;
}

function encodeJcsString(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 34) out += '\\"';
    else if (code === 92) out += "\\\\";
    else if (code === 8) out += "\\b";
    else if (code === 9) out += "\\t";
    else if (code === 10) out += "\\n";
    else if (code === 12) out += "\\f";
    else if (code === 13) out += "\\r";
    else if (code < 32) out += "\\u00" + (code < 16 ? "0" : "") + code.toString(16);
    else if (code >= 0xd800 && code <= 0xdbff) {
      const lo = text.charCodeAt(i + 1);
      if (!(lo >= 0xdc00 && lo <= 0xdfff)) throw new StrictJsonError();
      out += text[i] + text[i + 1];
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new StrictJsonError();
    } else {
      out += text[i];
    }
  }
  return out + '"';
}

export function jcsStringify(value: Json): string {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "bigint") {
    if (value < I64_MIN || value > U64_MAX) throw new StrictJsonError();
    return value.toString();
  }
  if (typeof value === "string") return encodeJcsString(value);
  if (Array.isArray(value)) return "[" + value.map(jcsStringify).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return "{" + keys.map((k) => encodeJcsString(k) + ":" + jcsStringify(value[k])).join(",") + "}";
  }
  throw new StrictJsonError();
}
