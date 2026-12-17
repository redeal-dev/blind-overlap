import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { jcsStringify, lowercaseHex, utf8 } from "../../src/crypto/jcs";
import { SAMPLE_LISTS } from "../../src/protocol/normalize";
import {
  activePubkey,
  assertNoStorage,
  BASE,
  REDEAL_URL,
  copyInviteLink,
  expectNoOverflow,
  inviteLinkWith,
  newTrackedContext,
  openInvite,
  parseInviteLink,
  sealPartyA,
  sealPartyB,
  waitPreview,
  waitTerms,
  waitVerified,
} from "./helpers";

test("tamper rejection: mutated n, mutated p, and modified max_items fail via terms_hash before any /commit", async ({
  browser,
}) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  trackA.watch(A);
  const invite = await sealPartyA(A, { sample: true });

  const mutatedP0 = Buffer.alloc(32, 66).toString("base64url");
  expect(mutatedP0).not.toBe(invite.p0);
  const cases: { name: string; link: string; tamperMaxItems?: boolean }[] = [
    { name: "mutated n", link: inviteLinkWith(invite, { preset: "emails" }) },
    { name: "mutated p", link: inviteLinkWith(invite, { p0: mutatedP0 }) },
    { name: "modified max_items", link: invite.link, tamperMaxItems: true },
  ];

  for (const c of cases) {
    const { context, tracker } = await newTrackedContext(browser);
    if (c.tamperMaxItems) {
      await context.route(/\/api\/v1\/deals\/d_[0-9a-f]{64}$/, async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as any;
        if (body.params && typeof body.params.max_items === "number") body.params.max_items = 100;
        await route.fulfill({ response, json: body });
      });
    }
    const page = await context.newPage();
    tracker.watch(page);
    await openInvite(page, c.link);
    await expect(page.locator("main h1"), c.name).toHaveText("Invite link does not match this check");
    await expect(page.locator(".callout-error"), c.name).toContainText(
      "The check settings do not match this invite link.",
    );
    await expect(page.getByText("Nothing was sent.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Compare lists" })).toHaveCount(0);
    await assertNoStorage(page);
    const posts = tracker.requests.filter((r) => r.method === "POST");
    expect(posts, `${c.name} must not send any POST`).toHaveLength(0);
    tracker.assertNoLeaks({
      p0: invite.p0,
      fragmentPayload: invite.fragmentPayload,
      plaintext: [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b],
    });
    expect(tracker.pageErrors).toEqual([]);
    await context.close();
  }

  // The original invite remains valid: no tampered attempt consumed the seat.
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const B = await ctxB.newPage();
  trackB.watch(B);
  await openInvite(B, invite.link);
  await waitTerms(B);
  await expect(B.locator(".terms-grid")).toContainText("Count");
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({ p0: invite.p0, fragmentPayload: invite.fragmentPayload, plaintext: [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b] });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxB.close();
  await ctxA.close();
});

