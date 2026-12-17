import { describe, expect, it } from "vitest";
import {
  normalize,
  normalizeHostname,
  normalizeList,
  PRESET_IDS,
  SAMPLE_LISTS,
} from "../../src/protocol/normalize";

describe("normalizeHostname", () => {
  it("applies WHATWG/UTS #46 normalization, trailing-dot strip, and optional www strip", () => {
    expect(normalizeHostname("Acme.COM", { stripWww: true })).toBe("acme.com");
    expect(normalizeHostname("www.Acme.com", { stripWww: true })).toBe("acme.com");
    expect(normalizeHostname("www.Acme.com", { stripWww: false })).toBe("www.acme.com");
    expect(normalizeHostname("bücher.example", { stripWww: true })).toBe("xn--bcher-kva.example");
    expect(normalizeHostname("www.Bücher.example.", { stripWww: true })).toBe("xn--bcher-kva.example");
    expect(normalizeHostname("acme.com.", { stripWww: true })).toBe("acme.com");
    expect(normalizeHostname("www.www.acme.com", { stripWww: true })).toBe("www.acme.com");
  });

  it("rejects IP literals, underscores, single labels, bad TLDs, and length overflow", () => {
    for (const bad of [
      "127.0.0.1",
      "2130706433",
      "0x7f.0.0.1",
      "[::1]",
      "2001:db8::1",
      "bad_host.com",
      "localhost",
      "www.com",
      "acme.123",
      "acme.c",
      "acme.com..",
      "-acme.com",
      "acme-.com",
      "a..com",
      "acme.com:443",
      "user@acme.com",
      "acme.com/path",
      "",
    ]) {
      expect(normalizeHostname(bad, { stripWww: true }), bad).toBeNull();
    }
    const label63 = "a".repeat(63);
    expect(normalizeHostname(`${label63}.com`, { stripWww: true })).toBe(`${label63}.com`);
    expect(normalizeHostname(`${"a".repeat(64)}.com`, { stripWww: true })).toBeNull();
    const maxHost = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.com`;
    expect(maxHost.length).toBeLessThanOrEqual(253);
    expect(normalizeHostname(maxHost, { stripWww: true })).toBe(maxHost);
    const tooLong = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.ab.${"e".repeat(10)}.com`;
    expect(tooLong.length).toBeGreaterThan(253);
    expect(normalizeHostname(tooLong, { stripWww: true })).toBeNull();
  });
});

describe("domains preset", () => {
  it("normalizes scheme, path, query, userinfo, port, www, and case", () => {
    expect(normalize("domains", "HTTPS://WWW.Acme.com/pricing?x=1")).toBe("acme.com");
    expect(normalize("domains", "user:pw@www.acme.com:8443/path?q=1#frag")).toBe("acme.com");
    expect(normalize("domains", "  Acme.COM. ")).toBe("acme.com");
    expect(normalize("domains", "ftp://www.bücher.example/katalog")).toBe("xn--bcher-kva.example");
  });

  it("rejects IPs, brackets, bad ports, malformed hosts, and forbidden characters", () => {
    for (const bad of [
      "http://127.0.0.1/",
      "https://[::1]/",
      "[::1]:8080",
      "acme.com:abc",
      "acme.com:",
      "bad_host.com",
      "localhost",
      "acme.com\u200b",
      "\ufeffacme.com",
      "acme\u202e.com",
      "acme.com\x00",
      "acme.com\u0085",
      "acme\t.com",
      "   ",
      "",
    ]) {
      expect(normalize("domains", bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("emails preset", () => {
  it("NFKC-normalizes, lowercases, and preserves Gmail dots and +aliases", () => {
    expect(normalize("emails", " Alice@Acme.COM ")).toBe("alice@acme.com");
    expect(normalize("emails", "a.b+tag@googlemail.com")).toBe("a.b+tag@googlemail.com");
    expect(normalize("emails", "alice@WWW.Acme.com")).toBe("alice@www.acme.com");
    expect(normalize("emails", "alice@bücher.example")).toBe("alice@xn--bcher-kva.example");
    expect(normalize("emails", "ＡＬＩＣＥ＠ＡＣＭＥ．ＣＯＭ")).toBe("alice@acme.com");
    expect(normalize("emails", "alice@acme.com.")).toBe("alice@acme.com");
  });

  it("rejects multi-@, whitespace locals, oversized locals, bad domains, and forbidden chars", () => {
    for (const bad of [
      "a@b@acme.com",
      "ali ce@acme.com",
      "alice@https://acme.com",
      "alice@user@acme.com",
      "alice@acme.com:443",
      "alice@acme.com/path",
      "@acme.com",
      "alice@",
      "alice",
      `${"a".repeat(65)}@acme.com`,
      "alice@localhost",
      "alice@127.0.0.1",
      "ali\u200bce@acme.com",
      "alice\t@acme.com",
      "",
      "   ",
    ]) {
      expect(normalize("emails", bad), JSON.stringify(bad)).toBeNull();
    }
    expect(normalize("emails", `${"a".repeat(64)}@acme.com`)).toBe(`${"a".repeat(64)}@acme.com`);
  });
});

describe("exact preset", () => {
  it("NFKC-normalizes, collapses whitespace, trims, and lowercases", () => {
    expect(normalize("exact", "  Acme   Corp ")).toBe("acme corp");
    expect(normalize("exact", "Ａｃｍｅ　Ｃｏｒｐ")).toBe("acme corp");
    expect(normalize("exact", "Acme\u00a0Corp")).toBe("acme corp");
    expect(normalize("exact", "Acme, Inc.")).toBe("acme, inc.");
  });

  it("rejects blanks and forbidden control/Bidi characters", () => {
    for (const bad of ["", "   ", "\tAcme", "Acme\nCorp", "Acme\u200b", "Acme\u202eCorp", "Acme\u0000"]) {
      expect(normalize("exact", bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("normalizeList dedupe audit", () => {
  it("keeps the first-seen display string and counts duplicates and skipped rows", () => {
    const result = normalizeList("domains", [
      "Acme.com",
      "www.acme.com/path",
      "",
      "bad_host",
      "ACME.COM",
      "https://acme.com",
      "contoso.com",
    ]);
    expect(result.valid).toBe(2);
    expect(result.duplicates).toBe(3);
    expect(result.skipped).toBe(2);
    expect(result.entries).toEqual([
      { raw: "Acme.com", norm: "acme.com" },
      { raw: "contoso.com", norm: "contoso.com" },
    ]);
  });
});

describe("preset-matched sample lists", () => {
  for (const preset of PRESET_IDS) {
    it(`${preset}: 5 valid entries each side overlapping on 2`, () => {
      const { a, b } = SAMPLE_LISTS[preset];
      const na = normalizeList(preset, a);
      const nb = normalizeList(preset, b);
      expect(na.valid).toBe(5);
      expect(nb.valid).toBe(5);
      const setB = new Set(nb.entries.map((e) => e.norm));
      expect(na.entries.filter((e) => setB.has(e.norm))).toHaveLength(2);
    });
  }
});
