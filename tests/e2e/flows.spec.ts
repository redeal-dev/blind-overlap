import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SAMPLE_LISTS } from "../../src/protocol/normalize";
import {
  activePubkey,
  APP_ORIGIN,
  assertNoStorage,
  BASE,
  copyInviteLink,
  downloadCert,
  expectNoOverflow,
  newTrackedContext,
  openInvite,
  sealPartyA,
  sealPartyB,
  waitPreview,
  waitTerms,
  waitVerified,
} from "./helpers";

test("count flow: Party A and Party B complete with verified receipt, zero leaks, empty storage", async ({
  browser,
}) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);

  await A.setViewportSize({ width: 360, height: 780 });
  await A.goto(`${BASE}/`);
  await expect(A.getByRole("heading", { level: 1 })).toContainText("See how many customers you share");
  await expectNoOverflow(A, "party A landing at 360px");
  await assertNoStorage(A);
  await expect(A.locator(".brand")).toContainText("Blind Overlap");
  await expect(A.getByRole("button", { name: "Create invite link" })).toBeDisabled();
  await expect(A.getByText("Add at least one valid item above to continue.")).toBeVisible();

  await A.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(A);
  await expect(A.locator(".wire-preview")).toContainText("padded with decoys to 250 items");
  await expect(A.locator(".audit-line")).toHaveText("5 valid, 0 skipped, 0 duplicates");
  await expectNoOverflow(A, "party A loaded at 360px");
  await expect(A.getByRole("button", { name: "Create invite link" })).toBeEnabled();

  await A.getByRole("button", { name: "Create invite link" }).click();
  const invite = await copyInviteLink(A);
  expect(invite.preset).toBe("domains");
  await expectNoOverflow(A, "party A waiting room at 360px");
  await expect(A.locator(".invite-preview")).toContainText("••••");
  await expect(A.locator(".invite-preview")).not.toContainText(invite.token);
  await expect(A.locator(".invite-preview")).not.toContainText(invite.p0);
  await expect(A.getByText("Send privately to your partner")).toBeVisible();
  await assertNoStorage(A);
  await expect(A.getByText("Anyone with this link can claim the partner seat once.")).toBeVisible();
  await expect(A.getByText("Waiting for partner…")).toBeVisible();
  await expect(A.locator(".keep-open")).toContainText("Keep this tab open");
  await expect(A.locator(".countdown-value")).toHaveText(/^\d{2}:\d{2}$/);
  await assertNoStorage(A);
  const aWaitingText = await A.locator("body").innerText();
  expect(aWaitingText).not.toContain(invite.p0);
  expect(aWaitingText).not.toContain(invite.token);

  await openInvite(B, invite.link);
  await waitTerms(B);
  await expect(B.locator(".terms-grid")).toContainText("Count");
  await expect(B.locator(".terms-grid")).toContainText("Domains");
  await expect(B.locator(".terms-grid")).toContainText("250 items");
  await expect(B.locator(".countdown-inline")).toHaveText(/^\d{2}:\d{2}$/);
  await expect(B.getByText("Only accept checks from people you trust")).toBeVisible();
  const bTermsText = await B.locator("body").innerText();
  expect(bTermsText).not.toContain(invite.p0);
  expect(bTermsText).not.toContain(invite.token);

  await sealPartyB(B, { sample: true });
  await waitVerified(B, "2 shared domains");
  await waitVerified(A, "2 shared domains");
  await assertNoStorage(A);
  await assertNoStorage(B);

  const samplePlain = [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b];
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({ p0: invite.p0, fragmentPayload: invite.fragmentPayload, plaintext: samplePlain });
    expect(tracker.pageErrors).toEqual([]);
  }
  const revealBodies = [...trackA.requestBodies("POST", /\/reveal$/), ...trackB.requestBodies("POST", /\/reveal$/)];
  expect(revealBodies.length).toBeGreaterThanOrEqual(2);
  for (const raw of revealBodies) {
    const body = JSON.parse(raw) as { input: { tags: string[] }; salt: string };
    expect(body.input.tags).toHaveLength(250);
    expect(new Set(body.input.tags).size).toBe(250);
    expect([...body.input.tags].sort()).toEqual(body.input.tags);
    expect(body.salt).toMatch(/^[0-9a-f]{64}$/);
  }
  await ctxA.close();
  await ctxB.close();
});

