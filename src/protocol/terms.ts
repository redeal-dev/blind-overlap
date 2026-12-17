/** terms_hash binding, #fragment parsing/masking, and Party B pre-commit verification checks. */
import {
  base64UrlDecodeStrict,
  base64UrlEncode,
  Bytes,
  isJsonObject,
  jcsStringify,
  Json,
  JsonObject,
  utf8,
} from "../crypto/jcs";
import { sha256Tag } from "../crypto/blind";
import { OVERLAP_MODES, OverlapMode } from "../crypto/verify";
import type { DealView } from "./api";
import { PRESET_IDS, PresetId } from "./normalize";

export const MAX_ITEMS_OPTIONS = [100, 250, 1000] as const;
export type MaxItems = (typeof MAX_ITEMS_OPTIONS)[number];
export const DEFAULT_MAX_ITEMS: MaxItems = 250;

export const INVITE_TOKEN_RE = /^it_[0-9a-f]{64}$/;
export const DEAL_ID_RE = /^d_[0-9a-f]{64}$/;
export const REVEAL_WINDOW_S = 600n;
export const MIN_REMAINING_S = 30n;
export const CAUTION_REMAINING_S = 180n;

export const MODE_DESCRIPTIONS: Record<OverlapMode, string> = {
  count: "Both sides learn how many items match, not which ones.",
  exists: "Both sides learn only whether at least one item matches overall.",
  tags: "Both sides see the exact matching items.",
};

export async function computeTermsHash(input: {
  mode: string;
  maxItems: number;
  presetId: PresetId;
  p0B64Url: string;
}): Promise<string> {
  const p0Bind = await sha256Tag(utf8("blind-overlap-p0-bind-v1:" + input.p0B64Url));
  const terms: Json = {
    max_items: BigInt(input.maxItems),
    mode: input.mode,
    p0_bind: p0Bind,
    preset_id: input.presetId,
  };
  return sha256Tag(utf8(jcsStringify(terms)));
}

export function generateP0(): { p0Bytes: Bytes; p0B64Url: string } {
  const p0Bytes = crypto.getRandomValues(new Uint8Array(32));
  return { p0Bytes, p0B64Url: base64UrlEncode(p0Bytes) };
}

export interface FragmentSecret {
  inviteToken: string;
  p0B64Url: string;
  p0Bytes: Bytes;
  presetId: PresetId;
}

/** Bootstrap capture of Location.hash on /join/* (parsed once before React renders). */
export interface JoinBootstrap {
  secret: FragmentSecret | null;
  hadFragment: boolean;
}

export function buildInviteLink(
  origin: string,
  dealId: string,
  inviteToken: string,
  p0B64Url: string,
  presetId: PresetId,
): string {
  return `${origin}/join/${dealId}#t=${inviteToken}&p=${p0B64Url}&n=${presetId}`;
}

/** Masked preview for on-screen display (never reveals fragment secrets). */
export function maskInviteLink(origin: string, dealId: string, presetId: PresetId): string {
  return `${origin}/join/${dealId.slice(0, 10)}…${dealId.slice(-4)}#t=••••••••&p=••••••&n=${presetId}`;
}

/** Strict fragment parser: requires exactly `t`, `p`, `n`; rejects non-canonical Base64url. */
export function parseFragment(hash: string): FragmentSecret | null {
  if (!hash.startsWith("#") || hash.length < 2) return null;
  const parts = new Map<string, string>();
  for (const pair of hash.slice(1).split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) return null;
    const key = pair.slice(0, eq);
    if (parts.has(key)) return null;
    parts.set(key, pair.slice(eq + 1));
  }
  if (parts.size !== 3) return null;
  const t = parts.get("t");
  const p = parts.get("p");
  const n = parts.get("n");
  if (
    !t ||
    !p ||
    !n ||
    !INVITE_TOKEN_RE.test(t) ||
    !(PRESET_IDS as readonly string[]).includes(n) ||
    !/^[A-Za-z0-9_-]{43}$/.test(p)
  ) {
    return null;
  }
  const p0Bytes = base64UrlDecodeStrict(p);
  return p0Bytes && p0Bytes.length === 32
    ? { inviteToken: t, p0B64Url: p, p0Bytes, presetId: n as PresetId }
    : null;
}