test("invalid invite paths scrub any fragment and never trap the tab behind a leave guard", async ({ browser }) => {
  const { context, tracker } = await newTrackedContext(browser);
  const page = await context.newPage();
  tracker.watch(page);
  const p0 = Buffer.alloc(32, 65).toString("base64url");
  const link = `${BASE}/join/d_short#t=it_${"a".repeat(64)}&p=${p0}&n=domains`;
  await openInvite(page, link);
  await expect(page.locator("main h1")).toHaveText("This invite link is not valid");
  await assertNoStorage(page);
  let dialogSeen = false;
  page.on("dialog", async (dialog) => {
    dialogSeen = true;
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "New check" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("See how many customers you share");
  expect(dialogSeen).toBe(false);
  await page.goto(`${BASE}/join/a/b#t=it_${"a".repeat(64)}&p=${p0}&n=domains`);
  expect(new URL(page.url()).hash).toBe("");
  for (const path of ["/JOIN/d_short", "//join/d_short"]) {
    await page.goto(`${BASE}${path}#t=it_${"a".repeat(64)}&p=${p0}&n=domains`);
    expect(new URL(page.url()).hash).toBe("");
    await expect(page.locator("main h1")).toHaveText("This invite link is not valid");
  }
  tracker.assertNoLeaks({ p0, fragmentPayload: `t=it_${"a".repeat(64)}&p=${p0}&n=domains` });
  expect(tracker.pageErrors).toEqual([]);
  await context.close();
});

test("seat already taken: racing commit gets 409 recovery; later visitors see the seat-taken screen", async ({
  browser,
}) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  trackA.watch(A);
  const invite = await sealPartyA(A, { sample: true });

  const { context: ctxB1, tracker: trackB1 } = await newTrackedContext(browser);
  const { context: ctxB2, tracker: trackB2 } = await newTrackedContext(browser);
  const B1 = await ctxB1.newPage();
  const B2 = await ctxB2.newPage();
  trackB1.watch(B1);
  trackB2.watch(B2);
  await openInvite(B1, invite.link);
  await waitTerms(B1);
  await openInvite(B2, invite.link);
  await waitTerms(B2);

  await sealPartyB(B1, { sample: true });
  await waitVerified(B1, "2 shared domains");
  await waitVerified(A, "2 shared domains");

  // B2 still holds the pre-commit terms card; its stale commit now races into a 409.
  await B2.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(B2);
  await B2.getByRole("button", { name: "Compare lists" }).click();
  await expect(B2.locator("main h1")).toHaveText("This partner seat has already been claimed", { timeout: 20_000 });
  await expect(B2.getByText("Someone has already used this one-time invite link.")).toBeVisible();
  expect(trackB2.requestBodies("POST", /\/commit$/)).toHaveLength(1);
  await assertNoStorage(B2);

  const { context: ctxB3, tracker: trackB3 } = await newTrackedContext(browser);
  const B3 = await ctxB3.newPage();
  trackB3.watch(B3);
  await openInvite(B3, invite.link);
  await expect(B3.locator("main h1")).toHaveText("This partner seat has already been claimed");
  await assertNoStorage(B3);
  expect(trackB3.requests.filter((r) => r.method === "POST")).toHaveLength(0);

  for (const tracker of [trackA, trackB1, trackB2, trackB3]) {
    tracker.assertNoLeaks({
      p0: invite.p0,
      fragmentPayload: invite.fragmentPayload,
      plaintext: [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b],
    });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxA.close();
  await ctxB1.close();
  await ctxB2.close();
  await ctxB3.close();
});

test("list input: preset preservation, pasted multi-column rules, CSV override, and 5 MiB cap", async ({
  browser,
}) => {
  const { context, tracker } = await newTrackedContext(browser);
  const page = await context.newPage();
  tracker.watch(page);
  await page.goto(`${BASE}/`);

  await expect(page.locator(".audit-line")).toHaveText("0 valid, 0 skipped, 0 duplicates");
  await expect(page.getByRole("button", { name: "Create invite link" })).toBeDisabled();

  const textarea = page.locator("#list-textarea");
  await textarea.fill("Acme.com\nwww.contoso.com\n\nbad host\nacme.com");
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 2 skipped, 1 duplicate");
  await waitPreview(page);
  await expect(page.locator(".wire-chip").nth(0)).toHaveText("Acme.com");
  await expect(page.locator(".wire-chip").nth(1)).toHaveText("acme.com");

  await page.locator(".seg-btn", { hasText: /^Emails$/ }).click();
  await expect(textarea).toHaveValue("Acme.com\nwww.contoso.com\n\nbad host\nacme.com");
  await expect(page.locator(".audit-line")).toHaveText("0 valid, 5 skipped, 0 duplicates");
  await expect(page.getByText("Emails keep Gmail dots and +aliases as written.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create invite link" })).toBeDisabled();
  await expect(page.locator(".wire-preview")).toHaveCount(0);

  await page.locator(".seg-btn", { hasText: /^Domains$/ }).click();
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 2 skipped, 1 duplicate");

  // Exact Text never comma-splits equal two-column lines; Domains does.
  await page.locator(".seg-btn", { hasText: /^Exact Text$/ }).click();
  await textarea.fill("Acme, Inc.\nBeta, LLC");
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");
  await waitPreview(page);
  await expect(page.locator(".wire-chip").nth(0)).toHaveText("Acme, Inc.");
  await expect(page.locator(".wire-chip").nth(1)).toHaveText("acme, inc.");
  await expect(page.locator(".table-controls")).toHaveCount(0);
  await expect(page.getByText("Use Domains for company lists (Acme Inc. and Acme Corp will not match).")).toBeVisible();

  await page.locator(".seg-btn", { hasText: /^Domains$/ }).click();
  await expect(page.locator(".table-controls")).toBeVisible();
  await expect(page.locator(".audit-line")).toHaveText("0 valid, 2 skipped, 0 duplicates");
  await textarea.fill("acme.com,extra\nbeta.com,extra");
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");
  await waitPreview(page);
  await expect(page.locator(".wire-chip").nth(0)).toHaveText("acme.com");
  await page.getByLabel("Column to import").selectOption("1");
  await expect(page.locator(".audit-line")).toHaveText("0 valid, 2 skipped, 0 duplicates");
  await page.getByLabel("Column to import").selectOption("0");
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");

  // CSV upload preserves the textarea draft and auto-detects header + column.
  await textarea.fill("typed.example");
  await page.locator('input[type="file"]').setInputFiles({
    name: "customers.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('company,domain\r\n"Acme, Inc.",acme.com\r\nBeta,betaworks.io\r\n', "utf8"),
  });
  await expect(page.locator(".file-chip")).toContainText("customers.csv");
  await expect(page.locator(".file-chip")).toContainText("3 rows, 2 columns");
  await expect(page.locator(".checkbox input")).toBeChecked();
  await expect(page.getByLabel("Column to import")).toHaveValue("1");
  await expect(page.getByLabel("Column to import").locator("option").nth(1)).toHaveText("Column 2: domain");
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");
  await waitPreview(page);
  await expect(page.locator(".wire-chip").nth(0)).toHaveText("acme.com");

  await page.getByLabel("Column to import").selectOption("0");
  await expect(page.locator(".audit-line")).toHaveText("0 valid, 2 skipped, 0 duplicates");
  await page.getByLabel("Column to import").selectOption("1");
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");

  await page.locator(".seg-btn", { hasText: /^Emails$/ }).click();
  await expect(page.locator(".file-chip")).toContainText("customers.csv");
  await expect(page.locator(".audit-line")).toHaveText("0 valid, 2 skipped, 0 duplicates");
  await page.locator(".seg-btn", { hasText: /^Domains$/ }).click();
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");
  await expect(page.locator(".checkbox input")).toBeChecked();
  await expect(page.getByLabel("Column to import")).toHaveValue("1");

  await page.locator(".checkbox input").uncheck();
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 1 skipped, 0 duplicates");
  await page.locator(".checkbox input").check();
  await expect(page.locator(".audit-line")).toHaveText("2 valid, 0 skipped, 0 duplicates");

  await page.getByRole("button", { name: "Remove CSV" }).click();
  await expect(page.locator(".file-chip")).toHaveCount(0);
  await expect(page.locator("#list-textarea")).toHaveValue("typed.example");
  await expect(page.locator(".audit-line")).toHaveText("1 valid, 0 skipped, 0 duplicates");

  await page.locator('input[type="file"]').setInputFiles({
    name: "huge.csv",
    mimeType: "text/csv",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 0x61),
  });
  await expect(page.locator(".inline-error")).toContainText("CSV file is larger than the 5 MiB limit.");
  await expect(page.locator(".file-chip")).toHaveCount(0);
  await expect(page.locator("#list-textarea")).toHaveValue("typed.example");

  tracker.assertNoLeaks({ plaintext: ["Acme.com", "www.contoso.com", "acme.com", "betaworks.io"] });
  expect(tracker.pageErrors).toEqual([]);
  await context.close();
});