test("exists flow: Yes / No mode with the 100-item cap and exact padded tag count", async ({ browser }) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);
  const listA = ["northwind.io", "contoso.com", "fabrikam.com"];
  const listB = ["contoso.com", "fabrikam.com", "litware.com"];

  await A.goto(`${BASE}/`);
  await A.locator(".seg-btn", { hasText: /^Yes \/ No$/ }).click();
  await A.locator(".seg-btn", { hasText: /^100$/ }).click();
  await A.locator("#list-textarea").fill(listA.join("\n"));
  await waitPreview(A);
  await expect(A.locator(".wire-preview")).toContainText("padded with decoys to 100 items");
  await A.getByRole("button", { name: "Create invite link" }).click();
  const invite = await copyInviteLink(A);
  await expect(A.locator(".meta-line")).toContainText("Yes / No");
  await expect(A.locator(".meta-line")).toContainText("Up to 100 items");
  await assertNoStorage(A);

  await openInvite(B, invite.link);
  await waitTerms(B);
  await expect(B.locator(".terms-grid")).toContainText("Yes / No");
  await expect(B.locator(".terms-grid")).toContainText("100 items");
  await sealPartyB(B, { list: listB.join("\n") });
  await waitVerified(B, "Overlap found");
  await waitVerified(A, "Overlap found");
  await assertNoStorage(A);
  await assertNoStorage(B);
  await expect(B.locator(".verdict-sub")).toContainText("At least one item appears in both lists");
  await assertNoStorage(B);

  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({
      p0: invite.p0,
      fragmentPayload: invite.fragmentPayload,
      plaintext: [...listA, ...listB],
    });
    expect(tracker.pageErrors).toEqual([]);
  }
  for (const raw of [...trackA.requestBodies("POST", /\/reveal$/), ...trackB.requestBodies("POST", /\/reveal$/)]) {
    const body = JSON.parse(raw) as { input: { tags: string[] } };
    expect(body.input.tags).toHaveLength(100);
    expect(new Set(body.input.tags).size).toBe(100);
  }
  await ctxA.close();
  await ctxB.close();
});

