import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { jcsStringify, JsonObject, lowercaseHex, utf8 } from "../../src/crypto/jcs";

const pair = ml_dsa65.keygen(new Uint8Array(32).fill(7));
export const TEST_SECRET_KEY = pair.secretKey;
export const TEST_PUBKEY = "mldsa65:" + lowercaseHex(pair.publicKey);

export const D_ID = "d_" + "1".repeat(64);
export const C_ID = "c_" + "2".repeat(64);
export const T_HASH = "sha256:" + "3".repeat(64);
export const COMMIT_A = "sha256:" + "4".repeat(64);
export const COMMIT_B = "sha256:" + "5".repeat(64);
export const TAG1 = "0".repeat(63) + "1";
export const TAG2 = "0".repeat(63) + "2";
export const TAG3 = "0".repeat(63) + "a";

export const PARTIES = [
  { index: 0n, label: "Party A", commitment: COMMIT_A },
  { index: 1n, label: "Party B", commitment: COMMIT_B },
];

export function computedPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cert_version: "2",
    cert_id: C_ID,
    deal_id: D_ID,
    outcome: "COMPUTED",
    mechanism: "overlap.v1",
    terms_hash: T_HASH,
    parties: PARTIES,
    result: { method: "sealed_overlap", mode: "count", max_items: 250n, overlap: true, overlap_count: 2n },
    properties: ["sealed_sets"],
    timing: { created_at: 100n, commits_closed_at: 110n, reveals_closed_at: 120n, computed_at: 130n },
    ...overrides,
  };
}

export function voidPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cert_version: "2",
    cert_id: C_ID,
    deal_id: D_ID,
    outcome: "VOID",
    mechanism: "overlap.v1",
    terms_hash: T_HASH,
    parties: PARTIES,
    result: null,
    properties: [],
    timing: { created_at: 100n, commits_closed_at: 110n, computed_at: 200n },
    void_flakers: [{ index: 1n, label: "Party B", commitment: COMMIT_B }],
    ...overrides,
  };
}

export function signPayload(payload: Record<string, unknown>): string {
  const unsigned = payload as unknown as JsonObject;
  const sig = ml_dsa65.sign(utf8(jcsStringify(unsigned)), TEST_SECRET_KEY);
  const full = Object.assign(Object.create(null), unsigned);
  full.signature = "mldsa65:" + lowercaseHex(sig);
  return jcsStringify(full);
}