export type PrecheckResult =
  | {
      kind: "ok";
      deal: DealView;
      mode: OverlapMode;
      maxItems: MaxItems;
      presetId: PresetId;
      termsHash: string;
      skewSec: number;
    }
  | { kind: "expired" }
  | { kind: "cancelled" }
  | { kind: "seat_taken" }
  | { kind: "expiring" }
  | { kind: "tampered"; reason: string };

function isMaxItems(v: unknown): v is bigint {
  return v === 100n || v === 250n || v === 1000n;
}

/** Party B mandatory pre-commit checks (all integer fields checked as bigint; fail closed). */
export async function precheckPartyB(
  rawDeal: Json,
  secret: FragmentSecret,
  dealId: string,
): Promise<PrecheckResult> {
  const bad = (reason: string): PrecheckResult => ({ kind: "tampered", reason });
  if (!isJsonObject(rawDeal)) return bad("The check response was malformed.");
  const d: JsonObject = rawDeal;
  if (d.deal_id !== dealId) return bad("The check ID does not match this invite link.");
  if (d.state === "EXPIRED") return { kind: "expired" };
  if (d.state === "CANCELLED") return { kind: "cancelled" };

  const rawParties = d.parties;
  const party1 = Array.isArray(rawParties) ? rawParties[1] : undefined;
  if (
    d.state === "REVEALING" ||
    d.state === "CERTIFIED" ||
    d.state === "VOID" ||
    (isJsonObject(party1) && party1.committed === true)
  ) {
    return { kind: "seat_taken" };
  }
  if (d.state !== "OPEN" && d.state !== "COMMITTING") {
    return bad("This check is not open for new partners.");
  }
  if (d.mechanism !== "overlap.v1") return bad("This invite is for a different check mechanism.");
  if (!Array.isArray(rawParties) || rawParties.length !== 2) return bad("Unexpected party list.");
  const party0 = rawParties[0];
  if (!isJsonObject(party0) || !isJsonObject(party1)) return bad("Malformed party entries.");
  if (party0.label !== "Party A" || party1.label !== "Party B") return bad("Unexpected party labels.");
  if (party0.index !== 0n || party1.index !== 1n) return bad("Unexpected party indices.");
  if (d.your_party_index !== 1n) return bad("You are not Party B on this check.");
  if (party1.committed !== false || party1.did_not_bid !== false) {
    return bad("The partner seat is not available.");
  }

  const params = d.params;
  if (!isJsonObject(params)) return bad("Malformed check parameters.");
  const keys = Object.keys(params).sort();
  if (keys.length !== 2 || keys[0] !== "max_items" || keys[1] !== "mode") {
    return bad("Unexpected check parameters.");
  }
  const mode = params.mode;
  if (typeof mode !== "string" || !(OVERLAP_MODES as readonly string[]).includes(mode)) {
    return bad("Invalid disclosure mode.");
  }
  if (!isMaxItems(params.max_items)) return bad("Invalid item cap.");

  const maxItemsRaw = params.max_items;
  const serverNow = d.server_now;
  const commitDeadline = d.commit_deadline;
  const revealDeadline = d.reveal_deadline;
  if (typeof serverNow !== "bigint" || typeof commitDeadline !== "bigint" || typeof revealDeadline !== "bigint") {
    return bad("Malformed check deadlines.");
  }
  if (revealDeadline - commitDeadline !== REVEAL_WINDOW_S) {
    return bad("The reveal window does not match this protocol version.");
  }

  const termsHash = await computeTermsHash({
    mode,
    maxItems: Number(maxItemsRaw),
    presetId: secret.presetId,
    p0B64Url: secret.p0B64Url,
  });
  if (d.terms_hash !== termsHash) {
    return bad("The check settings do not match this invite link.");
  }
  if (commitDeadline - serverNow < MIN_REMAINING_S) return { kind: "expiring" };

  return {
    kind: "ok",
    deal: d as unknown as DealView,
    mode: mode as OverlapMode,
    maxItems: Number(maxItemsRaw) as MaxItems,
    presetId: secret.presetId,
    termsHash,
    skewSec: Number(serverNow) - Math.floor(Date.now() / 1000),
  };
}
