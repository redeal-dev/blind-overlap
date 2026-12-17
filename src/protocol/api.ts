import { isJsonObject, jcsStringify, Json, JsonObject, parseStrictJson } from "../crypto/jcs";

export const LONG_POLL_WAIT_S = 25;
export const MAX_ATTEMPTS = 5;

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSec?: number;

  constructor(status: number, code: string, message?: string, retryAfterSec?: number) {
    super(message ?? code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }

  get transient(): boolean {
    return (
      this.status === 0 ||
      this.status === 429 ||
      this.status === 502 ||
      this.status === 503 ||
      this.status === 504
    );
  }
}

export interface DealParty {
  index: bigint;
  label: string;
  committed: boolean;
  did_not_bid: boolean;
  revealed: boolean;
  commitment?: string;
}

export interface DealView {
  deal_id: string;
  mechanism: string;
  params: JsonObject;
  terms_hash?: string;
  state: string;
  server_now: bigint;
  commit_deadline: bigint;
  reveal_deadline: bigint;
  commits_closed_at?: bigint;
  next_deadline?: bigint;
  your_party_index?: bigint;
  cert_id?: string;
  parties: DealParty[];
}

export interface DealAck {
  deal_id: string;
  state: string;
  cert_id?: string;
  next_deadline?: bigint;
}

export interface CreateDealResult {
  deal_id: string;
  creator_token: string;
  party_a_token: string;
  party_b_token: string;
  state: string;
}

export type FetchLike = typeof fetch;
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface Deps {
  fetchImpl?: FetchLike;
  sleepFn?: SleepFn;
  random?: () => number;
}

function badResponse(): ApiError {
  return new ApiError(502, "BAD_RESPONSE", "The clearinghouse returned an unexpected response.");
}

export function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: string }).name === "AbortError";
}

function abortedError(): Error {
  return Object.assign(new Error("Aborted"), { name: "AbortError" });
}

export const sleep: SleepFn = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortedError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export function parseRetryAfter(value: string | null, nowMs = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed), 3600);
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - nowMs) / 1000));
}

/** Honors Retry-After when present; else jittered exponential backoff (0.5x-1.0x, capped at 8s). */
export function backoffMs(attempt: number, retryAfterSec?: number, random: () => number = Math.random): number {
  if (retryAfterSec !== undefined && Number.isFinite(retryAfterSec)) {
    return Math.max(0, retryAfterSec) * 1000;
  }
  return Math.round(Math.min(8000, 500 * 2 ** Math.min(Math.max(0, attempt), 4)) * (0.5 + 0.5 * random()));
}

interface RequestOptions {
  token?: string;
  body?: Json;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

interface RawResponse {
  status: number;
  text: string;
  res: Response;
}

async function send(method: "GET" | "POST", path: string, opts: RequestOptions = {}): Promise<RawResponse> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (opts.token) headers.Authorization = "Bearer " + opts.token;
  const init: RequestInit = {
    method,
    headers,
    signal: opts.signal,
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  };
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = jcsStringify(opts.body);
  }
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(path, init);
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(0, "NETWORK", "Could not reach the Redeal clearinghouse.");
  }
  try {
    return { status: res.status, text: await res.text(), res };
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(0, "NETWORK", "Could not read the clearinghouse response.");
  }
}

function errorFrom({ status, text, res }: RawResponse): ApiError {
  let code = `HTTP_${status}`;
  let message = `Clearinghouse request failed (${status}).`;
  try {
    const parsed = parseStrictJson(text);
    if (isJsonObject(parsed)) {
      if (typeof parsed.error === "string") code = parsed.error;
      if (typeof parsed.message === "string") message = parsed.message;
    }
  } catch {
    /* non-JSON proxy or gateway error */
  }
  return new ApiError(status, code, message, parseRetryAfter(res.headers.get("retry-after")));
}

function parseObject(r: RawResponse): JsonObject {
  if (r.status < 200 || r.status >= 300) throw errorFrom(r);
  let parsed: Json;
  try {
    parsed = parseStrictJson(r.text);
  } catch {
    throw badResponse();
  }
  if (!isJsonObject(parsed)) throw badResponse();
  return parsed;
}