test("New Check during an in-flight seal discards cleanly without committing or retaining state", async ({ browser }) => {
  const { context, tracker } = await newTrackedContext(browser);
  const page = await context.newPage();
  tracker.watch(page);
  await context.route(/\/api\/v1\/deals$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.continue().catch(() => {});
  });
  await page.goto(`${BASE}/`);
  await page.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(page);
  await page.getByRole("button", { name: "Create invite link" }).click();
  await expect(page.getByRole("button", { name: "Creating invite link…" })).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "New check" }).click();
  await expect(page.getByRole("button", { name: "Create invite link" })).toBeVisible();
  await expect(page.locator(".invite-box")).toHaveCount(0);
  await page.waitForTimeout(1500);
  await expect(page.getByRole("button", { name: "Create invite link" })).toBeVisible();
  expect(tracker.requests.filter((r) => /\/commit$/.test(new URL(r.url).pathname))).toHaveLength(0);
  await assertNoStorage(page);
  tracker.assertNoLeaks({ plaintext: ["northwind.io", "contoso.com"] });
  expect(tracker.pageErrors).toEqual([]);
  await context.close();
});

test("New Check during Party B's in-flight commit aborts cleanly without revealing or retaining state", async ({ browser }) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);
  const invite = await sealPartyA(A, { sample: true });
  await ctxB.route(/\/api\/v1\/deals\/d_[0-9a-f]{64}\/commit$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.continue().catch(() => {});
  });
  await openInvite(B, invite.link);
  await waitTerms(B);
  await B.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(B);
  const commitRequest = B.waitForRequest(
    (req) => req.method() === "POST" && /\/commit$/.test(new URL(req.url()).pathname),
  );
  await B.getByRole("button", { name: "Compare lists" }).click();
  await commitRequest;
  await expect(B.getByRole("button", { name: "Comparing lists…" })).toBeVisible();
  B.once("dialog", (dialog) => void dialog.accept());
  await B.getByRole("button", { name: "New check" }).click();
  await expect(B.getByRole("heading", { level: 1 })).toContainText("See how many customers you share");
  await B.waitForTimeout(1500);
  await expect(B.getByRole("heading", { level: 1 })).toContainText("See how many customers you share");
  expect(trackB.requestBodies("POST", /\/reveal$/)).toHaveLength(0);
  expect(trackB.requestBodies("GET", /\/certificates\//)).toHaveLength(0);
  await assertNoStorage(B);
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({
      p0: invite.p0,
      fragmentPayload: invite.fragmentPayload,
      plaintext: [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b],
    });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxA.close();
  await ctxB.close();
});