test("tags flow: matches table, search, CSV export, print sheet, verifier, wipe, and 360px mobile", async ({
  browser,
}) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser, {
    viewport: { width: 360, height: 780 },
  });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);
  const expectedKey = await activePubkey();

  await A.goto(`${BASE}/`);
  await A.locator(".seg-btn", { hasText: /^Matches$/ }).click();
  await expect(A.getByText("Matches mode reveals which items overlap")).toBeVisible();
  await A.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(A);
  await A.getByRole("button", { name: "Create invite link" }).click();
  const invite = await copyInviteLink(A);
  await expect(A.getByText("Matches mode is on")).toBeVisible();
  await expect(A.getByText("Send privately to your partner")).toBeVisible();
  const aDom = await A.locator("body").innerText();
  expect(aDom).not.toContain(invite.p0);
  expect(aDom).not.toContain(invite.token);

  await openInvite(B, invite.link);
  await waitTerms(B);
  await expectNoOverflow(B, "party B terms at 360px");
  await expect(B.locator(".terms-grid")).toContainText("Matches");
  await expect(B.locator(".terms-grid")).toContainText("250 items");
  const bDom = await B.locator("body").innerText();
  expect(bDom).not.toContain(invite.p0);
  expect(bDom).not.toContain(invite.token);

  await sealPartyB(B, { sample: true });
  await waitVerified(B, "2 matching items");
  await waitVerified(A, "2 matching items");
  await assertNoStorage(A);
  await assertNoStorage(B);
  await expectNoOverflow(B, "party B result at 360px");

  const rows = B.locator(".matches-table tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(B.locator(".matches-table")).toContainText("contoso.com");
  await expect(B.locator(".matches-table")).toContainText("fabrikam.com");
  await B.getByRole("searchbox").fill("contoso");
  await expect(rows).toHaveCount(1);
  await expect(B.locator(".table-foot")).toHaveText("Showing 1 of 2 matches");
  await expect(rows.first()).toContainText("contoso.com");
  await B.getByRole("searchbox").fill("");
  await expect(rows).toHaveCount(2);

  const [csvDownload] = await Promise.all([
    B.waitForEvent("download"),
    B.getByRole("button", { name: "Export CSV" }).click(),
  ]);
  const csvPath = await csvDownload.path();
  const csv = readFileSync(csvPath!, "utf8");
  expect(csvDownload.suggestedFilename()).toMatch(/^blind-overlap-matches-[0-9a-f]{8}\.csv$/);
  expect(csv.split("\r\n")[0]).toBe("Item,Code");
  expect(csv).toContain("contoso.com");
  expect(csv).toContain("fabrikam.com");
  expect(csv).toMatch(/[0-9a-f]{64}/);

  await B.locator(".tech-details summary").click();
  const expectedCli = `uvx redeal verify cert.json --pubkey '${expectedKey}'`;
  await expect(B.locator(".code-block")).toHaveText(expectedCli);
  await B.locator(".cli-head button").click();
  await expect(B.locator(".cli-head button")).toHaveText("Copied");
  expect(await B.evaluate(() => navigator.clipboard.readText())).toBe(expectedCli);

  const { text: certText, filename } = await downloadCert(B);
  expect(filename).toMatch(/^blind-overlap-cert-[0-9a-f]{8}\.json$/);
  const cert = JSON.parse(certText) as any;
  expect(cert.cert_version).toBe("2");
  expect(cert.outcome).toBe("COMPUTED");
  expect(cert.mechanism).toBe("overlap.v1");
  expect(cert.result.mode).toBe("tags");
  expect(cert.result.overlap_count).toBe(2);
  expect(cert.result.max_items).toBe(250);
  expect(cert.result.overlap).toBe(true);
  expect(cert.result.matched_tags).toHaveLength(2);
  expect([...cert.result.matched_tags].sort()).toEqual(cert.result.matched_tags);
  expect(cert.properties).toEqual(["sealed_sets"]);
  expect(cert.parties.map((p: any) => p.label)).toEqual(["Party A", "Party B"]);
  expect(cert.terms_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(cert.signature).toMatch(/^mldsa65:[0-9a-f]{6618}$/);

  // @media print audit sheet smoke check
  await B.emulateMedia({ media: "print" });
  await expect(B.locator(".print-sheet")).toBeVisible();
  await expect(B.locator(".app-shell")).toBeHidden();
  const sheet = B.locator(".print-sheet");
  await expect(sheet).toContainText("Check Audit Sheet");
  await expect(sheet).toContainText("Check date (UTC)");
  await expect(sheet).toContainText(cert.deal_id);
  await expect(sheet).toContainText(cert.cert_id);
  await expect(sheet).toContainText("Result");
  await expect(sheet).toContainText("Matches");
  await expect(sheet).toContainText("List limit");
  await expect(sheet).toContainText("250 items (padded)");
  await expect(sheet).toContainText("Party commitments");
  await expect(sheet).toContainText(cert.parties[0].commitment);
  await expect(sheet).toContainText(cert.parties[1].commitment);
  await expect(sheet).toContainText("COMPUTED");
  await expect(sheet).toContainText("Scope");
  await expect(sheet).toContainText(filename);
  await expect(B.getByRole("button", { name: "Download receipt" })).toBeHidden();
  await B.emulateMedia({ media: "screen" });

  // Standalone verifier on a new tab in the same browser context.
  const V = await ctxB.newPage();
  trackB.watch(V);
  await V.setViewportSize({ width: 1280, height: 900 });
  await V.goto(`${BASE}/verify`);
  await expect(V.getByRole("heading", { name: "Verify a receipt" })).toBeVisible();
  await expect(V.getByText("How to verify it yourself")).toBeVisible();
  const kmsSmoke = readFileSync(new URL("../../vectors/kms-smoke.json", import.meta.url), "utf8");
  await V.locator('input[type="file"]').setInputFiles({
    name: "cert.json",
    mimeType: "application/json",
    buffer: Buffer.from(certText, "utf8"),
  });
  await expect(V.locator("#cert-text")).toHaveValue(/cert_version/);
  await V.getByRole("button", { name: "Verify receipt" }).click();
  await expect(V.getByRole("heading", { name: "Receipt verified offline" })).toBeVisible();
  await expect(V.locator(".verified-badge").last()).toHaveText(
    /^Verified with configured key \(sha256:[0-9a-f]{64}\)$/,
  );
  await expect(V.locator(".facts")).toContainText("COMPUTED: 2 matched (list limit 250 items, matches included)");
  await expect(V.locator(".facts")).toContainText(cert.deal_id);
  await expect(V.locator(".facts")).toContainText(cert.cert_id);
  await expect(V.locator(".facts")).toContainText(cert.parties[0].commitment);
  await expect(V.locator(".facts")).toContainText(cert.parties[1].commitment);
  await expect(V.locator(".code-block")).toHaveText(expectedCli);

  await V.locator(".inline-details summary").click();
  await V.locator("#pubkey-text").fill(expectedKey);
  await V.getByRole("button", { name: "Verify receipt" }).click();
  await expect(V.locator(".verified-badge").last()).toHaveText(/^Verified with custom key \(sha256:[0-9a-f]{64}\)$/);

  const tampered = certText.replace(/("signature":\s*"mldsa65:[0-9a-f]{6617})([0-9a-f])"/, (_m, head: string, last: string) => {
    return `${head}${last === "0" ? "1" : "0"}"`;
  });
  expect(tampered).not.toBe(certText);
  await V.locator("#cert-text").fill(tampered);
  await V.getByRole("button", { name: "Verify receipt" }).click();
  await expect(V.locator(".callout-error")).toContainText("Verification failed");
  await expect(V.locator(".callout-error")).toContainText(/signature/i);
  await expect(V.getByRole("heading", { name: "Receipt verified offline" })).toBeHidden();

  await V.locator('input[type="file"]').setInputFiles({
    name: "kms-smoke.json",
    mimeType: "application/json",
    buffer: Buffer.from(kmsSmoke, "utf8"),
  });
  await V.getByRole("button", { name: "Verify receipt" }).click();
  await expect(V.locator(".callout-warn")).toContainText(
    "This verifier supports overlap.v1 receipts only. Run uvx redeal verify cert.json for other formats.",
  );

  await V.locator('input[type="file"]').setInputFiles({
    name: "huge.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(1024 * 1024 + 1, 0x20),
  });
  await expect(V.locator(".inline-error")).toContainText("larger than the 1 MiB limit");
  await V.close();

  // Clear memory on Party B navigates cleanly to / with no secrets left behind.
  await B.getByRole("button", { name: "Clear & start over" }).click();
  await B.waitForURL(`${BASE}/`);
  await expect(B.getByRole("heading", { level: 1 })).toContainText("See how many customers you share");
  await assertNoStorage(B);
  expect(new URL(B.url()).hash).toBe("");

  const samplePlain = [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b];
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({ p0: invite.p0, fragmentPayload: invite.fragmentPayload, plaintext: samplePlain });
    expect(tracker.pageErrors).toEqual([]);
  }
  for (const tracker of [trackA, trackB]) tracker.assertOnlyAppOrigin();
  expect(APP_ORIGIN).toBe("http://127.0.0.1:4173");
  await ctxA.close();
  await ctxB.close();
});

