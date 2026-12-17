import { describe, expect, it } from "vitest";
import { base64UrlEncode, jcsStringify, Json, utf8 } from "../../src/crypto/jcs";
import { sha256Tag } from "../../src/crypto/blind";
import { OverlapMode } from "../../src/crypto/verify";
import { PresetId } from "../../src/protocol/normalize";
import {
  buildInviteLink,
  computeTermsHash,
  FragmentSecret,
  generateP0,
  maskInviteLink,
  parseFragment,
  precheckPartyB,
  MAX_ITEMS_OPTIONS,
} from "../../src/protocol/terms";

const DEAL_ID = "d_" + "9".repeat(64);

async function fixture(preset: PresetId = "domains", mode: OverlapMode = "count", maxItems = 250) {
  const p0B64Url = base64UrlEncode(new Uint8Array(32).fill(9));
  const secret: FragmentSecret = {
    inviteToken: "it_" + "a".repeat(64),
    p0B64Url,
    p0Bytes: new Uint8Array(32).fill(9),
    presetId: preset,
  };
  const termsHash = await computeTermsHash({ mode, maxItems, presetId: preset, p0B64Url });
  return { secret, termsHash };
}

function dealJson(termsHash: string, overrides: Record<string, unknown> = {}): Json {
  return {
    deal_id: DEAL_ID,
    mechanism: "overlap.v1",
    params: { mode: "count", max_items: 250n },
    terms_hash: termsHash,
    state: "COMMITTING",
    server_now: 1000n,
    commit_deadline: 2800n,
    reveal_deadline: 3400n,
    your_party_index: 1n,
    parties: [
      { index: 0n, label: "Party A", committed: true, did_not_bid: false, revealed: false },
      { index: 1n, label: "Party B", committed: false, did_not_bid: false, revealed: false },
    ],
    ...overrides,
  } as unknown as Json;
}

describe("terms_hash binding", () => {
  it("matches the specified construction byte-for-byte", async () => {
    const p0 = "A".repeat(43);
    const p0Bind = await sha256Tag(utf8("blind-overlap-p0-bind-v1:" + p0));
    const expected = await sha256Tag(
      utf8(`{"max_items":250,"mode":"count","p0_bind":"${p0Bind}","preset_id":"domains"}`),
    );
    await expect(
      computeTermsHash({ mode: "count", maxItems: 250, presetId: "domains", p0B64Url: p0 }),
    ).resolves.toBe(expected);
    expect(jcsStringify({ max_items: 250n, mode: "count", p0_bind: p0Bind, preset_id: "domains" })).toBe(
      `{"max_items":250,"mode":"count","p0_bind":"${p0Bind}","preset_id":"domains"}`,
    );
  });

  it("binds mode, max_items, preset, and p0", async () => {
    const base = await computeTermsHash({
      mode: "count",
      maxItems: 250,
      presetId: "domains",
      p0B64Url: "A".repeat(43),
    });
    const variants = [
      { mode: "exists", maxItems: 250, presetId: "domains" as PresetId, p0B64Url: "A".repeat(43) },
      { mode: "count", maxItems: 100, presetId: "domains" as PresetId, p0B64Url: "A".repeat(43) },
      { mode: "count", maxItems: 250, presetId: "emails" as PresetId, p0B64Url: "A".repeat(43) },
      { mode: "count", maxItems: 250, presetId: "domains" as PresetId, p0B64Url: "B".repeat(43) },
    ];
    for (const v of variants) expect(await computeTermsHash(v)).not.toBe(base);
  });
});

