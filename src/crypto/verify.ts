/** Offline ML-DSA-65 signature + closed-key structural verifier for overlap.v1 certificates. */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  hasOwn,
  hexToBytes,
  isJsonObject,
  jcsStringify,
  JsonObject,
  parseStrictJson,
  utf8,
  utf8Length,
} from "./jcs";
import { PUBKEY_RE } from "./pubkey";

export const SIG_RE = /^mldsa65:[0-9a-f]{6618}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const CERT_ID_RE = /^c_[0-9a-f]{64}$/;
const DEAL_ID_RE = /^d_[0-9a-f]{64}$/;
const BIDI_ZW_RE = /[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

export const OVERLAP_MODES = ["exists", "count", "tags"] as const;
export type OverlapMode = (typeof OVERLAP_MODES)[number];

export class CertificateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CertificateError";
  }
}

export class UnsupportedMechanismError extends Error {
  mechanism: string;

  constructor(mechanism: string) {
    super(`Unsupported mechanism: ${mechanism}`);
    this.name = "UnsupportedMechanismError";
    this.mechanism = mechanism;
  }
}

function req(cond: unknown, message: string): asserts cond {
  if (!cond) throw new CertificateError(message);
}

/** Matches Redeal's printable UTF-8 predicate (labels, external_ref). */
export function isPrintable(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || BIDI_ZW_RE.test(ch)) return false;
  }
  return true;
}

function closedKeys(obj: JsonObject, required: string[], optional: string[] = []): void {
  for (const k of Object.keys(obj)) {
    req(required.includes(k) || optional.includes(k), `Unexpected field: ${k}`);
  }
  for (const k of required) req(hasOwn(obj, k), `Missing field: ${k}`);
}

export interface CertifiedParty {
  index: bigint;
  label: string;
  commitment: string;
}

export interface CertTiming {
  created_at: bigint;
  commits_closed_at: bigint;
  reveals_closed_at?: bigint;
  computed_at: bigint;
}

export interface OverlapResult {
  method: "sealed_overlap";
  mode: OverlapMode;
  max_items: bigint;
  overlap: boolean;
  overlap_count?: bigint;
  matched_tags?: string[];
}

export interface VerifiedCert {
  cert_id: string;
  deal_id: string;
  outcome: "COMPUTED" | "VOID";
  mechanism: "overlap.v1";
  terms_hash?: string;
  external_ref?: string;
  parties: [CertifiedParty, CertifiedParty];
  result: OverlapResult | null;
  properties: string[];
  timing: CertTiming;
  void_flakers?: CertifiedParty[];
  pubkey: string;
}

export function parseCertObject(rawText: string): JsonObject {
  const parsed = parseStrictJson(rawText);
  if (!isJsonObject(parsed)) throw new CertificateError("Certificate must be a JSON object.");
  return parsed;
}

/** Verifies ML-DSA-65 over JCS(cert minus signature) with empty context (3-argument call). */
export function verifySignedPayload(cert: JsonObject, pubkey: string): boolean {
  if (!PUBKEY_RE.test(pubkey)) throw new CertificateError("Invalid ML-DSA-65 public key.");
  const sig = cert.signature;
  if (typeof sig !== "string" || !SIG_RE.test(sig)) return false;
  const payload: JsonObject = Object.create(null);
  for (const key of Object.keys(cert)) {
    if (key !== "signature") payload[key] = cert[key];
  }
  try {
    return ml_dsa65.verify(
      hexToBytes(sig.slice(8)),
      utf8(jcsStringify(payload)),
      hexToBytes(pubkey.slice(8)),
    );
  } catch {
    return false;
  }
}

function checkParty(value: unknown, expectedIndex: bigint, labels: Set<string>): CertifiedParty {
  req(isJsonObject(value), "Party entry must be an object.");
  closedKeys(value, ["index", "label", "commitment"]);
  req(typeof value.index === "bigint" && value.index === expectedIndex, "Party index mismatch.");
  const label = value.label;
  req(isPrintable(label) && label.trim() === label, "Invalid party label.");
  req(utf8Length(label) >= 1 && utf8Length(label) <= 64, "Party label length out of range.");
  req(!labels.has(label), "Duplicate party label.");
  labels.add(label);
  req(typeof value.commitment === "string" && SHA256_RE.test(value.commitment), "Invalid party commitment.");
  return { index: value.index, label, commitment: value.commitment };
}

