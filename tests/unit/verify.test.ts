import { describe, expect, it } from "vitest";
import { sha256Tag } from "../../src/crypto/blind";
import { jcsStringify, JsonObject, parseStrictJson, utf8 } from "../../src/crypto/jcs";
const lbl = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x}n` : x === undefined ? "<undefined>" : x)).slice(
    0,
    160,
  );
import {
  assertLiveBinding,
  CertificateError,
  flakerAttribution,
  UnsupportedMechanismError,
  VerifiedCert,
  verifyCertificate,
  verifySignedPayload,
} from "../../src/crypto/verify";
import {
  C_ID,
  COMMIT_A,
  COMMIT_B,
  computedPayload,
  D_ID,
  PARTIES,
  signPayload,
  TAG1,
  TAG2,
  TAG3,
  T_HASH,
  TEST_PUBKEY,
  voidPayload,
} from "./certFixture";

const verify = (payload: Record<string, unknown>): VerifiedCert =>
  verifyCertificate(signPayload(payload), TEST_PUBKEY);

describe("COMPUTED overlap.v1 verification", () => {
  it("accepts exists, count, and tags results", () => {
    const exists = verify(
      computedPayload({
        result: { method: "sealed_overlap", mode: "exists", max_items: 100n, overlap: false },
      }),
    );
    expect(exists.result).toEqual({
      method: "sealed_overlap",
      mode: "exists",
      max_items: 100n,
      overlap: false,
    });
    expect(exists.outcome).toBe("COMPUTED");
    expect(exists.terms_hash).toBe(T_HASH);
    expect(exists.pubkey).toBe(TEST_PUBKEY);

    const count = verify(computedPayload());
    expect(count.result?.overlap_count).toBe(2n);

    const tags = verify(
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "tags",
          max_items: 250n,
          overlap: true,
          overlap_count: 2n,
          matched_tags: [TAG1, TAG3],
        },
      }),
    );
    expect(tags.result?.matched_tags).toEqual([TAG1, TAG3]);
  });

  it("accepts optional external_ref and omitted terms_hash", () => {
    const p = computedPayload({ external_ref: "rfq-2026-0042" });
    delete p.terms_hash;
    const cert = verify(p);
    expect(cert.external_ref).toBe("rfq-2026-0042");
    expect(cert.terms_hash).toBeUndefined();
  });

  it("rejects structurally invalid COMPUTED certificates even when validly signed", () => {
    const cases: Record<string, unknown>[] = [
      computedPayload({ extra: 1n }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "count",
          max_items: 250n,
          overlap: true,
          overlap_count: 2n,
          extra: 1n,
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "count",
          max_items: 250n,
          overlap: false,
          overlap_count: 2n,
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "count",
          max_items: 250n,
          overlap: false,
          overlap_count: 0n,
          extra: 0n,
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "count",
          max_items: 1001n,
          overlap: false,
          overlap_count: 0n,
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "tags",
          max_items: 250n,
          overlap: true,
          overlap_count: 2n,
          matched_tags: [TAG3, TAG1],
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "tags",
          max_items: 250n,
          overlap: true,
          overlap_count: 2n,
          matched_tags: [TAG1, TAG1],
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "tags",
          max_items: 250n,
          overlap: true,
          overlap_count: 1n,
          matched_tags: [TAG1, TAG2],
        },
      }),
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "tags",
          max_items: 250n,
          overlap: true,
          overlap_count: 0n,
          matched_tags: [],
        },
      }),
      computedPayload({ parties: [{ ...PARTIES[0], role: "buyer" }, PARTIES[1]] }),
      computedPayload({ parties: [{ ...PARTIES[0], did_not_bid: true }, PARTIES[1]] }),
      computedPayload({ parties: [{ ...PARTIES[0], label: " Party A" }, PARTIES[1]] }),
      computedPayload({ parties: [PARTIES[0], { ...PARTIES[1], label: "Party A" }] }),
      computedPayload({ parties: [PARTIES[0], { ...PARTIES[1], index: 2n }] }),
      computedPayload({ parties: [PARTIES[0]] }),
      computedPayload({ properties: ["sealed_bidding"] }),
      computedPayload({
        timing: { created_at: 110n, commits_closed_at: 100n, reveals_closed_at: 120n, computed_at: 130n },
      }),
      computedPayload({ timing: { created_at: 100n, commits_closed_at: 110n, computed_at: 130n } }),
      computedPayload({ terms_hash: "sha256:" + "A".repeat(64) }),
      computedPayload({ external_ref: "bad\u200b" }),
      computedPayload({ external_ref: "   " }),
      computedPayload({ external_ref: "x".repeat(129) }),
      computedPayload({ deal_id: "d_short" }),
      computedPayload({ cert_id: "c_" + "A".repeat(64) }),
      computedPayload({ cert_version: "1" }),
      computedPayload({ outcome: "FAILED" }),
      computedPayload({ void_flakers: [] }),
    ];
    for (const [i, p] of cases.entries()) {
      expect(() => verify(p), `${i} ${lbl(p)}`).toThrow(CertificateError);
    }
  });

  it("rejects tampered signatures and wrong keys", () => {
    const raw = signPayload(computedPayload());
    const parsed = parseStrictJson(raw) as JsonObject;
    expect(verifySignedPayload(parsed, TEST_PUBKEY)).toBe(true);
    const sig = parsed.signature as string;
    const mutated = Object.assign(Object.create(null), parsed);
    mutated.signature = sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0");
    expect(verifySignedPayload(mutated, TEST_PUBKEY)).toBe(false);
    expect(() => verifyCertificate(jcsStringify(mutated), TEST_PUBKEY)).toThrow(/signature/);
    expect(() => verifyCertificate(raw, "mldsa65:" + "00".repeat(1952))).toThrow(/signature/);
  });

  it("throws UnsupportedMechanismError for non-overlap mechanisms", () => {
    expect(() => verify(computedPayload({ mechanism: "flip.v1" }))).toThrow(UnsupportedMechanismError);
    expect(() => verify(computedPayload({ mechanism: "auction.v1" }))).toThrow(UnsupportedMechanismError);
  });
});

describe("VOID overlap.v1 verification and flaker attribution", () => {
  it("accepts 1-flaker and 2-flaker VOID certs", () => {
    const one = verify(voidPayload());
    expect(one.outcome).toBe("VOID");
    expect(one.result).toBeNull();
    expect(flakerAttribution(one)).toBe("Party B");
    const two = verify(
      voidPayload({
        void_flakers: [
          { index: 0n, label: "Party A", commitment: COMMIT_A },
          { index: 1n, label: "Party B", commitment: COMMIT_B },
        ],
      }),
    );
    expect(flakerAttribution(two)).toBe("Both parties");
    const a = verify({
      ...voidPayload({ void_flakers: [{ index: 0n, label: "Party A", commitment: COMMIT_A }] }),
      timing: { created_at: 100n, commits_closed_at: 110n, computed_at: 200n },
      properties: [],
    });
    expect(flakerAttribution(a)).toBe("Party A");
  });

  it("rejects malformed VOID structures and bad flaker ordering", () => {
    const cases: Record<string, unknown>[] = [
      voidPayload({ result: {} }),
      voidPayload({ properties: ["sealed_sets"] }),
      voidPayload({ void_flakers: [] }),
      voidPayload({
        void_flakers: [
          { index: 1n, label: "Party B", commitment: COMMIT_B },
          { index: 0n, label: "Party A", commitment: COMMIT_A },
        ],
      }),
      voidPayload({
        void_flakers: [
          { index: 1n, label: "Party B", commitment: COMMIT_B },
          { index: 1n, label: "Party B", commitment: COMMIT_B },
        ],
      }),
      voidPayload({ void_flakers: [{ index: 1n, label: "Party A", commitment: COMMIT_B }] }),
      voidPayload({ void_flakers: [{ index: 1n, label: "Party B", commitment: COMMIT_A }] }),
      voidPayload({ void_flakers: [{ index: 1n, label: "Party B", commitment: COMMIT_B, extra: 1n }] }),
      voidPayload({ void_flakers: [{ index: 2n, label: "Party B", commitment: COMMIT_B }] }),
      voidPayload({
        timing: { created_at: 100n, commits_closed_at: 110n, reveals_closed_at: 120n, computed_at: 200n },
      }),
      voidPayload({ timing: { created_at: 100n, commits_closed_at: 300n, computed_at: 200n } }),
    ];
    for (const [i, p] of cases.entries()) {
      expect(() => verify(p), `${i} ${lbl(p)}`).toThrow(CertificateError);
    }
  });
});

describe("live-session binding checks", () => {
  const sessionBase = {
    dealId: D_ID,
    partyIndex: 0n,
    commitment: COMMIT_A,
    termsHash: T_HASH,
    mode: "count" as const,
    maxItems: 250,
  };

  it("passes when deal, commitment, terms hash, mode, and cap all match", () => {
    const cert = verify(computedPayload());
    expect(() => assertLiveBinding(cert, sessionBase)).not.toThrow();
    expect(() =>
      assertLiveBinding(cert, { ...sessionBase, partyIndex: 1n, commitment: COMMIT_B }),
    ).not.toThrow();
  });

  it("fails closed on any mismatched binding field", () => {
    const cert = verify(computedPayload());
    const bad = [
      { ...sessionBase, dealId: "d_" + "9".repeat(64) },
      { ...sessionBase, commitment: COMMIT_B },
      { ...sessionBase, termsHash: "sha256:" + "8".repeat(64) },
      { ...sessionBase, mode: "tags" as const },
      { ...sessionBase, maxItems: 100 },
    ];
    for (const b of bad) expect(() => assertLiveBinding(cert, b)).toThrow(CertificateError);
  });

  it("tags mode fails closed when count exceeds lookup or a matched tag is absent", () => {
    const cert = verify(
      computedPayload({
        result: {
          method: "sealed_overlap",
          mode: "tags",
          max_items: 250n,
          overlap: true,
          overlap_count: 2n,
          matched_tags: [TAG1, TAG3],
        },
      }),
    );
    const localLookup = new Map<string, string>([
      [TAG1, "a.com"],
      [TAG3, "b.com"],
    ]);
    expect(() => assertLiveBinding(cert, { ...sessionBase, mode: "tags", localLookup })).not.toThrow();
    expect(() =>
      assertLiveBinding(cert, {
        ...sessionBase,
        mode: "tags",
        localLookup: new Map([
          [TAG1, "a.com"],
          [TAG2, "x"],
        ]),
      }),
    ).toThrow(CertificateError);
    expect(() =>
      assertLiveBinding(cert, { ...sessionBase, mode: "tags", localLookup: new Map([[TAG1, "a.com"]]) }),
    ).toThrow(CertificateError);
    expect(() => assertLiveBinding(cert, { ...sessionBase, mode: "tags" })).toThrow(CertificateError);
  });

  it("VOID certs bind to session identity and skip mode/cap checks", () => {
    const cert = verify(voidPayload());
    expect(() => assertLiveBinding(cert, { ...sessionBase, mode: "tags" })).not.toThrow();
    expect(() => assertLiveBinding(cert, { ...sessionBase, commitment: COMMIT_B })).toThrow(CertificateError);
  });
});

describe("terms helpers sanity", () => {
  it("sha256Tag agrees with a manual digest check", async () => {
    const tag = await sha256Tag(utf8("abc"));
    expect(tag).toBe("sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(jcsStringify({ b: 1n, a: "x" })).toBe('{"a":"x","b":1}');
  });

  it("fixture constants remain valid shapes", () => {
    expect(C_ID).toMatch(/^c_[0-9a-f]{64}$/);
    expect(TAG2 > TAG1 && TAG3 > TAG2).toBe(true);
  });
});
