/** Client-side operator-blind primitives: HKDF pepper, HMAC tags, CSPRNG padding, commitments. */
import { Bytes, jcsStringify, lowercaseHex, utf8 } from "./jcs";

export interface NormEntry {
  raw: string;
  norm: string;
}

export async function sha256(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function sha256Tag(bytes: Bytes): Promise<string> {
  return "sha256:" + lowercaseHex(await sha256(bytes));
}

/** Derives the non-extractable per-deal HMAC pepper key; always zeroes p0Bytes in `finally`. */
export async function derivePepperKey(p0Bytes: Bytes, dealId: string, presetId: string): Promise<CryptoKey> {
  try {
    if (p0Bytes.length !== 32) throw new Error("p0 must be 32 bytes");
    const hkdfKey = await crypto.subtle.importKey("raw", p0Bytes, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: utf8("blind-overlap-kdf-v1:" + dealId),
        info: utf8("pepper-v1:" + presetId),
      },
      hkdfKey,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign"],
    );
  } finally {
    p0Bytes.fill(0);
  }
}

async function hmac(key: CryptoKey, presetId: string, norm: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", key, utf8("v1:" + presetId + ":" + norm));
  return lowercaseHex(new Uint8Array(sig));
}

/** Domain-separated HMAC-SHA256 blind tags: tagHex -> first-seen original display string. */
export async function blindEntries(
  pepperKey: CryptoKey,
  presetId: string,
  entries: NormEntry[],
): Promise<Map<string, string>> {
  const lookup = new Map<string, string>();
  for (const entry of entries) {
    lookup.set(await hmac(pepperKey, presetId, entry.norm), entry.raw);
  }
  return lookup;
}

export function generatePreviewKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export function previewTag(key: CryptoKey, presetId: string, norm: string): Promise<string> {
  return hmac(key, presetId, norm);
}

/** Strict ASCII/UTF-16 code-unit ordering (never bare `.sort()` or `localeCompare`). */
export function sortTags(tags: Iterable<string>): string[] {
  return Array.from(tags).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Pads with fresh CSPRNG dummy tags (never derived from the pepper key) and returns sorted tags. */
export function padTags(localLookup: ReadonlyMap<string, string>, maxItems: number): string[] {
  if (localLookup.size < 1 || localLookup.size > maxItems) {
    throw new Error("valid item count out of range");
  }
  const padded = new Set(localLookup.keys());
  while (padded.size < maxItems) {
    padded.add(lowercaseHex(crypto.getRandomValues(new Uint8Array(32))));
  }
  return sortTags(padded);
}

/** Redeal overlap.v1 commitment: sha256(JCS({tags}) || raw salt bytes). */
export async function commitmentForTags(sortedTags: string[], saltBytes: Uint8Array): Promise<string> {
  const inputJcs = utf8(jcsStringify({ tags: sortedTags }));
  const preimage = new Uint8Array(inputJcs.length + saltBytes.length);
  preimage.set(inputJcs, 0);
  preimage.set(saltBytes, inputJcs.length);
  try {
    return await sha256Tag(preimage);
  } finally {
    preimage.fill(0);
  }
}
