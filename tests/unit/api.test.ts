import { describe, expect, it } from "vitest";
import { jcsStringify, parseStrictJson } from "../../src/crypto/jcs";
import {
  ApiError,
  backoffMs,
  cancelDealBestEffort,
  commitDealWithRetry,
  createDeal,
  getDeal,
  getDealWithRetry,
  longPollDeal,
  parseRetryAfter,
  recoverCommit409,
  runSession,
  SessionOptions,
  SessionOutcome,
} from "../../src/protocol/api";

const DEAL_ID = "d_" + "1".repeat(64);
const CERT_ID = "c_" + "2".repeat(64);
const TOKEN = "it_" + "3".repeat(64);
const CERT_RAW = '{"sample":"certificate"}';
const TAGS = ["0".repeat(63) + "1", "0".repeat(63) + "2"];
const SALT = "aa".repeat(32);

interface Step {
  method: string;
  path: RegExp;
  reply: (url: string, init: RequestInit) => Response | Promise<Response>;
}

function scripted(steps: Step[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue = [...steps];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    calls.push({ url, init });
    const step = queue.shift();
    const mismatch = !step
      ? `Unexpected request: ${method} ${url}`
      : step.method !== method || !step.path.test(url)
        ? `Unexpected request: ${method} ${url}; expected ${step.method} ${step.path}`
        : null;
    if (mismatch)
      return new Response(JSON.stringify({ error: "TEST_UNEXPECTED_REQUEST", message: mismatch }), {
        status: 500,
      });
    return step!.reply(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls, remaining: () => queue.length };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function deal(state: string, extra: Record<string, unknown> = {}) {
  return {
    deal_id: DEAL_ID,
    mechanism: "overlap.v1",
    params: { mode: "count", max_items: 250 },
    terms_hash: "sha256:" + "4".repeat(64),
    state,
    server_now: 1000,
    commit_deadline: 2800,
    reveal_deadline: 3400,
    your_party_index: 0,
    parties: [
      { index: 0, label: "Party A", committed: true, did_not_bid: false, revealed: false },
      { index: 1, label: "Party B", committed: true, did_not_bid: false, revealed: true },
    ],
    ...extra,
  };
}

const replyDeal =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    jsonResponse(status, body, headers);

const revealPayload = {
  parties: [
    { index: 0, label: "Party A", committed: true, did_not_bid: false, revealed: false },
    { index: 1, label: "Party B", committed: true, did_not_bid: false, revealed: true },
  ],
};
const alreadyRevealed = [
  { index: 0, label: "Party A", committed: true, did_not_bid: false, revealed: true },
  { index: 1, label: "Party B", committed: true, did_not_bid: false, revealed: true },
];

describe("Retry-After + backoff helpers", () => {
  it("parses delta-seconds and HTTP-date Retry-After values", () => {
    expect(parseRetryAfter("5")).toBe(5);
    expect(parseRetryAfter("0")).toBe(0);
    expect(parseRetryAfter(" 12 ")).toBe(12);
    expect(parseRetryAfter("999999")).toBe(3600);
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    expect(parseRetryAfter(new Date(now + 10_000).toUTCString(), now)).toBe(10);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it("honors Retry-After or applies bounded jittered exponential backoff", () => {
    expect(backoffMs(0, 3, () => 0.99)).toBe(3000);
    expect(backoffMs(0, undefined, () => 0)).toBe(250);
    expect(backoffMs(0, undefined, () => 1)).toBe(500);
    expect(backoffMs(1, undefined, () => 1)).toBe(1000);
    expect(backoffMs(4, undefined, () => 1)).toBe(8000);
    expect(backoffMs(20, undefined, () => 1)).toBe(8000);
    expect(backoffMs(3, undefined, () => 0.5)).toBe(3000);
  });
});

describe("API client request/response handling", () => {
  it("createDeal sends exact fixed-TTL overlap.v1 payload and parses invite token", async () => {
    const mock = scripted([
      {
        method: "POST",
        path: /^\/api\/v1\/deals$/,
        reply: () =>
          jsonResponse(201, {
            deal_id: DEAL_ID,
            state: "OPEN",
            server_now: 1000,
            creator_token: "ct_" + "a".repeat(64),
            commit_deadline: 2800,
            reveal_deadline: 3400,
            parties: [
              { index: 0, label: "Party A", invite_token: "it_" + "b".repeat(64) },
              { index: 1, label: "Party B", invite_token: TOKEN },
            ],
          }),
      },
    ]);
    const result = await createDeal(
      { mode: "count", maxItems: 250, termsHash: "sha256:" + "5".repeat(64) },
      { fetchImpl: mock.fetchImpl },
    );
    expect(result).toEqual({
      deal_id: DEAL_ID,
      creator_token: "ct_" + "a".repeat(64),
      party_a_token: "it_" + "b".repeat(64),
      party_b_token: TOKEN,
      state: "OPEN",
    });
    const call = mock.calls[0];
    expect(call.init.credentials).toBe("omit");
    expect(call.init.cache).toBe("no-store");
    const body = parseStrictJson(String(call.init.body));
    expect(jcsStringify(body)).toBe(
      `{"commit_ttl_s":1800,"mechanism":"overlap.v1","params":{"max_items":250,"mode":"count"},"parties":[{"label":"Party A"},{"label":"Party B"}],"reveal_ttl_s":600,"terms_hash":"sha256:${"5".repeat(64)}"}`,
    );
    expect(String(call.init.body)).not.toContain("role");
  });

  it("maps strict JSON error bodies and Retry-After headers to ApiError", async () => {
    const mock = scripted([
      {
        method: "POST",
        path: /^\/api\/v1\/deals$/,
        reply: () =>
          jsonResponse(429, { error: "RATE_LIMITED", message: "Slow down." }, { "retry-after": "7" }),
      },
    ]);
    await expect(
      createDeal(
        { mode: "count", maxItems: 250, termsHash: "sha256:" + "5".repeat(64) },
        { fetchImpl: mock.fetchImpl },
      ),
    ).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED", message: "Slow down.", retryAfterSec: 7 });
    const badGateway = scripted([
      { method: "GET", path: /\/deals\//, reply: () => new Response("<html>", { status: 502 }) },
    ]);
    await expect(getDeal(DEAL_ID, TOKEN, undefined, badGateway.fetchImpl)).rejects.toMatchObject({
      status: 502,
      code: "HTTP_502",
    });
    const malformed = scripted([
      { method: "GET", path: /\/deals\//, reply: () => new Response("[1,2]", { status: 200 }) },
    ]);
    await expect(getDeal(DEAL_ID, TOKEN, undefined, malformed.fetchImpl)).rejects.toMatchObject({
      code: "BAD_RESPONSE",
    });
    const network = scripted([
      {
        method: "GET",
        path: /\/deals\//,
        reply: () => {
          throw new TypeError("fetch failed");
        },
      },
    ]);
    const err = await getDeal(DEAL_ID, TOKEN, undefined, network.fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "NETWORK" });
  });

  it("longPollDeal always sends both after_state and wait_s=25", async () => {
    const mock = scripted([
      { method: "GET", path: /\/api\/v1\/deals\//, reply: replyDeal(deal("COMMITTING")) },
    ]);
    const d = await longPollDeal(DEAL_ID, TOKEN, "COMMITTING", undefined, mock.fetchImpl);
    expect(d.state).toBe("COMMITTING");
    expect(mock.calls[0].url).toBe(`/api/v1/deals/${DEAL_ID}?after_state=COMMITTING&wait_s=25`);
    expect((mock.calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer " + TOKEN);
  });

  it("getDealWithRetry honors Retry-After and jittered backoff on 429/503", async () => {
    const sleeps: number[] = [];
    const mock = scripted([
      {
        method: "GET",
        path: /\/deals\//,
        reply: () => jsonResponse(429, { error: "RATE_LIMITED", message: "Later" }, { "retry-after": "2" }),
      },
      {
        method: "GET",
        path: /\/deals\//,
        reply: () => jsonResponse(503, { error: "SIGNER_UNAVAILABLE", message: "Signer" }),
      },
      { method: "GET", path: /\/deals\//, reply: replyDeal(deal("COMMITTING")) },
    ]);
    const d = await getDealWithRetry(DEAL_ID, TOKEN, undefined, {
      fetchImpl: mock.fetchImpl,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    });
    expect(d.state).toBe("COMMITTING");
    expect(sleeps).toEqual([2000, 750]);
    expect(mock.calls).toHaveLength(3);
  });

  it("commitDealWithRetry retries transient errors, honors Retry-After, and never retries 409", async () => {
    const sleeps: number[] = [];
    const mock = scripted([
      {
        method: "POST",
        path: /\/deals\/.+\/commit$/,
        reply: () => jsonResponse(503, { error: "SIGNER_UNAVAILABLE", message: "x" }, { "retry-after": "0" }),
      },
      {
        method: "POST",
        path: /\/deals\/.+\/commit$/,
        reply: () => jsonResponse(200, { deal_id: DEAL_ID, state: "COMMITTING" }),
      },
    ]);
    const ack = await commitDealWithRetry(DEAL_ID, TOKEN, "sha256:" + "6".repeat(64), undefined, {
      fetchImpl: mock.fetchImpl,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(ack.state).toBe("COMMITTING");
    expect(sleeps).toEqual([0]);
    expect(String(mock.calls[0].init.body)).toBe(`{"commitment":"sha256:${"6".repeat(64)}"}`);
    const conflict = scripted([
      {
        method: "POST",
        path: /\/deals\/.+\/commit$/,
        reply: () => jsonResponse(409, { error: "ALREADY_COMMITTED", message: "taken" }),
      },
    ]);
    await expect(
      commitDealWithRetry(DEAL_ID, TOKEN, "sha256:" + "6".repeat(64), undefined, {
        fetchImpl: conflict.fetchImpl,
      }),
    ).rejects.toMatchObject({ status: 409, code: "ALREADY_COMMITTED" });
    expect(conflict.calls).toHaveLength(1);
  });

  it("cancelDealBestEffort sends creator cancel and swallows failures", async () => {
    const ok = scripted([
      {
        method: "POST",
        path: /\/deals\/.+\/cancel$/,
        reply: () => jsonResponse(200, { deal_id: DEAL_ID, state: "CANCELLED" }),
      },
    ]);
    await expect(
      cancelDealBestEffort(DEAL_ID, "ct_" + "a".repeat(64), ok.fetchImpl),
    ).resolves.toBeUndefined();
    expect(ok.calls).toHaveLength(1);
    expect((ok.calls[0].init.headers as Record<string, string>).Authorization).toBe(
      "Bearer ct_" + "a".repeat(64),
    );
    const conflict = scripted([
      {
        method: "POST",
        path: /\/cancel$/,
        reply: () => jsonResponse(409, { error: "INVALID_STATE", message: "no" }),
      },
    ]);
    await expect(
      cancelDealBestEffort(DEAL_ID, "ct_" + "a".repeat(64), conflict.fetchImpl),
    ).resolves.toBeUndefined();
    expect(conflict.remaining()).toBe(0);
  });
});

describe("runSession resilience loop", () => {
  const baseOpts: SessionOptions = {
    dealId: DEAL_ID,
    token: TOKEN,
    partyIndex: 0n,
    reveal: { sortedTags: TAGS, saltHex: SALT },
  };
  const noSleep = async () => {};

  it("polls, auto-reveals, uses the direct cert shortcut, and fetches the certificate immediately", async () => {
    const updates: string[] = [];
    const mock = scripted([
      { method: "GET", path: /\?after_state=OPEN&wait_s=25$/, reply: replyDeal(deal("COMMITTING")) },
      {
        method: "GET",
        path: /\?after_state=COMMITTING&wait_s=25$/,
        reply: replyDeal(deal("REVEALING", revealPayload)),
      },
      {
        method: "POST",
        path: /\/deals\/.+\/reveal$/,
        reply: () => jsonResponse(200, { deal_id: DEAL_ID, state: "CERTIFIED", cert_id: CERT_ID }),
      },
      { method: "GET", path: /\/certificates\/c_/, reply: () => new Response(CERT_RAW, { status: 200 }) },
    ]);
    const outcome = await runSession({
      ...baseOpts,
      onUpdate: (d) => updates.push(d.state),
      deps: { fetchImpl: mock.fetchImpl, sleepFn: noSleep },
    });
    expect(outcome).toEqual({ kind: "cert", raw: CERT_RAW } satisfies SessionOutcome);
    expect(updates).toEqual(["COMMITTING", "REVEALING"]);
    expect(mock.remaining()).toBe(0);
    const revealBody = String(mock.calls[2].init.body);
    expect(jcsStringify(parseStrictJson(revealBody))).toBe(
      jcsStringify({ input: { tags: TAGS }, salt: SALT }),
    );
    expect(revealBody).not.toContain('"role"');
    for (const call of mock.calls.slice(0, 2)) expect(call.url).toContain("wait_s=25");
    expect((mock.calls[3].init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect((mock.calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer " + TOKEN);
  });

  it("auto-re-reveals after a transient 503 + restart resync, honoring Retry-After", async () => {
    const sleeps: number[] = [];
    const mock = scripted([
      {
        method: "GET",
        path: /\?after_state=OPEN&wait_s=25$/,
        reply: replyDeal(deal("REVEALING", revealPayload)),
      },
      {
        method: "POST",
        path: /\/reveal$/,
        reply: () =>
          jsonResponse(503, { error: "SIGNER_UNAVAILABLE", message: "busy" }, { "retry-after": "1" }),
      },
      {
        method: "GET",
        path: new RegExp(`/deals/${DEAL_ID}$`),
        reply: replyDeal(deal("REVEALING", revealPayload)),
      },
      {
        method: "POST",
        path: /\/reveal$/,
        reply: () => jsonResponse(200, { deal_id: DEAL_ID, state: "REVEALING" }),
      },
      {
        method: "GET",
        path: /\?after_state=REVEALING&wait_s=25$/,
        reply: replyDeal(deal("CERTIFIED", { cert_id: CERT_ID })),
      },
      { method: "GET", path: /\/certificates\/c_/, reply: () => new Response(CERT_RAW, { status: 200 }) },
    ]);
    const outcome = await runSession({
      ...baseOpts,
      deps: {
        fetchImpl: mock.fetchImpl,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    });
    expect(outcome).toEqual({ kind: "cert", raw: CERT_RAW });
    expect(sleeps).toEqual([1000]);
    expect(mock.calls.filter((c) => /\/reveal$/.test(c.url))).toHaveLength(2);
    expect(mock.calls[2].url).toBe(`/api/v1/deals/${DEAL_ID}`);
    expect(mock.calls[2].url).not.toContain("?");
    expect(mock.remaining()).toBe(0);
  });

  it("backs off on 429/502/504/network errors, re-syncs, and retries certificate 503", async () => {
    const sleeps: number[] = [];
    const mock = scripted([
      {
        method: "GET",
        path: /\?after_state=OPEN&wait_s=25$/,
        reply: () => jsonResponse(429, { error: "RATE_LIMITED", message: "slow" }, { "retry-after": "1" }),
      },
      { method: "GET", path: /\/deals\/.+$/, reply: () => new Response("bad gateway", { status: 502 }) },
      { method: "GET", path: /\/deals\/.+$/, reply: () => new Response("timeout", { status: 504 }) },
      {
        method: "GET",
        path: /\/deals\/.+$/,
        reply: () => {
          throw new TypeError("network down");
        },
      },
      {
        method: "GET",
        path: /\/deals\/.+$/,
        reply: replyDeal(deal("REVEALING", { parties: alreadyRevealed })),
      },
      {
        method: "GET",
        path: /\?after_state=REVEALING&wait_s=25$/,
        reply: replyDeal(deal("CERTIFIED", { cert_id: CERT_ID })),
      },
      {
        method: "GET",
        path: /\/certificates\/c_/,
        reply: () => jsonResponse(503, { error: "SIGNER_UNAVAILABLE", message: "x" }, { "retry-after": "0" }),
      },
      { method: "GET", path: /\/certificates\/c_/, reply: () => new Response(CERT_RAW, { status: 200 }) },
    ]);
    const outcome = await runSession({
      ...baseOpts,
      deps: {
        fetchImpl: mock.fetchImpl,
        random: () => 0,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    });
    expect(outcome).toEqual({ kind: "cert", raw: CERT_RAW });
    expect(sleeps).toEqual([1000, 500, 1000, 2000, 0]);
    expect(mock.remaining()).toBe(0);
    expect(mock.calls[1].url).not.toContain("?");
  });

  it("recovers from a 409 on reveal by re-fetching the deal and completing on VOID", async () => {
    const mock = scripted([
      {
        method: "GET",
        path: /\?after_state=OPEN&wait_s=25$/,
        reply: replyDeal(deal("REVEALING", revealPayload)),
      },
      {
        method: "POST",
        path: /\/reveal$/,
        reply: () => jsonResponse(409, { error: "DEAL_VOID", message: "Deal is void" }),
      },
      {
        method: "GET",
        path: new RegExp(`/deals/${DEAL_ID}$`),
        reply: replyDeal(deal("VOID", { cert_id: CERT_ID })),
      },
      { method: "GET", path: /\/certificates\/c_/, reply: () => new Response(CERT_RAW, { status: 200 }) },
    ]);
    const outcome = await runSession({ ...baseOpts, deps: { fetchImpl: mock.fetchImpl, sleepFn: noSleep } });
    expect(outcome).toEqual({ kind: "cert", raw: CERT_RAW });
    expect(mock.calls[2].url).not.toContain("?");
    expect(mock.remaining()).toBe(0);
  });

  it("returns terminal outcomes for EXPIRED and CANCELLED states", async () => {
    for (const [state, kind] of [
      ["EXPIRED", "expired"],
      ["CANCELLED", "cancelled"],
    ] as const) {
      const mock = scripted([
        { method: "GET", path: /\?after_state=OPEN&wait_s=25$/, reply: replyDeal(deal(state)) },
      ]);
      const outcome = await runSession({
        ...baseOpts,
        deps: { fetchImpl: mock.fetchImpl, sleepFn: noSleep },
      });
      expect(outcome).toEqual({ kind });
    }
  });

  it("returns aborted immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async () => {
      throw new Error("should not fetch");
    }) as unknown as typeof fetch;
    const outcome = await runSession({
      ...baseOpts,
      signal: controller.signal,
      deps: { fetchImpl, sleepFn: noSleep },
    });
    expect(outcome).toEqual({ kind: "aborted" });
  });

  it("maps 401 on the polling loop to a terminal unauthorized error", async () => {
    const mock = scripted([
      {
        method: "GET",
        path: /\?after_state=OPEN&wait_s=25$/,
        reply: () => jsonResponse(401, { error: "UNAUTHORIZED", message: "x" }),
      },
    ]);
    const outcome = await runSession({ ...baseOpts, deps: { fetchImpl: mock.fetchImpl, sleepFn: noSleep } });
    expect(outcome).toMatchObject({ kind: "error", code: "UNAUTHORIZED" });
  });
});

describe("recoverCommit409", () => {
  const reply = (body: unknown) => {
    const mock = scripted([{ method: "GET", path: /\/deals\//, reply: replyDeal(body) }]);
    return mock.fetchImpl;
  };

  it("classifies seat-taken for REVEALING or parties[1].committed === true with your_party_index 1", async () => {
    const revealing = await recoverCommit409(
      DEAL_ID,
      TOKEN,
      undefined,
      reply(deal("REVEALING", { your_party_index: 1 })),
    );
    expect(revealing).toEqual({ kind: "seat_taken" });
    const committed = await recoverCommit409(
      DEAL_ID,
      TOKEN,
      undefined,
      reply(
        deal("COMMITTING", {
          your_party_index: 1,
          parties: [
            { index: 0, label: "Party A", committed: true, did_not_bid: false, revealed: false },
            { index: 1, label: "Party B", committed: true, did_not_bid: false, revealed: false },
          ],
        }),
      ),
    );
    expect(committed).toEqual({ kind: "seat_taken" });
  });

  it("classifies terminal states and errors", async () => {
    expect(await recoverCommit409(DEAL_ID, TOKEN, undefined, reply(deal("EXPIRED")))).toEqual({
      kind: "terminal",
      state: "EXPIRED",
      certId: undefined,
    });
    expect(
      await recoverCommit409(DEAL_ID, TOKEN, undefined, reply(deal("VOID", { cert_id: CERT_ID }))),
    ).toEqual({ kind: "terminal", state: "VOID", certId: CERT_ID });
    const failing = scripted([
      { method: "GET", path: /\/deals\//, reply: () => jsonResponse(401, { error: "UNAUTHORIZED", message: "x" }) },
    ]);
    expect((await recoverCommit409(DEAL_ID, TOKEN, undefined, failing.fetchImpl)).kind).toBe("error");
  });

  it("retries transient errors while recovering a 409 and propagates aborts", async () => {
    const mock = scripted([
      {
        method: "GET",
        path: /\/deals\//,
        reply: () => jsonResponse(503, { error: "SIGNER_UNAVAILABLE", message: "restarting" }, { "retry-after": "0" }),
      },
      { method: "GET", path: /\/deals\//, reply: replyDeal(deal("EXPIRED")) },
    ]);
    expect(await recoverCommit409(DEAL_ID, TOKEN, undefined, mock.fetchImpl)).toEqual({
      kind: "terminal",
      state: "EXPIRED",
      certId: undefined,
    });
    expect(mock.calls).toHaveLength(2);
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async () => {
      throw new Error("should not fetch");
    }) as unknown as typeof fetch;
    await expect(recoverCommit409(DEAL_ID, TOKEN, controller.signal, fetchImpl)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