test("terminal 409 VOID recovery fetches the certificate with retry, verifies offline, and binds the session", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);
  const invite = await sealPartyA(A, { sample: true });
  const key = await activePubkey();
  const realRes = await fetch(`${REDEAL_URL}/v1/deals/${invite.dealId}`, {
    headers: { Authorization: `Bearer ${invite.token}` },
  });
  expect(realRes.status).toBe(200);
  const realDeal = (await realRes.json()) as any;
  const commitA = (JSON.parse(trackA.requestBodies("POST", /\/commit$/)[0]) as { commitment: string }).commitment;
  await openInvite(B, invite.link);
  await waitTerms(B);
  await B.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(B);

  const pair = ml_dsa65.keygen(new Uint8Array(32).fill(0x11));
  expect("mldsa65:" + lowercaseHex(pair.publicKey)).toBe(key);
  const certId = "c_" + "ab".repeat(32);
  let certText = "";
  let recoveryGets = 0;
  await ctxB.route(/\/api\/v1\/deals\/d_[0-9a-f]{64}\/commit$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = JSON.parse(route.request().postData() ?? "{}") as { commitment: string };
    const now = BigInt(Math.floor(Date.now() / 1000));
    const payload = {
      cert_version: "2",
      cert_id: certId,
      deal_id: invite.dealId,
      outcome: "VOID",
      mechanism: "overlap.v1",
      terms_hash: realDeal.terms_hash,
      parties: [
        { index: 0n, label: "Party A", commitment: commitA },
        { index: 1n, label: "Party B", commitment: body.commitment },
      ],
      result: null,
      properties: [],
      timing: { created_at: now, commits_closed_at: now, computed_at: now },
      void_flakers: [{ index: 1n, label: "Party B", commitment: body.commitment }],
    };
    const signature = ml_dsa65.sign(utf8(jcsStringify(payload as never)), pair.secretKey);
    certText = jcsStringify({ ...payload, signature: "mldsa65:" + lowercaseHex(signature) } as never);
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: "ALREADY_COMMITTED", message: "seat already committed" }),
    });
  });
  await ctxB.route(new RegExp(`/api/v1/deals/${invite.dealId}$`), async (route) => {
    if (route.request().method() !== "GET" || route.request().url().includes("?")) return route.continue();
    recoveryGets++;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...realDeal, state: "VOID", cert_id: certId }),
    });
  });
  await ctxB.route(new RegExp(`/api/v1/certificates/${certId}$`), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: certText });
  });

  await B.getByRole("button", { name: "Compare lists" }).click();
  await waitVerified(B, "Check voided: Party B did not finish in time");
  expect(recoveryGets).toBe(1);
  await B.locator(".tech-details summary").click();
  await expect(B.locator(".facts")).toContainText(certId);
  await expect(B.locator(".verdict-card")).toHaveClass(/verdict-error/);
  await assertNoStorage(B);
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({
      p0: invite.p0,
      fragmentPayload: invite.fragmentPayload,
      plaintext: [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b],
    });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxA.close();
  await ctxB.close();
});

