import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const APP_PORT = Number(process.env.E2E_APP_PORT ?? "4173");
export const REDEAL_PORT = Number(process.env.E2E_REDEAL_PORT ?? "18080");
export const BASE = `http://127.0.0.1:${APP_PORT}`;
export const APP_ORIGIN = new URL(BASE).origin;
export const REDEAL_URL = `http://127.0.0.1:${REDEAL_PORT}`;
export const E2E_DB = process.env.E2E_DB_PATH ?? "/tmp/blind-overlap-e2e.db";

export interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  unreadable: boolean;
}

/** Captures every request from a browser context for the zero-leak / zero-external-origin gate. */
export class LeakTracker {
  requests: CapturedRequest[] = [];
  pageErrors: string[] = [];

  constructor(context: BrowserContext) {
    context.on("request", (req) => {
      let body: string | null = null;
      let unreadable = false;
      let headers: Record<string, string> = {};
      const method = req.method();
      try {
        headers = req.headers();
      } catch {
        unreadable = true;
      }
      try {
        const buffer = req.postDataBuffer();
        body = req.postData() ?? (buffer ? buffer.toString("utf8") : null);
        const pathname = new URL(req.url()).pathname;
        const bodyOptional =
          method === "GET" || method === "HEAD" || method === "OPTIONS" || (method === "POST" && /\/cancel$/.test(pathname));
        const hasBody =
          Boolean(headers["content-type"]) ||
          Boolean(headers["transfer-encoding"]) ||
          (headers["content-length"] !== undefined && headers["content-length"] !== "0");
        if (body === null && (!bodyOptional || hasBody || (buffer?.length ?? 0) > 0)) unreadable = true;
      } catch {
        unreadable = true;
      }
      this.requests.push({ url: req.url(), method, headers, body, unreadable });
    });
  }

  watch(page: Page): void {
    page.on("pageerror", (err) => this.pageErrors.push(err.message));
  }

  assertOnlyAppOrigin(): void {
    for (const req of this.requests) {
      if (req.url.startsWith("data:") || req.url.startsWith("blob:")) continue;
      expect(new URL(req.url).origin, `external request: ${req.method} ${req.url}`).toBe(APP_ORIGIN);
    }
  }

  requestBodies(method: string, pathPattern: RegExp): string[] {
    return this.requests
      .filter((r) => {
        if (r.method !== method || !r.url.startsWith(APP_ORIGIN)) return false;
        return pathPattern.test(new URL(r.url).pathname);
      })
      .map((r) => r.body ?? "");
  }

  assertNoLeaks(secrets: { p0?: string; fragmentPayload?: string; plaintext?: string[] }): void {
    this.assertOnlyAppOrigin();
    expect(
      this.requests.filter((r) => r.unreadable).map((r) => `${r.method} ${r.url}`),
      "request bodies must be readable for the zero-leak gate",
    ).toEqual([]);
    const all = this.requests
      .map((req) =>
        [req.url, req.body ?? "", ...Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`)].join("\n"),
      )
      .join("\n\u0000\n");
    if (secrets.p0) expect(all.includes(secrets.p0), "p0 leaked into an HTTP request").toBe(false);
    if (secrets.fragmentPayload) {
      expect(all.includes(secrets.fragmentPayload), "literal #fragment payload leaked").toBe(false);
      expect(all.includes(`#${secrets.fragmentPayload}`), "literal #fragment leaked").toBe(false);
    }
    const lower = all.toLowerCase();
    for (const item of secrets.plaintext ?? []) {
      expect(lower.includes(item.toLowerCase()), `plaintext item leaked into an HTTP request: ${item}`).toBe(false);
    }
  }
}

export async function newTrackedContext(
  browser: Browser,
  options: { viewport?: { width: number; height: number } } = {},
): Promise<{ context: BrowserContext; tracker: LeakTracker }> {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: options.viewport ?? { width: 1280, height: 900 },
  });
  return { context, tracker: new LeakTracker(context) };
}

export async function assertNoStorage(page: Page): Promise<void> {
  const state = await page.evaluate(() => ({
    hash: window.location.hash,
    cookie: document.cookie,
    local: window.localStorage.length,
    session: window.sessionStorage.length,
  }));
  expect(state).toEqual({ hash: "", cookie: "", local: 0, session: 0 });
}

export async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${label}`).toBeLessThanOrEqual(0);
}

export interface InviteParts {
  link: string;
  dealId: string;
  token: string;
  p0: string;
  preset: string;
  fragmentPayload: string;
}

export function parseInviteLink(link: string): InviteParts {
  const url = new URL(link);
  expect(url.origin).toBe(APP_ORIGIN);
  const match = /^\/join\/(d_[0-9a-f]{64})$/.exec(url.pathname);
  expect(match, "invite path shape").toBeTruthy();
  const fragmentPayload = url.hash.replace(/^#/, "");
  const params = new URLSearchParams(fragmentPayload);
  const token = params.get("t") ?? "";
  const p0 = params.get("p") ?? "";
  const preset = params.get("n") ?? "";
  expect(token).toMatch(/^it_[0-9a-f]{64}$/);
  expect(p0).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(["domains", "emails", "exact"]).toContain(preset);
  return { link, dealId: match![1], token, p0, preset, fragmentPayload };
}

export function inviteLinkWith(parts: InviteParts, changes: { token?: string; p0?: string; preset?: string }): string {
  const t = changes.token ?? parts.token;
  const p = changes.p0 ?? parts.p0;
  const n = changes.preset ?? parts.preset;
  return `${APP_ORIGIN}/join/${parts.dealId}#t=${t}&p=${p}&n=${n}`;
}