function checkResult(result: JsonObject): OverlapResult {
  const mode = result.mode;
  req(typeof mode === "string" && (OVERLAP_MODES as readonly string[]).includes(mode), "Invalid overlap mode.");
  const m = mode as OverlapMode;
  const required = ["max_items", "method", "mode", "overlap"];
  if (m !== "exists") required.push("overlap_count");
  if (m === "tags") required.push("matched_tags");
  closedKeys(result, required);
  req(result.method === "sealed_overlap", "Invalid overlap method.");
  const maxItems = result.max_items;
  req(typeof maxItems === "bigint" && maxItems >= 1n && maxItems <= 1000n, "Invalid max_items.");
  const overlap = result.overlap;
  req(typeof overlap === "boolean", "Invalid overlap flag.");
  const out: OverlapResult = { method: "sealed_overlap", mode: m, max_items: maxItems, overlap };
  if (m === "exists") return out;

  const count = result.overlap_count;
  req(typeof count === "bigint" && count >= 0n && count <= maxItems, "Invalid overlap_count.");
  req(overlap === (count > 0n), "overlap flag disagrees with overlap_count.");
  out.overlap_count = count;
  if (m === "tags") {
    const tags = result.matched_tags;
    req(Array.isArray(tags) && tags.length === Number(count), "matched_tags length mismatch.");
    for (let i = 0; i < tags.length; i++) {
      const tag = tags[i];
      req(typeof tag === "string" && HEX64_RE.test(tag), "Invalid matched tag.");
      if (i > 0) req((tags[i - 1] as string) < tag, "matched_tags must be strictly ascending.");
    }
    out.matched_tags = tags as string[];
  }
  return out;
}

function checkTiming(value: unknown, keys: string[]): CertTiming {
  req(isJsonObject(value), "Invalid timing.");
  closedKeys(value, keys);
  for (const k of keys) req(typeof value[k] === "bigint", `Timing ${k} must be an integer.`);
  const created = value.created_at as bigint;
  const commits = value.commits_closed_at as bigint;
  const computed = value.computed_at as bigint;
  if (keys.includes("reveals_closed_at")) {
    const reveals = value.reveals_closed_at as bigint;
    req(created <= commits && commits <= reveals && reveals <= computed, "Invalid timing order.");
    return {
      created_at: created,
      commits_closed_at: commits,
      reveals_closed_at: reveals,
      computed_at: computed,
    };
  }
  req(created <= commits && commits <= computed, "Invalid timing order.");
  return { created_at: created, commits_closed_at: commits, computed_at: computed };
}

function checkVoidFlakers(cert: JsonObject, parties: [CertifiedParty, CertifiedParty]): CertifiedParty[] {
  const flakers = cert.void_flakers;
  req(Array.isArray(flakers) && flakers.length >= 1 && flakers.length <= 2, "Invalid void_flakers.");
  const out: CertifiedParty[] = [];
  let prev = -1;
  for (const item of flakers) {
    req(isJsonObject(item), "Invalid flaker entry.");
    closedKeys(item, ["index", "label", "commitment"]);
    const idx = item.index;
    req(typeof idx === "bigint" && idx >= 0n && idx <= 1n, "Invalid flaker index.");
    const n = Number(idx);
    req(prev < n, "void_flakers must be strictly ascending.");
    prev = n;
    const party = parties[n];
    req(item.label === party.label && item.commitment === party.commitment, "Flaker does not match party.");
    out.push({ index: idx, label: party.label, commitment: party.commitment });
  }
  return out;
}