test("verifier: trust boundary copy, malformed input, custom key error, unsupported mechanism, 1 MiB cap", async ({
  browser,
}) => {
  const { context, tracker } = await newTrackedContext(browser);
  const page = await context.newPage();
  tracker.watch(page);
  await page.goto(`${BASE}/verify/`);
  await expect(page.getByRole("heading", { name: "Verify a receipt" })).toBeVisible();
  await page.goto(`${BASE}/verify`);
  await expect(page.getByRole("heading", { name: "Verify a receipt" })).toBeVisible();
  const trust = page.locator(".trust-list");
  await expect(trust).toContainText("Inspect network traffic");
  await expect(trust).toContainText("Verify the receipt offline");
  await expect(trust).toContainText("Where the trust boundary sits");
  await expect(trust).toContainText("No request bodies or invite tokens are logged");

  await page.getByRole("button", { name: "Verify receipt" }).click();
  await expect(page.locator(".callout-error")).toContainText("Paste a receipt or drop a cert.json file first.");

  await page.locator("#cert-text").fill("not json");
  await page.getByRole("button", { name: "Verify receipt" }).click();
  await expect(page.locator(".callout-error")).toContainText("not valid JSON");

  await page.locator("#cert-text").fill('{"cert_version":"2"}');
  await page.getByRole("button", { name: "Verify receipt" }).click();
  await expect(page.locator(".callout-error")).toContainText("Missing or invalid mechanism.");

  await page.locator("#cert-text").fill("{}");
  await page.locator(".inline-details summary").click();
  await page.locator("#pubkey-text").fill("mldsa65:abc");
  await page.getByRole("button", { name: "Verify receipt" }).click();
  await expect(page.locator(".callout-error")).toContainText("Custom public key must match mldsa65:");
  await page.locator("#pubkey-text").fill("");

  const kmsSmoke = readFileSync(new URL("../../vectors/kms-smoke.json", import.meta.url), "utf8");
  await page.locator('input[type="file"]').setInputFiles({
    name: "kms-smoke.json",
    mimeType: "application/json",
    buffer: Buffer.from(kmsSmoke, "utf8"),
  });
  await expect(page.locator("#cert-text")).toHaveValue(/flip\.v1/);
  await page.getByRole("button", { name: "Verify receipt" }).click();
  await expect(page.locator(".callout-warn")).toContainText(
    "This verifier supports overlap.v1 receipts only. Run uvx redeal verify cert.json for other formats.",
  );
  await expect(page.getByRole("heading", { name: "Receipt verified offline" })).toBeHidden();

  await page.locator('input[type="file"]').setInputFiles({
    name: "oversized.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(1024 * 1024 + 1, 0x20),
  });
  await expect(page.locator(".inline-error")).toContainText("larger than the 1 MiB limit");
  await expect(page.locator("#cert-text")).toHaveValue(/flip\.v1/);

  tracker.assertOnlyAppOrigin();
  expect(tracker.requests.filter((r) => r.method === "POST")).toHaveLength(0);
  expect(tracker.pageErrors).toEqual([]);
  await context.close();
});

test("dev proxy mirrors the 7-route allowlist and 4KiB / 128KiB / 64KiB body caps", async ({ request }) => {
  const dealId = "d_" + "1".repeat(64);
  const certId = "c_" + "2".repeat(64);
  const status = await request.get("/api/v1/status");
  expect(status.status()).toBe(200);
  expect((await status.json()).current_pubkey).toMatch(/^mldsa65:[0-9a-f]{3904}$/);

  const notAllowed: [string, string][] = [
    ["GET", "/api/v1/nope"],
    ["POST", "/api/v1/status"],
    ["GET", "/api/v1/deals"],
    ["PUT", "/api/v1/deals"],
    ["GET", `/api/v1/deals/${dealId}/commit`],
    ["GET", "/api/v1/deals/not-a-deal"],
    ["GET", "/api/v1/certificates/not-a-cert"],
    ["POST", `/api/v1/certificates/${certId}`],
    ["GET", "/api/v2/status"],
    ["GET", "/api"],
    ["GET", "/api/"],
  ];
  for (const [method, path] of notAllowed) {
    const res = await request.fetch(path, { method });
    expect(res.status(), `${method} ${path}`).toBe(404);
    expect(await res.json()).toMatchObject({ error: "NOT_FOUND" });
  }

  const jsonHeaders = { "content-type": "application/json" };
  const big = (n: number) => Buffer.alloc(n, 0x78);
  const cases: { name: string; path: string; size: number; expected?: number; notExpected?: number }[] = [
    { name: "deals + 1 over 64KiB", path: "/api/v1/deals", size: 65537, expected: 413 },
    { name: "commit + 1 over 4KiB", path: `/api/v1/deals/${dealId}/commit`, size: 4097, expected: 413 },
    { name: "cancel + 1 over 4KiB", path: `/api/v1/deals/${dealId}/cancel`, size: 4097, expected: 413 },
    { name: "reveal + 1 over 128KiB", path: `/api/v1/deals/${dealId}/reveal`, size: 131073, expected: 413 },
    { name: "deals at 64KiB passes proxy", path: "/api/v1/deals", size: 65536, expected: 400 },
    { name: "commit at 4KiB passes proxy", path: `/api/v1/deals/${dealId}/commit`, size: 4096, expected: 401 },
    { name: "reveal at 128KiB passes proxy", path: `/api/v1/deals/${dealId}/reveal`, size: 131072, expected: 401 },
  ];
  for (const c of cases) {
    const res = await request.post(c.path, { headers: jsonHeaders, data: big(c.size) });
    if (c.expected !== undefined) expect(res.status(), c.name).toBe(c.expected);
    if (c.expected === 413) expect(await res.json()).toMatchObject({ error: "PAYLOAD_TOO_LARGE" });
  }
});

