/** Pure deterministic normalization presets (`domains`, `emails`, `exact`) + dedupe audit. */
import { utf8Length } from "../crypto/jcs";
import type { NormEntry } from "../crypto/blind";

export const PRESET_IDS = ["domains", "emails", "exact"] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export const PRESET_LABELS: Record<PresetId, string> = {
  domains: "Domains",
  emails: "Emails",
  exact: "Exact Text",
};

export const PRESET_NOTES: Record<PresetId, string> = {
  domains: "Best for company lists. Turns URLs like https://www.acme.com/about into acme.com.",
  emails: "Emails keep Gmail dots and +aliases as written.",
  exact: "Use Domains for company lists (Acme Inc. and Acme Corp will not match).",
};

const FORBIDDEN_RE = /[\x00-\x1f\x7f-\x9f\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeHostname(host: string, opts: { stripWww: boolean }): string | null {
  if (host === "" || /[:/?#@\\\s]/.test(host)) return null;
  let u: URL;
  try {
    u = new URL("https://" + host);
  } catch {
    return null;
  }
  if (
    u.pathname !== "/" ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== "" ||
    u.search !== "" ||
    u.hash !== ""
  ) {
    return null;
  }
  let h = u.hostname;
  if (/[[\]:]/.test(h)) return null;
  if (h.endsWith(".")) {
    if (h.endsWith("..")) return null;
    h = h.slice(0, -1);
  }
  if (opts.stripWww && h.startsWith("www.")) h = h.slice(4);
  if (h.length === 0 || h.length > 253) return null;
  const labels = h.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL_RE.test(label))) return null;
  const tld = labels[labels.length - 1];
  return tld.length < 2 || /^\d+$/.test(tld) ? null : h;
}

function normalizeDomains(raw: string): string | null {
  if (FORBIDDEN_RE.test(raw)) return null;
  let s = raw.trim().toLowerCase();
  if (s === "") return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/^[^/@]+@/, "");
  if (s.includes("[") || s.includes("]")) return null;
  return normalizeHostname(s.replace(/:\d+$/, ""), { stripWww: true });
}

function normalizeEmails(raw: string): string | null {
  if (FORBIDDEN_RE.test(raw)) return null;
  const s = raw.normalize("NFKC").trim().toLowerCase();
  if (s === "" || FORBIDDEN_RE.test(s)) return null;
  const parts = s.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  const bytes = local === "" ? 0 : utf8Length(local);
  if (/\s/.test(local) || bytes < 1 || bytes > 64) return null;
  const host = normalizeHostname(domain, { stripWww: false });
  return host ? `${local}@${host}` : null;
}

function normalizeExact(raw: string): string | null {
  if (FORBIDDEN_RE.test(raw)) return null;
  const s = raw.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return s === "" || FORBIDDEN_RE.test(s) ? null : s;
}

export function normalize(presetId: PresetId, raw: string): string | null {
  if (typeof raw !== "string") return null;
  if (presetId === "domains") return normalizeDomains(raw);
  if (presetId === "emails") return normalizeEmails(raw);
  if (presetId === "exact") return normalizeExact(raw);
  return null;
}

export interface NormalizedList {
  entries: NormEntry[];
  valid: number;
  skipped: number;
  duplicates: number;
}

/** Keeps the first-seen original display string for duplicate normalized values. */
export function normalizeList(presetId: PresetId, rawItems: string[]): NormalizedList {
  const entries: NormEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let duplicates = 0;
  for (const raw of rawItems) {
    const norm = normalize(presetId, raw);
    if (norm === null) {
      skipped++;
      continue;
    }
    if (seen.has(norm)) {
      duplicates++;
      continue;
    }
    seen.add(norm);
    entries.push({ raw, norm });
  }
  return { entries, valid: entries.length, skipped, duplicates };
}

/** Preset-matched 5-entry sample lists for instant two-tab self-testing (overlap on 2 entries). */
export const SAMPLE_LISTS: Record<PresetId, { a: string[]; b: string[] }> = {
  domains: {
    a: ["northwind.io", "contoso.com", "fabrikam.com", "adventure-works.com", "tailspin.tech"],
    b: ["contoso.com", "fabrikam.com", "litware.com", "wingtip.com", "proseware.com"],
  },
  emails: {
    a: [
      "alliances@northwind.io",
      "sales@contoso.com",
      "partners@fabrikam.com",
      "billing@adventure-works.com",
      "legal@tailspin.tech",
    ],
    b: [
      "sales@contoso.com",
      "partners@fabrikam.com",
      "ops@litware.com",
      "finance@wingtip.com",
      "legal@proseware.com",
    ],
  },
  exact: {
    a: ["Northwind Traders", "Contoso Ltd", "Fabrikam Inc", "Adventure Works", "Tailspin Toys"],
    b: ["Contoso Ltd", "Fabrikam Inc", "Litware Inc", "Wingtip Toys", "Proseware Inc"],
  },
};