/** Full structural + ML-DSA-65 verification for overlap.v1 COMPUTED and VOID certificates. */
export function verifyCertificate(rawText: string, pubkey: string): VerifiedCert {
  req(PUBKEY_RE.test(pubkey), "Invalid ML-DSA-65 public key.");
  const cert = parseCertObject(rawText);
  const mechanism = cert.mechanism;
  if (mechanism !== "overlap.v1") {
    if (typeof mechanism === "string" && mechanism.length > 0) throw new UnsupportedMechanismError(mechanism);
    throw new CertificateError("Missing or invalid mechanism.");
  }
  req(cert.cert_version === "2", "Unsupported certificate version.");
  const outcome = cert.outcome;
  req(outcome === "COMPUTED" || outcome === "VOID", "Invalid certificate outcome.");
  closedKeys(
    cert,
    [
      "cert_version",
      "cert_id",
      "deal_id",
      "outcome",
      "mechanism",
      "parties",
      "result",
      "properties",
      "timing",
      "signature",
      ...(outcome === "VOID" ? ["void_flakers"] : []),
    ],
    ["terms_hash", "external_ref"],
  );
  const certId = cert.cert_id;
  const dealId = cert.deal_id;
  req(typeof certId === "string" && CERT_ID_RE.test(certId), "Invalid cert_id.");
  req(typeof dealId === "string" && DEAL_ID_RE.test(dealId), "Invalid deal_id.");
  req(typeof cert.signature === "string" && SIG_RE.test(cert.signature), "Invalid signature format.");
  if (hasOwn(cert, "terms_hash")) {
    req(typeof cert.terms_hash === "string" && SHA256_RE.test(cert.terms_hash), "Invalid terms_hash.");
  }
  if (hasOwn(cert, "external_ref")) {
    const ref = cert.external_ref;
    req(isPrintable(ref) && utf8Length(ref) <= 128, "Invalid external_ref.");
  }
  const partiesRaw = cert.parties;
  req(Array.isArray(partiesRaw) && partiesRaw.length === 2, "overlap.v1 requires exactly two parties.");
  const labels = new Set<string>();
  const parties: [CertifiedParty, CertifiedParty] = [
    checkParty(partiesRaw[0], 0n, labels),
    checkParty(partiesRaw[1], 1n, labels),
  ];

  let result: OverlapResult | null = null;
  let properties: string[] = [];
  let timing: CertTiming;
  let voidFlakers: CertifiedParty[] | undefined;

  if (outcome === "VOID") {
    req(cert.result === null, "VOID result must be null.");
    const props = cert.properties;
    req(Array.isArray(props) && props.length === 0, "VOID properties must be empty.");
    timing = checkTiming(cert.timing, ["created_at", "commits_closed_at", "computed_at"]);
    voidFlakers = checkVoidFlakers(cert, parties);
  } else {
    const props = cert.properties;
    req(Array.isArray(props) && props.length === 1 && props[0] === "sealed_sets", "Invalid COMPUTED properties.");
    properties = ["sealed_sets"];
    req(isJsonObject(cert.result), "Invalid COMPUTED result.");
    result = checkResult(cert.result);
    timing = checkTiming(cert.timing, ["created_at", "commits_closed_at", "reveals_closed_at", "computed_at"]);
  }

  req(verifySignedPayload(cert, pubkey), "ML-DSA-65 signature verification failed.");
  return {
    cert_id: certId,
    deal_id: dealId,
    outcome,
    mechanism: "overlap.v1",
    ...(hasOwn(cert, "terms_hash") ? { terms_hash: cert.terms_hash as string } : {}),
    ...(hasOwn(cert, "external_ref") ? { external_ref: cert.external_ref as string } : {}),
    parties,
    result,
    properties,
    timing,
    ...(voidFlakers ? { void_flakers: voidFlakers } : {}),
    pubkey,
  };
}

export interface LiveBinding {
  dealId: string;
  partyIndex: bigint;
  commitment: string;
  termsHash: string;
  mode: OverlapMode;
  maxItems: number;
  localLookup?: ReadonlyMap<string, string>;
}

/** Fail-closed live-session binding; call before displaying any verified result in `/` or `/join`. */
export function assertLiveBinding(cert: VerifiedCert, session: LiveBinding): void {
  req(cert.deal_id === session.dealId, "Certificate deal ID does not match this session.");
  req(session.partyIndex === 0n || session.partyIndex === 1n, "Invalid local party index.");
  req(
    cert.parties[Number(session.partyIndex)].commitment === session.commitment,
    "Certificate commitment does not match your sealed list.",
  );
  req(cert.terms_hash === session.termsHash, "Certificate terms hash does not match this session.");
  if (cert.outcome !== "COMPUTED" || !cert.result) return;
  req(cert.result.mode === session.mode, "Certificate mode does not match this session.");
  req(cert.result.max_items === BigInt(session.maxItems), "Certificate item cap does not match this session.");
  if (session.mode !== "tags") return;
  const lookup = session.localLookup;
  req(lookup instanceof Map, "Local lookup is unavailable for tag decoding.");
  req(
    cert.result.overlap_count !== undefined && cert.result.overlap_count <= BigInt(lookup.size),
    "Matched tag count exceeds local list size.",
  );
  for (const tag of cert.result.matched_tags ?? []) {
    req(lookup.has(tag), "Matched tag is missing from the local lookup.");
  }
}

/** Attribution strictly by signed flaker index: 0n -> Party A, 1n -> Party B, both -> Both parties. */
export function flakerAttribution(cert: VerifiedCert): string {
  const indices = new Set((cert.void_flakers ?? []).map((f) => f.index));
  return indices.has(0n) && indices.has(1n) ? "Both parties" : indices.has(0n) ? "Party A" : "Party B";
}