async function requestJson(method: "GET" | "POST", path: string, opts: RequestOptions = {}): Promise<JsonObject> {
  return parseObject(await send(method, path, opts));
}

function asDeal(v: JsonObject): DealView {
  if (
    typeof v.deal_id !== "string" ||
    typeof v.mechanism !== "string" ||
    !isJsonObject(v.params) ||
    typeof v.state !== "string" ||
    !Array.isArray(v.parties)
  ) {
    throw badResponse();
  }
  return v as unknown as DealView;
}

function asAck(v: JsonObject): DealAck {
  if (typeof v.deal_id !== "string" || typeof v.state !== "string") throw badResponse();
  return {
    deal_id: v.deal_id,
    state: v.state,
    ...(typeof v.cert_id === "string" ? { cert_id: v.cert_id } : {}),
    ...(typeof v.next_deadline === "bigint" ? { next_deadline: v.next_deadline } : {}),
  };
}

export function getStatus(deps: Deps = {}): Promise<JsonObject> {
  return requestJson("GET", "/api/v1/status", { fetchImpl: deps.fetchImpl });
}

/** Creates a fixed-TTL overlap.v1 deal (commit 1800s / reveal 600s); never includes role or names. */
export async function createDeal(
  input: { mode: string; maxItems: number; termsHash: string; signal?: AbortSignal },
  deps: Deps = {},
): Promise<CreateDealResult> {
  const v = await requestJson("POST", "/api/v1/deals", {
    fetchImpl: deps.fetchImpl,
    signal: input.signal,
    body: {
      mechanism: "overlap.v1",
      parties: [{ label: "Party A" }, { label: "Party B" }],
      params: { mode: input.mode, max_items: BigInt(input.maxItems) },
      commit_ttl_s: 1800n,
      reveal_ttl_s: 600n,
      terms_hash: input.termsHash,
    },
  });
  const parties = v.parties;
  const first = Array.isArray(parties) ? parties[0] : undefined;
  const second = Array.isArray(parties) ? parties[1] : undefined;
  if (
    typeof v.deal_id !== "string" ||
    typeof v.creator_token !== "string" ||
    !isJsonObject(first) ||
    !isJsonObject(second) ||
    typeof first.invite_token !== "string" ||
    typeof second.invite_token !== "string"
  ) {
    throw badResponse();
  }
  return {
    deal_id: v.deal_id,
    creator_token: v.creator_token,
    party_a_token: first.invite_token,
    party_b_token: second.invite_token,
    state: typeof v.state === "string" ? v.state : "OPEN",
  };
}