test("why page: philosophy, privacy & boundary sections, 360px layout, and safe new-tab target while waiting", async ({
  browser,
}) => {
  const { context, tracker } = await newTrackedContext(browser);
  const page = await context.newPage();
  tracker.watch(page);

  await page.goto(`${BASE}/`);
  const idleWhy = page.locator(".topbar-nav a", { hasText: "Why" });
  const idleVerify = page.locator(".site-footer a", { hasText: "Verify a receipt" });
  const footerGithub = page.locator(".site-footer a", { hasText: "GitHub" });
  await expect(idleWhy).not.toHaveAttribute("target", "_blank");
  await expect(idleWhy).not.toHaveAttribute("aria-current", "page");
  await expect(idleVerify).not.toHaveAttribute("target", "_blank");
  await expect(idleVerify).not.toHaveAttribute("aria-current", "page");
  await expect(footerGithub).toHaveAttribute("href", "https://github.com/redeal-dev/blind-overlap");
  await expect(footerGithub).toHaveAttribute("target", "_blank");
  await expect(footerGithub).toHaveAttribute("rel", "noopener");
  await idleWhy.click();
  await page.waitForURL(`${BASE}/why`);
  await expect(page.locator(".topbar-nav a", { hasText: "Why" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Why Blind Overlap" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "The problem" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How it protects your list" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Security boundaries" })).toBeVisible();
  const whyGithub = page.locator("main a", { hasText: "GitHub" });
  await expect(whyGithub).toHaveAttribute("href", "https://github.com/redeal-dev/blind-overlap");
  await expect(whyGithub).toHaveAttribute("target", "_blank");
  await expect(whyGithub).toHaveAttribute("rel", "noopener");

  await page.locator(".tech-details summary").click();
  await expect(page.locator(".tech-details")).toContainText("HKDF-SHA256");
  await expect(page.locator(".tech-details")).toContainText("HMAC-SHA256");
  await expect(page.locator(".tech-details")).toContainText("ML-DSA-65");
  await expect(page.locator(".tech-details")).toContainText(
    "sha256:558a69843481afe8db71f05fefeccd6c846a9a0bd079de5c987f74bffd6a7159",
  );

  await page.setViewportSize({ width: 360, height: 780 });
  await expectNoOverflow(page, "why page with expanded technical details at 360px");

  await page.goto(`${BASE}/why/`);
  await expect(page.getByRole("heading", { name: "Why Blind Overlap" })).toBeVisible();
  await page.goto(`${BASE}/verify`);
  await expect(page.locator(".site-footer a", { hasText: "Verify a receipt" })).toHaveAttribute("aria-current", "page");

  await page.goto(`${BASE}/`);
  await page.getByRole("button", { name: "Load sample" }).click();
  await page.getByRole("button", { name: "Create invite link" }).click();
  await expect(page.getByRole("heading", { name: "Send this link to your partner" })).toBeVisible();
  await expect(page.locator(".topbar-nav a", { hasText: "Why" })).toHaveAttribute("target", "_blank");
  await expect(page.locator(".site-footer a", { hasText: "Verify a receipt" })).toHaveAttribute("target", "_blank");

  await assertNoStorage(page);
  tracker.assertOnlyAppOrigin();
  expect(tracker.pageErrors).toEqual([]);
  await context.close();
});
