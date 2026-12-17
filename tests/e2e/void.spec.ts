import { expect, test } from "@playwright/test";
import { SAMPLE_LISTS } from "../../src/protocol/normalize";
import { verifyCertificate } from "../../src/crypto/verify";
import {
  activePubkey,
  assertNoStorage,
  backdateRevealDeadline,
  BASE,
  downloadCert,
  newTrackedContext,
  openInvite,
  sealPartyA,
  sealPartyB,
  triggerUntilState,
  waitForDealCondition,
  waitTerms,
  waitVerified,
} from "./helpers";

test("VOID when Party A abandons: UI attributes Party A by index and VOID cert verifies offline", async ({
  browser,
}) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);

  const invite = await sealPartyA(A, { sample: true });
  const key = await activePubkey();
  await A.close({ runBeforeUnload: false });

  await openInvite(B, invite.link);
  await waitTerms(B);
  await sealPartyB(B, { sample: true });
  await waitForDealCondition(
    invite.dealId,
    invite.token,
    (body) => body.state === "REVEALING" && body.parties[0].revealed === false && body.parties[1].revealed === true,
  );
  await expect(B.locator(".status-copy strong")).toHaveText("Comparing lists…");

  backdateRevealDeadline(invite.dealId);
  await triggerUntilState(invite.dealId, invite.token, "VOID");
  await waitVerified(B, "Check voided: Party A did not finish in time");
  await expect(B.locator(".verdict-card")).toHaveClass(/verdict-error/);
  await expect(B.locator(".outcome-pill")).toHaveText("Voided");
  await expect(B.locator(".verdict-sub")).toContainText("Party A");
  await expect(B.locator(".verdict-sub")).toContainText("No overlap was computed and nothing from your list was shared.");
  await assertNoStorage(B);

  const { text: certText } = await downloadCert(B);
  const cert = JSON.parse(certText) as any;
  expect(cert.outcome).toBe("VOID");
  expect(cert.mechanism).toBe("overlap.v1");
  expect(cert.result).toBeNull();
  expect(cert.properties).toEqual([]);
  expect(cert.timing).not.toHaveProperty("reveals_closed_at");
  expect(cert.void_flakers).toHaveLength(1);
  expect(cert.void_flakers[0].index).toBe(0);
  expect(cert.void_flakers[0].label).toBe("Party A");
  expect(cert.void_flakers[0].commitment).toBe(cert.parties[0].commitment);
  expect(cert.signature).toMatch(/^mldsa65:[0-9a-f]{6618}$/);

  // Offline verification in Node and in the /verify UI.
  const verified = verifyCertificate(certText, key);
  expect(verified.outcome).toBe("VOID");
  expect(verified.void_flakers?.[0].index).toBe(0n);

  const V = await ctxB.newPage();
  trackB.watch(V);
  await V.goto(`${BASE}/verify`);
  await V.locator("#cert-text").fill(certText);
  await V.getByRole("button", { name: "Verify receipt" }).click();
  await expect(V.getByRole("heading", { name: "Receipt verified offline" })).toBeVisible();
  await expect(V.locator(".verified-badge").last()).toHaveText(/^Verified with configured key \(sha256:[0-9a-f]{64}\)$/);
  await expect(V.locator(".facts")).toContainText("VOID: Party A did not reveal before the deadline");
  await expect(V.locator(".facts")).toContainText("Non-revealing");
  await expect(V.locator(".facts")).toContainText("Party A");
  await expect(V.locator(".facts")).toContainText(cert.deal_id);
  await expect(V.locator(".facts")).toContainText(cert.cert_id);
  await V.close();

  const plaintext = [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b];
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({ p0: invite.p0, fragmentPayload: invite.fragmentPayload, plaintext });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxA.close();
  await ctxB.close();
});

test("VOID when Party B fails to reveal: UI attributes Party B by index and VOID cert verifies offline", async ({
  browser,
}) => {
  const { context: ctxA, tracker: trackA } = await newTrackedContext(browser);
  const { context: ctxB, tracker: trackB } = await newTrackedContext(browser);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  trackA.watch(A);
  trackB.watch(B);
  const invite = await sealPartyA(A, { sample: true });
  const key = await activePubkey();

  // Simulate Party B abandoning after commit: its reveal requests never reach Redeal.
  await ctxB.route(/\/api\/v1\/deals\/d_[0-9a-f]{64}\/reveal$/, (route) => route.abort());
  await openInvite(B, invite.link);
  await waitTerms(B);
  await sealPartyB(B, { sample: true });
  await waitForDealCondition(
    invite.dealId,
    invite.token,
    (body) => body.state === "REVEALING" && body.parties[0].revealed === true && body.parties[1].revealed === false,
  );

  backdateRevealDeadline(invite.dealId);
  await triggerUntilState(invite.dealId, invite.token, "VOID");
  await waitVerified(A, "Check voided: Party B did not finish in time");
  await assertNoStorage(A);
  await assertNoStorage(B);
  await expect(A.locator(".verdict-card")).toHaveClass(/verdict-error/);
  await expect(A.locator(".outcome-pill")).toHaveText("Voided");
  await expect(A.locator(".verdict-sub")).toContainText("Party B");
  await expect(A.locator(".verdict-sub")).toContainText("No overlap was computed and nothing from your list was shared.");

  const { text: certText } = await downloadCert(A);
  const cert = JSON.parse(certText) as any;
  expect(cert.outcome).toBe("VOID");
  expect(cert.result).toBeNull();
  expect(cert.properties).toEqual([]);
  expect(cert.timing).not.toHaveProperty("reveals_closed_at");
  expect(cert.void_flakers).toHaveLength(1);
  expect(cert.void_flakers[0].index).toBe(1);
  expect(cert.void_flakers[0].label).toBe("Party B");
  expect(cert.void_flakers[0].commitment).toBe(cert.parties[1].commitment);
  const verified = verifyCertificate(certText, key);
  expect(verified.outcome).toBe("VOID");
  expect(verified.void_flakers?.[0].index).toBe(1n);

  const V = await ctxA.newPage();
  trackA.watch(V);
  await V.goto(`${BASE}/verify`);
  await V.locator("#cert-text").fill(certText);
  await V.getByRole("button", { name: "Verify receipt" }).click();
  await expect(V.getByRole("heading", { name: "Receipt verified offline" })).toBeVisible();
  await expect(V.locator(".facts")).toContainText("VOID: Party B did not reveal before the deadline");
  await expect(V.locator(".facts")).toContainText("Party B");
  await V.close();

  const plaintext = [...SAMPLE_LISTS.domains.a, ...SAMPLE_LISTS.domains.b];
  for (const tracker of [trackA, trackB]) {
    tracker.assertNoLeaks({ p0: invite.p0, fragmentPayload: invite.fragmentPayload, plaintext });
    expect(tracker.pageErrors).toEqual([]);
  }
  await ctxA.close();
  await ctxB.close();
});