export async function chooseOption(page: Page, title: string): Promise<void> {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page
    .locator(".seg-btn")
    .filter({ hasText: new RegExp(`^${escaped}$`) })
    .first()
    .click();
}

export async function waitPreview(page: Page): Promise<void> {
  await expect(page.locator(".wire-code")).toHaveText(/^[0-9a-f]{6}…[0-9a-f]{4}$/, { timeout: 8000 });
}

export async function assertAudit(page: Page, text: string): Promise<void> {
  await expect(page.locator(".audit-line")).toHaveText(text);
}

export async function copyInviteLink(page: Page): Promise<InviteParts> {
  const button = page.getByRole("button", { name: "Copy invite link" });
  await button.waitFor({ state: "visible", timeout: 20_000 });
  await button.click();
  await expect(page.locator(".invite-box button")).toHaveText("Copied");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  return parseInviteLink(link);
}

export interface SealPartyAOptions {
  mode?: string;
  preset?: string;
  maxItems?: string;
  list?: string;
  sample?: boolean;
  csv?: { name: string; mimeType: string; buffer: Buffer };
}

export async function sealPartyA(page: Page, options: SealPartyAOptions = {}): Promise<InviteParts> {
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (options.mode) await chooseOption(page, options.mode);
  if (options.preset) await chooseOption(page, options.preset);
  if (options.maxItems) await chooseOption(page, options.maxItems);
  if (options.csv) {
    await page.locator('input[type="file"]').setInputFiles(options.csv);
    await expect(page.locator(".file-chip")).toBeVisible();
  } else if (options.list !== undefined) {
    await page.locator("#list-textarea").fill(options.list);
  } else if (options.sample) {
    await page.getByRole("button", { name: "Load sample" }).click();
  }
  await waitPreview(page);
  await page.getByRole("button", { name: "Create invite link" }).click();
  return copyInviteLink(page);
}

export async function openInvite(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await assertNoStorage(page);
  await expect(page.locator("main h1")).toBeVisible({ timeout: 15_000 });
}

export async function waitTerms(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Check details" })).toBeVisible({ timeout: 15_000 });
}

export async function sealPartyB(page: Page, options: { sample?: boolean; list?: string } = {}): Promise<void> {
  if (options.list !== undefined) await page.locator("#list-textarea").fill(options.list);
  else if (options.sample) await page.getByRole("button", { name: "Load sample" }).click();
  await waitPreview(page);
  await page.getByRole("button", { name: "Compare lists" }).click();
}

export async function waitVerified(page: Page, title?: string | RegExp): Promise<void> {
  await expect(page.locator(".verified-badge").filter({ hasText: "Verified offline" })).toBeVisible({
    timeout: 30_000,
  });
  if (title !== undefined) await expect(page.locator("#verdict-title")).toHaveText(title);
}

export async function downloadCert(page: Page): Promise<{ text: string; filename: string }> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download receipt" }).click(),
  ]);
  const path = await download.path();
  expect(path, "download path").toBeTruthy();
  return { text: readFileSync(path!, "utf8"), filename: download.suggestedFilename() };
}

export async function activePubkey(): Promise<string> {
  const res = await fetch(`${REDEAL_URL}/v1/status`);
  expect(res.status).toBe(200);
  return (JSON.parse(await res.text()) as { current_pubkey: string }).current_pubkey;
}

export async function getDealDirect(dealId: string, token: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${REDEAL_URL}/v1/deals/${dealId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

export async function waitForDealCondition(
  dealId: string,
  token: string,
  predicate: (body: any) => boolean,
  timeoutMs = 15_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const res = await getDealDirect(dealId, token);
    last = res;
    if (res.status === 200 && predicate(res.body)) return res.body;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Deal condition not met: last=${JSON.stringify(last)?.slice(0, 400)}`);
}

/** Test-only SQLite fixture edit: backdates reveal_deadline so tick_check yields VOID in seconds. */
export function backdateRevealDeadline(dealId: string): void {
  const deadline = Math.floor(Date.now() / 1000) - 5;
  const script = [
    "import sqlite3, sys",
    "db, deal_id, deadline = sys.argv[1], sys.argv[2], int(sys.argv[3])",
    "con = sqlite3.connect(db, timeout=10)",
    'con.execute("PRAGMA busy_timeout=8000")',
    "cur = con.execute(\"UPDATE deals SET reveal_deadline=? WHERE deal_id=? AND state='REVEALING'\", (deadline, deal_id))",
    "con.commit()",
    "print(cur.rowcount)",
    "con.close()",
  ].join("\n");
  const res = spawnSync("python3", ["-c", script, E2E_DB, dealId, String(deadline)], { encoding: "utf8" });
  expect(res.status, res.stderr).toBe(0);
  expect(res.stdout.trim()).toBe("1");
}

export async function triggerUntilState(
  dealId: string,
  token: string,
  state: string,
  attempts = 20,
): Promise<any> {
  let last: any = null;
  for (let i = 0; i < attempts; i++) {
    const res = await getDealDirect(dealId, token);
    last = res;
    if (res.status === 200 && res.body?.state === state) return res.body;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Deal did not reach ${state}: last=${last?.status} ${JSON.stringify(last?.body)?.slice(0, 300)}`);
}