describe("fragment parsing and invite links", () => {
  const token = "it_" + "0123456789abcdef".repeat(4);

  it("generateP0 produces 32 bytes encoded as 43 URL-safe chars", () => {
    const { p0Bytes, p0B64Url } = generateP0();
    expect(p0Bytes).toHaveLength(32);
    expect(p0B64Url).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("round-trips a built invite link in any key order and never leaks secrets in the masked preview", () => {
    const { p0Bytes, p0B64Url } = generateP0();
    const link = buildInviteLink("https://example.test", DEAL_ID, token, p0B64Url, "emails");
    expect(link).toBe(`https://example.test/join/${DEAL_ID}#t=${token}&p=${p0B64Url}&n=emails`);
    const parsed = parseFragment(`#n=emails&p=${p0B64Url}&t=${token}`);
    expect(parsed).toEqual({
      inviteToken: token,
      p0B64Url,
      p0Bytes: expect.any(Uint8Array),
      presetId: "emails",
    });
    expect(parsed!.p0Bytes).toHaveLength(32);
    expect(Buffer.from(parsed!.p0Bytes).equals(Buffer.from(p0Bytes))).toBe(true);
    const masked = maskInviteLink("https://example.test", DEAL_ID, "emails");
    expect(masked).toContain("…");
    expect(masked).toContain("n=emails");
    expect(masked).not.toContain(token);
    expect(masked).not.toContain(p0B64Url);
    expect(masked).not.toContain(DEAL_ID);
  });

  it("rejects malformed fragments", () => {
    const goodP = base64UrlEncode(new Uint8Array(32));
    const bad: string[] = [
      "",
      "#",
      `#t=${token}&p=${goodP}`,
      `#t=${token}&p=${goodP}&n=domains&x=1`,
      `#t=${token}&p=${goodP}&n=domains&n=domains`,
      `#t=${token.toUpperCase()}&p=${goodP}&n=domains`,
      `#t=ct_${"a".repeat(64)}&p=${goodP}&n=domains`,
      `#t=it_${"a".repeat(63)}&p=${goodP}&n=domains`,
      `#t=${token}&p=${goodP}==&n=domains`,
      `#t=${token}&p=${goodP.slice(0, 42)}&n=domains`,
      `#t=${token}&p=${"A".repeat(42)}B&n=domains`,
      `#t=${token}&p=${base64UrlEncode(new Uint8Array(31))}&n=domains`,
      `#t=${token}&p=${base64UrlEncode(new Uint8Array(33))}&n=domains`,
      `#t=${token}&p=${goodP}&n=iocs`,
      `#t=${token}&p=${goodP}&n=`,
      `#t=${token}&p=${goodP}&n=domains&`,
      `#t=${token}&p=${goodP}%3D&n=domains`,
      `#t=it_%30${token.slice(6)}&p=${goodP}&n=domains`,
      `##t=${token}&p=${goodP}&n=domains`,
    ];
    for (const hash of bad) expect(parseFragment(hash), hash).toBeNull();
  });
});

describe("Party B pre-commit checks", () => {
  it("accepts a well-formed COMMITTING deal and returns typed terms", async () => {
    const { secret, termsHash } = await fixture();
    const result = await precheckPartyB(dealJson(termsHash), secret, DEAL_ID);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.mode).toBe("count");
      expect(result.maxItems).toBe(250);
      expect(result.presetId).toBe("domains");
      expect(result.termsHash).toBe(termsHash);
      expect(typeof result.skewSec).toBe("number");
    }
  });

  it("accepts OPEN state and exactly 30s remaining", async () => {
    const { secret, termsHash } = await fixture();
    const open = await precheckPartyB(dealJson(termsHash, { state: "OPEN" }), secret, DEAL_ID);
    expect(open.kind).toBe("ok");
    const edge = await precheckPartyB(dealJson(termsHash, { server_now: 2770n }), secret, DEAL_ID);
    expect(edge.kind).toBe("ok");
    const late = await precheckPartyB(dealJson(termsHash, { server_now: 2771n }), secret, DEAL_ID);
    expect(late.kind).toBe("expiring");
  });

  it("distinguishes seat-taken, expired, cancelled states", async () => {
    const { secret, termsHash } = await fixture();
    for (const state of ["REVEALING", "CERTIFIED", "VOID"]) {
      const r = await precheckPartyB(dealJson(termsHash, { state }), secret, DEAL_ID);
      expect(r.kind, state).toBe("seat_taken");
    }
    const committed = dealJson(termsHash, {
      parties: [
        { index: 0n, label: "Party A", committed: true, did_not_bid: false, revealed: false },
        { index: 1n, label: "Party B", committed: true, did_not_bid: false, revealed: false },
      ],
    });
    expect((await precheckPartyB(committed, secret, DEAL_ID)).kind).toBe("seat_taken");
    expect((await precheckPartyB(dealJson(termsHash, { state: "EXPIRED" }), secret, DEAL_ID)).kind).toBe(
      "expired",
    );
    expect((await precheckPartyB(dealJson(termsHash, { state: "CANCELLED" }), secret, DEAL_ID)).kind).toBe(
      "cancelled",
    );
  });

  it("rejects terms_hash mismatches from mutated mode/cap/preset/p0", async () => {
    const { secret, termsHash } = await fixture("domains", "count", 250);
    const cases: [string, FragmentSecret, Json][] = [
      ["mutated preset n", { ...secret, presetId: "emails" }, dealJson(termsHash)],
      [
        "mutated p0",
        { ...secret, p0B64Url: base64UrlEncode(new Uint8Array(32).fill(8)) },
        dealJson(termsHash),
      ],
      ["modified max_items", secret, dealJson(termsHash, { params: { mode: "count", max_items: 100n } })],
      ["modified mode", secret, dealJson(termsHash, { params: { mode: "exists", max_items: 250n } })],
      ["absent terms_hash", secret, dealJson(termsHash, { terms_hash: undefined })],
      ["wrong deal id", secret, dealJson(termsHash, { deal_id: "d_" + "8".repeat(64) })],
    ];
    for (const [label, sec, deal] of cases) {
      const r = await precheckPartyB(deal, sec, DEAL_ID);
      expect(r.kind, label).toBe("tampered");
    }
  });

  it("rejects non-integer or non-bigint/parameter/party anomalies", async () => {
    const { secret, termsHash } = await fixture();
    const anomalies: Record<string, unknown>[] = [
      { params: { mode: "count", max_items: 250 } },
      { params: { mode: "count", max_items: "250" } },
      { params: { mode: "count", max_items: 250n, item: "Acme" } },
      { params: { mode: "count" } },
      { params: { mode: "counts", max_items: 250n } },
      { server_now: 1000 },
      { commit_deadline: 2800 },
      { reveal_deadline: 3500n },
      { your_party_index: 0n },
      { mechanism: "auction.v1" },
      { state: "OPENING" },
      { parties: [{ index: 0n, label: "Party A" }] },
      {
        parties: [
          { index: 0n, label: "Vendor A" },
          { index: 1n, label: "Party B", committed: false, did_not_bid: false },
        ],
      },
      {
        parties: [
          { index: 0n, label: "Party A" },
          { index: 1n, label: "Party B", committed: false, did_not_bid: true },
        ],
      },
      {
        parties: [
          { index: 1n, label: "Party A" },
          { index: 1n, label: "Party B", committed: false, did_not_bid: false },
        ],
      },
    ];
    for (const o of anomalies) {
      const r = await precheckPartyB(dealJson(termsHash, o), secret, DEAL_ID);
      expect(
        r.kind,
        JSON.stringify(o, (_k, x) => (typeof x === "bigint" ? `${x}n` : x)),
      ).toBe("tampered");
    }
    expect((await precheckPartyB("not an object" as Json, secret, DEAL_ID)).kind).toBe("tampered");
  });

  it("supports every fixed cap option", () => {
    expect(Array.from(MAX_ITEMS_OPTIONS)).toEqual([100, 250, 1000]);
  });
});
