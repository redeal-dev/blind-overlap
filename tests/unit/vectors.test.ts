import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commitmentForTags } from "../../src/crypto/blind";
import { hexToBytes, lowercaseHex } from "../../src/crypto/jcs";
import {
  activePubkey,
  PINNED_PUBKEY,
  PINNED_PUBKEY_SHA256,
  pubkeyFingerprint,
  resolvePubkey,
} from "../../src/crypto/pubkey";
import { parseCertObject, verifySignedPayload } from "../../src/crypto/verify";

const read = (rel: string) => readFileSync(new URL(`../../vectors/${rel}`, import.meta.url), "utf8");

describe("pinned redeal.dev public key", () => {
  it("matches vectors/redeal.dev.pubkey byte-for-byte and the pinned raw-key SHA-256", async () => {
    const fromFile = read("redeal.dev.pubkey").trim();
    expect(fromFile).toMatch(/^mldsa65:[0-9a-f]{3904}$/);
    expect(PINNED_PUBKEY).toBe(fromFile);
    expect(activePubkey).toBe(PINNED_PUBKEY);
    expect(hexToBytes(fromFile.slice(8)).length).toBe(1952);
    expect(await pubkeyFingerprint(PINNED_PUBKEY)).toBe(PINNED_PUBKEY_SHA256);
    expect(PINNED_PUBKEY_SHA256).toBe(
      "sha256:558a69843481afe8db71f05fefeccd6c846a9a0bd079de5c987f74bffd6a7159",
    );
    expect(resolvePubkey(undefined)).toEqual({ pubkey: PINNED_PUBKEY, isOverride: false });
    expect(resolvePubkey("")).toEqual({ pubkey: PINNED_PUBKEY, isOverride: false });
    expect(resolvePubkey(PINNED_PUBKEY)).toEqual({ pubkey: PINNED_PUBKEY, isOverride: false });
    const other = "mldsa65:" + "00".repeat(1952);
    expect(resolvePubkey(other)).toEqual({ pubkey: other, isOverride: true });
    expect(() => resolvePubkey("mldsa65:bad")).toThrow(/VITE_REDEAL_PUBKEY/);
  });
});

interface OverlapVector {
  name: string;
  deal_id: string;
  params: { mode: string; max_items: number };
  parties: { index: number; label: string; commitment: string }[];
  inputs: { tags: string[] }[];
  result: Record<string, unknown>;
  properties: string[];
}

describe("overlap_v1.json commitment parity (fixed salt aa*32)", () => {
  const cases = (JSON.parse(read("overlap_v1.json")) as { cases: OverlapVector[] }).cases;
  it("covers all 9 vectors including the 1,000-item case", () => {
    expect(cases).toHaveLength(9);
    expect(cases.some((c) => c.inputs[0].tags.length === 1000 && c.inputs[1].tags.length === 1000)).toBe(
      true,
    );
  });
  for (const c of cases) {
    it(`${c.name}: both party commitments match byte-for-byte`, async () => {
      const salt = hexToBytes("aa".repeat(32));
      for (let i = 0; i < 2; i++) {
        expect(await commitmentForTags(c.inputs[i].tags, salt)).toBe(c.parties[i].commitment);
      }
    });
  }
});

describe("kms-smoke.json raw ML-DSA-65 verification", () => {
  const raw = read("kms-smoke.json");
  const cert = parseCertObject(raw);

  it("verifies against the pinned redeal.dev key", () => {
    expect(verifySignedPayload(cert, PINNED_PUBKEY)).toBe(true);
  });

  it("fails on a 1-byte payload mutation", () => {
    const mutated = Object.assign(Object.create(null), cert);
    mutated.deal_id =
      (cert.deal_id as string).slice(0, -1) + ((cert.deal_id as string).endsWith("0") ? "1" : "0");
    expect(verifySignedPayload(mutated, PINNED_PUBKEY)).toBe(false);
  });

  it("fails on a 1-byte signature mutation", () => {
    const sig = cert.signature as string;
    const last = sig.slice(-1) === "0" ? "1" : "0";
    const mutated = Object.assign(Object.create(null), cert);
    mutated.signature = sig.slice(0, -1) + last;
    expect(verifySignedPayload(mutated, PINNED_PUBKEY)).toBe(false);
  });

  it("fails with a different public key and reports lowercase hex lengths", () => {
    const otherKey = "mldsa65:" + "00".repeat(1952);
    expect(verifySignedPayload(cert, otherKey)).toBe(false);
    expect(lowercaseHex(hexToBytes((cert.signature as string).slice(8))).length).toBe(6618);
  });
});