export async function getDeal(
  dealId: string,
  token: string,
  signal?: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<DealView> {
  return asDeal(await requestJson("GET", `/api/v1/deals/${dealId}`, { token, signal, fetchImpl }));
}

/** Long-poll: always sends both `after_state` and `wait_s=25` together. */
export async function longPollDeal(
  dealId: string,
  token: string,
  afterState: string,
  signal?: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<DealView> {
  const qs = `after_state=${encodeURIComponent(afterState)}&wait_s=${LONG_POLL_WAIT_S}`;
  return asDeal(await requestJson("GET", `/api/v1/deals/${dealId}?${qs}`, { token, signal, fetchImpl }));
}

async function withRetry<T>(call: () => Promise<T>, deps: Deps, signal?: AbortSignal): Promise<T> {
  const sleepFn = deps.sleepFn ?? sleep;
  const random = deps.random ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortedError();
    try {
      return await call();
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      if (attempt >= MAX_ATTEMPTS || !(err instanceof ApiError) || !err.transient) throw err;
      try {
        await sleepFn(backoffMs(attempt, err.retryAfterSec, random), signal);
      } catch {
        throw abortedError();
      }
    }
  }
}

export function getDealWithRetry(
  dealId: string,
  token: string,
  signal?: AbortSignal,
  deps: Deps = {},
): Promise<DealView> {
  return withRetry(() => getDeal(dealId, token, signal, deps.fetchImpl), deps, signal);
}

export function commitDealWithRetry(
  dealId: string,
  token: string,
  commitment: string,
  signal?: AbortSignal,
  deps: Deps = {},
): Promise<DealAck> {
  return withRetry(
    async () =>
      asAck(
        await requestJson("POST", `/api/v1/deals/${dealId}/commit`, {
          token,
          signal,
          fetchImpl: deps.fetchImpl,
          body: { commitment },
        }),
      ),
    deps,
    signal,
  );
}

export async function revealDeal(
  dealId: string,
  token: string,
  input: { tags: string[] },
  saltHex: string,
  signal?: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<DealAck> {
  return asAck(
    await requestJson("POST", `/api/v1/deals/${dealId}/reveal`, {
      token,
      signal,
      fetchImpl,
      body: { input: { tags: input.tags }, salt: saltHex },
    }),
  );
}

export async function cancelDeal(
  dealId: string,
  creatorToken: string,
  fetchImpl?: FetchLike,
): Promise<DealAck> {
  return asAck(await requestJson("POST", `/api/v1/deals/${dealId}/cancel`, { token: creatorToken, fetchImpl }));
}

export async function cancelDealBestEffort(
  dealId: string,
  creatorToken: string,
  fetchImpl?: FetchLike,
): Promise<void> {
  try {
    await cancelDeal(dealId, creatorToken, fetchImpl);
  } catch {
    /* deal expires on its own */
  }
}

export async function getCertificateRaw(
  certId: string,
  signal?: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<string> {
  const raw = await send("GET", `/api/v1/certificates/${certId}`, { signal, fetchImpl });
  if (raw.status < 200 || raw.status >= 300) throw errorFrom(raw);
  return raw.text;
}

export function getCertificateWithRetry(
  certId: string,
  signal: AbortSignal | undefined,
  deps: Deps,
): Promise<string> {
  return withRetry(() => getCertificateRaw(certId, signal, deps.fetchImpl), deps, signal);
}

export interface RevealPayload {
  sortedTags: string[];
  saltHex: string;
}

export type SessionOutcome =
  | { kind: "cert"; raw: string }
  | { kind: "expired" }
  | { kind: "cancelled" }
  | { kind: "seat_taken" }
  | { kind: "error"; code: string; message: string }
  | { kind: "aborted" };

export interface SessionOptions {
  dealId: string;
  token: string;
  partyIndex: bigint;
  reveal: RevealPayload;
  onUpdate?: (deal: DealView, skewSec: number) => void;
  signal?: AbortSignal;
  deps?: Deps;
}

function skewOf(deal: DealView): number {
  return typeof deal.server_now === "bigint" ? Number(deal.server_now) - Math.floor(Date.now() / 1000) : 0;
}

function errorOutcome(err: unknown): SessionOutcome {
  if (err instanceof ApiError) return { kind: "error", code: err.code, message: err.message };
  return {
    kind: "error",
    code: "UNEXPECTED",
    message: err instanceof Error ? err.message : "Unexpected error.",
  };
}

/** Polls a committed deal: auto-reveals (re-revealing after restart/409), uses the direct cert shortcut, returns terminal outcomes. */
export async function runSession(opts: SessionOptions): Promise<SessionOutcome> {
  const { dealId, token, partyIndex, reveal, onUpdate, signal } = opts;
  const deps: Required<Deps> = {
    fetchImpl: opts.deps?.fetchImpl ?? fetch,
    sleepFn: opts.deps?.sleepFn ?? sleep,
    random: opts.deps?.random ?? Math.random,
  };
  const { fetchImpl, sleepFn, random } = deps;
  let afterState = "OPEN";
  let resync = false;
  let attempt = 0;

  const backoff = async (err: ApiError): Promise<SessionOutcome | null> => {
    if (signal?.aborted) return { kind: "aborted" };
    if (err.transient) {
      try {
        await sleepFn(backoffMs(attempt++, err.retryAfterSec, random), signal);
      } catch {
        return { kind: "aborted" };
      }
      return null;
    }
    if (err.status === 401 || err.status === 403) {
      return { kind: "error", code: "UNAUTHORIZED", message: "This link is no longer valid for this check." };
    }
    return { kind: "error", code: err.code, message: err.message };
  };

  const finish = async (certId: string): Promise<SessionOutcome> => {
    try {
      return { kind: "cert", raw: await getCertificateWithRetry(certId, signal, deps) };
    } catch (err) {
      return isAbortError(err) || signal?.aborted ? { kind: "aborted" } : errorOutcome(err);
    }
  };

  const settle = async (deal: DealView): Promise<SessionOutcome | null> => {
    onUpdate?.(deal, skewOf(deal));
    afterState = deal.state;
    if (deal.state === "EXPIRED") return { kind: "expired" };
    if (deal.state === "CANCELLED") return { kind: "cancelled" };
    if (deal.state === "CERTIFIED" || deal.state === "VOID") {
      if (typeof deal.cert_id !== "string") {
        return {
          kind: "error",
          code: "BAD_RESPONSE",
          message: "The check completed without a receipt reference.",
        };
      }
      return finish(deal.cert_id);
    }
    return null;
  };

  for (;;) {
    if (signal?.aborted) return { kind: "aborted" };
    let deal: DealView;
    try {
      deal = resync
        ? await getDeal(dealId, token, signal, fetchImpl)
        : await longPollDeal(dealId, token, afterState, signal, fetchImpl);
    } catch (err) {
      if (isAbortError(err)) return { kind: "aborted" };
      if (!(err instanceof ApiError)) return errorOutcome(err);
      const out = await backoff(err);
      if (out) return out;
      resync = true;
      continue;
    }
    resync = false;
    attempt = 0;
    const done = await settle(deal);
    if (done) return done;
    if (deal.state !== "REVEALING" || !Array.isArray(deal.parties)) continue;
    const mine = deal.parties.find((p) => p && p.index === partyIndex);
    if (!mine) {
      return { kind: "error", code: "BAD_RESPONSE", message: "Your party entry is missing from the check state." };
    }
    if (mine.revealed !== false) continue;

    try {
      const ack = await revealDeal(dealId, token, { tags: reveal.sortedTags }, reveal.saltHex, signal, fetchImpl);
      attempt = 0;
      if (typeof ack.cert_id === "string") return finish(ack.cert_id);
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) return { kind: "aborted" };
      if (!(err instanceof ApiError)) return errorOutcome(err);
      if (err.status === 409) {
        try {
          const fresh = await getDeal(dealId, token, signal, fetchImpl);
          const out = await settle(fresh);
          if (out) return out;
          continue;
        } catch (inner) {
          if (isAbortError(inner) || signal?.aborted) return { kind: "aborted" };
          if (!(inner instanceof ApiError)) return errorOutcome(inner);
          const out = await backoff(inner);
          if (out) return out;
          resync = true;
          continue;
        }
      }
      const out = await backoff(err);
      if (out) return out;
      resync = true;
    }
  }
}

export type CommitConflict =
  | { kind: "seat_taken" }
  | { kind: "terminal"; state: "CERTIFIED" | "VOID" | "EXPIRED" | "CANCELLED"; certId?: string }
  | { kind: "error"; message: string };

/** 409 recovery for `/commit`: re-fetch the deal and classify seat-taken vs terminal state. */
export async function recoverCommit409(
  dealId: string,
  token: string,
  signal?: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<CommitConflict> {
  let fresh: DealView;
  try {
    fresh = await getDealWithRetry(dealId, token, signal, { fetchImpl });
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    return { kind: "error", message: err instanceof Error ? err.message : "Could not reload the check state." };
  }
  const party1 = Array.isArray(fresh.parties) ? fresh.parties[1] : undefined;
  if (fresh.your_party_index === 1n && (fresh.state === "REVEALING" || party1?.committed === true)) {
    return { kind: "seat_taken" };
  }
  if (
    fresh.state === "CERTIFIED" ||
    fresh.state === "VOID" ||
    fresh.state === "EXPIRED" ||
    fresh.state === "CANCELLED"
  ) {
    return {
      kind: "terminal",
      state: fresh.state,
      certId: typeof fresh.cert_id === "string" ? fresh.cert_id : undefined,
    };
  }
  return { kind: "error", message: "The check state changed unexpectedly. Start a new check." };
}
