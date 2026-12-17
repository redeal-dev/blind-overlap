import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  base64UrlDecodeStrict,
  base64UrlEncode,
  hexToBytes,
  jcsStringify,
  lowercaseHex,
  parseStrictJson,
  StrictJsonError,
  utf8,
} from "../../src/crypto/jcs";

interface TortureCase {
  input: string;
  ok: boolean;
  jcs?: string;
  error?: string;
}

const torture = JSON.parse(
  readFileSync(new URL("../../vectors/jcs-torture.json", import.meta.url), "utf8"),
) as { cases: TortureCase[] };

describe("parseStrictJson + jcsStringify vs vectors/jcs-torture.json", () => {
  for (const [idx, c] of torture.cases.entries()) {
    if (c.ok) {
      it(`#${idx} accepts and canonicalizes: ${JSON.stringify(c.input).slice(0, 48)}`, () => {
        const parsed = parseStrictJson(c.input);
        expect(jcsStringify(parsed)).toBe(c.jcs);
      });
    } else {
      it(`#${idx} rejects (${c.error}): ${JSON.stringify(c.input).slice(0, 48)}`, () => {
        expect(() => parseStrictJson(c.input)).toThrow(StrictJsonError);
      });
    }
  }
});

describe("parseStrictJson details", () => {
  it("maps -0 to 0n and keeps full 64-bit range as BigInt", () => {
    expect(parseStrictJson("-0")).toBe(0n);
    expect(parseStrictJson("18446744073709551615")).toBe(18446744073709551615n);
    expect(parseStrictJson("-9223372036854775808")).toBe(-9223372036854775808n);
  });

  it("creates null-prototype objects and treats __proto__ as a normal key", () => {
    const v = parseStrictJson('{"__proto__":1,"constructor":2}');
    expect(Object.getPrototypeOf(v)).toBeNull();
    expect(jcsStringify(v)).toBe('{"__proto__":1,"constructor":2}');
  });

  it("decodes surrogate pairs into one code point and rejects lone surrogates", () => {
    expect(parseStrictJson('"\\uD83D\\uDE00"')).toBe("\u{1f600}");
    expect(() => parseStrictJson('"\\uD800x"')).toThrow(StrictJsonError);
    expect(() => parseStrictJson('"\\uDC00"')).toThrow(StrictJsonError);
    expect(() => parseStrictJson('"\uD800"')).toThrow(StrictJsonError);
    expect(() => jcsStringify("\uDC00")).toThrow(StrictJsonError);
  });

  it("enforces depth 64 and rejects non-RFC whitespace and trailing garbage", () => {
    const ok64 = "[".repeat(64) + "1" + "]".repeat(64);
    expect(jcsStringify(parseStrictJson(ok64))).toBe(ok64);
    const bad65 = "[".repeat(65) + "1" + "]".repeat(65);
    expect(() => parseStrictJson(bad65)).toThrow(StrictJsonError);
    expect(() => parseStrictJson("[1,\u00a02]")).toThrow(StrictJsonError);
    expect(() => parseStrictJson('{"a":1} x')).toThrow(StrictJsonError);
  });

  it("rejects duplicate keys after unescaping", () => {
    expect(() => parseStrictJson('{"a":1,"\\u0061":2}')).toThrow(StrictJsonError);
    expect(() => parseStrictJson('{"a":1,"b":2,"a":3}')).toThrow(StrictJsonError);
  });

  it("jcsStringify rejects out-of-range BigInt and unsupported types", () => {
    expect(() => jcsStringify(18446744073709551616n)).toThrow(StrictJsonError);
    expect(() => jcsStringify(-9223372036854775809n)).toThrow(StrictJsonError);
    expect(() => jcsStringify(1 as unknown as bigint)).toThrow(StrictJsonError);
  });
});

describe("hex + base64url helpers", () => {
  it("round-trips lowercase hex and rejects uppercase or odd-length hex", () => {
    const bytes = new Uint8Array([0, 1, 15, 16, 127, 128, 255]);
    const hex = lowercaseHex(bytes);
    expect(hex).toBe("00010f107f80ff");
    expect(Array.from(hexToBytes(hex))).toEqual(Array.from(bytes));
    expect(() => hexToBytes("ABCD")).toThrow();
    expect(() => hexToBytes("abc")).toThrow();
  });

  it("encodes 32 random bytes as 43-char unpadded Base64url", () => {
    const p0 = crypto.getRandomValues(new Uint8Array(32));
    const enc = base64UrlEncode(p0);
    expect(enc).toHaveLength(43);
    expect(enc).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const dec = base64UrlDecodeStrict(enc);
    expect(dec).not.toBeNull();
    expect(lowercaseHex(dec!)).toBe(lowercaseHex(p0));
  });

  it("strict decoder rejects padding, wrong alphabet, bad length, and non-canonical trailing bits", () => {
    const zero = base64UrlEncode(new Uint8Array(32));
    expect(zero).toBe("A".repeat(43));
    expect(base64UrlDecodeStrict(zero + "=")).toBeNull();
    expect(base64UrlDecodeStrict("A".repeat(42))).toHaveLength(31);
    expect(base64UrlDecodeStrict("A".repeat(41))).toBeNull();
    expect(base64UrlDecodeStrict("+".repeat(43))).toBeNull();
    expect(base64UrlDecodeStrict("/".repeat(43))).toBeNull();
    expect(base64UrlDecodeStrict("A".repeat(42) + "B")).toBeNull();
    expect(base64UrlDecodeStrict("")).toBeNull();
  });

  it("utf8 encodes multi-byte text", () => {
    expect(utf8("é").length).toBe(2);
    expect(utf8("€").length).toBe(3);
  });
});