test("1,000-item flow: reveal payload exceeds 64 KiB and completes within the 128 KiB reveal cap", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);
  const listA = Array.from({ length: 1000 }, (_, i) => `company-${String(i).padStart(4, "0")}.example`);
  const listB = [
    ...listA.slice(0, 3),
    ...Array.from({ length: 997 }, (_, i) => `partner-${String(i).padStart(4, "0")}.example`),
  ];

  await A.goto(`${BASE}/`);
  await A.locator(".seg-btn", { hasText: /^1,000$/ }).click();
  await A.locator("#list-textarea").fill(listA.join("\n"));
  await waitPreview(A);
  await expect(A.locator(".wire-preview")).toContainText("padded with decoys to 1,000 items");
  await A.getByRole("button", { name: "Create invite link" }).click();
  const invite = await copyInviteLink(A);
  await expect(A.locator(".meta-line")).toContainText("Up to 1,000 items");

  await openInvite(B, invite.link);
  await waitTerms(B);
  await expect(B.locator(".terms-grid")).toContainText("1,000 items");
  await B.locator("#list-textarea").fill(listB.join("\n"));
  await waitPreview(B);
  await B.getByRole("button", { name: "Compare lists" }).click();
  await waitVerified(B, "3 shared domains");
  await waitVerified(A, "3 shared domains");
  await assertNoStorage(A);
  await assertNoStorage(B);

  const revealBodies = [...trackA.requestBodies("POST", /\/reveal$/), ...trackB.requestBodies("POST", /\/reveal$/)];
  expect(revealBodies.length).toBeGreaterThanOrEqual(2);
  let largeBodies = 0;
  for (const raw of revealBodies) {
    const bytes = Buffer.byteLength(raw, "utf8");
    expect(bytes).toBeLessThanOrEqual(131072);
    if (bytes > 65536) largeBodies++;
    const body = JSON.parse(raw) as { input: { tags: string[] } };
    expect(body.input.tags).toHaveLength(1000);
    expect(new Set(body.input.tags).size).toBe(1000);
    expect([...body.input.tags].sort()).toEqual(body.input.tags);
  }
  expect(largeBodies).toBeGreaterThanOrEqual(2);
  for (const raw of [...trackA.requestBodies("POST", /\/deals$/), ...trackB.requestBodies("POST", /\/deals$/)]) {
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(65536);
  }
  for (const raw of trackA.requestBodies("POST", /\/commit$/)) {
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(4096);
  }

  const { text: certText } = await downloadCert(B);
  const cert = JSON.parse(certText) as any;
  expect(cert.result.mode).toBe("count");
  expect(cert.result.overlap).toBe(true);
  expect(cert.result.overlap_count).toBe(3);
  expect(cert.result.max_items).toBe(1000);

  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({
      p0: invite.p0,
      fragmentPayload: invite.fragmentPayload,
      plaintext: [...listA, ...listB],
    });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxA.close();
  await ctxB.close();
});
