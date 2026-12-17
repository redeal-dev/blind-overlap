import { useEffect, useRef, useState, type ReactNode } from "react";
import type { OverlapMode } from "../crypto/verify";
import { PRESET_LABELS, type PresetId } from "../protocol/normalize";
import { CAUTION_REMAINING_S } from "../protocol/terms";

export const HUMAN_MODE_LABELS: Record<OverlapMode, string> = {
  count: "Count",
  exists: "Yes / No",
  tags: "Matches",
};

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* legacy fallback */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "clipboard-proxy";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

export function CopyButton({
  text,
  label,
  className = "btn btn-secondary",
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const onCopy = async () => {
    const ok = await copyToClipboard(text);
    setState(ok ? "copied" : "failed");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2200);
  };

  return (
    <button type="button" className={className} onClick={() => void onCopy()} aria-live="polite">
      {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}
    </button>
  );
}

export function ShieldIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M10 2.2 4 4.6v4.7c0 3.8 2.5 6.7 6 8.5 3.5-1.8 6-4.7 6-8.5V4.6L10 2.2Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="m7.2 10 1.9 1.9 3.7-3.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LockIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true" focusable="false">
      <rect x="4" y="9" width="12" height="8" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M6.8 9V6.6a3.2 3.2 0 0 1 6.4 0V9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function VerifiedBadge({ children }: { children: ReactNode }) {
  return (
    <span className="verified-badge">
      <ShieldIcon />
      <span>{children}</span>
    </span>
  );
}

export function Callout({
  tone,
  title,
  children,
  role,
}: {
  tone: "warn" | "error" | "neutral";
  title?: string;
  children: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <div className={`callout callout-${tone}`} role={role ?? (tone === "error" ? "alert" : undefined)}>
      {title && <strong>{title}</strong>}
      <div className="callout-body">{children}</div>
    </div>
  );
}

export function PageHead({
  title,
  children,
  focus = false,
}: {
  title: string;
  children?: ReactNode;
  focus?: boolean;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <header className="page-head">
      <h1 ref={ref} tabIndex={focus ? -1 : undefined}>
        {title}
      </h1>
      {children && <p className="lede">{children}</p>}
    </header>
  );
}

export function FocusHeading({
  as: Tag = "h1",
  id,
  className,
  children,
}: {
  as?: "h1" | "h2";
  id: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <Tag ref={ref} id={id} className={className} tabIndex={-1}>
      {children}
    </Tag>
  );
}

export function ErrorView({
  title,
  tone = "error",
  onWipe,
  retry,
  children,
}: {
  title: string;
  tone?: "error" | "warn" | "neutral";
  onWipe?: () => void;
  retry?: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <PageHead title={title} focus />
      <section className="card stack">
        <Callout tone={tone}>
          <div className="callout-body">{children}</div>
        </Callout>
        <div className="button-row">
          {retry && (
            <button type="button" className="btn btn-primary" onClick={retry}>
              Try again
            </button>
          )}
          {onWipe ? (
            <button type="button" className="btn btn-secondary" onClick={onWipe}>
              Clear &amp; start over
            </button>
          ) : (
            <a className="btn btn-secondary" href="/">
              Start over
            </a>
          )}
        </div>
      </section>
    </>
  );
}

export function StatusPanel({
  comparing,
  remaining,
  role = "sender",
}: {
  comparing: boolean;
  remaining: number | null;
  role?: "sender" | "joiner";
}) {
  const urgent = remaining !== null && remaining < Number(CAUTION_REMAINING_S);
  const joinerOrComparing = role === "joiner" || comparing;
  return (
    <>
      <div className="status-panel">
        <span className="spinner" aria-hidden="true" />
        <div className="status-copy">
          <strong>{joinerOrComparing ? "Comparing lists…" : "Waiting for partner…"}</strong>
          <span>
            {role === "joiner" && !comparing
              ? "Both lists are locked in. Finalizing with the sender now."
              : comparing
                ? "Both lists are locked in. Computing the overlap now."
                : "This page updates automatically as soon as your partner submits their list."}
          </span>
        </div>
        <div className="countdown">
          <span className="countdown-label">{joinerOrComparing ? "Reveal window" : "Expires in"}</span>
          <span className={"countdown-value" + (urgent ? " countdown-urgent" : "")}>
            {remaining === null ? "--:--" : formatCountdown(remaining)}
          </span>
        </div>
      </div>
      {urgent && remaining !== null && remaining > 0 && (
        <Callout tone="warn" title="Less than 3 minutes left">
          <p>
            {joinerOrComparing
              ? "Less than 3 minutes left to finish revealing. If time runs out, the check will void cleanly."
              : "Less than 3 minutes left for your partner to join. If time runs out, nothing is shared."}
          </p>
        </Callout>
      )}
    </>
  );
}

export function MetaLine({
  mode,
  presetId,
  maxItems,
}: {
  mode: OverlapMode;
  presetId: PresetId;
  maxItems: number;
}) {
  return (
    <p className="meta-line">
      {HUMAN_MODE_LABELS[mode]} / {PRESET_LABELS[presetId]} / Up to {maxItems.toLocaleString("en-US")} items
    </p>
  );
}

export function downloadText(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function shortHex(value: string, head = 6, tail = 4): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function formatUtc(ts: bigint): string {
  return new Date(Number(ts) * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

export function formatCountdown(total: number): string {
  const s = Math.max(0, Math.floor(total));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Live countdown against a server deadline, adjusting local time by `skewSec`. */
export function useCountdown(deadline: bigint | null, skewSec: number): number | null {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (deadline === null) return;
    setNow(Math.floor(Date.now() / 1000));
    const id = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 500);
    return () => window.clearInterval(id);
  }, [deadline]);
  return deadline === null ? null : Math.max(0, Number(deadline) - (now + skewSec));
}

export function Layout({
  children,
  onNewCheck,
  leaveActive = false,
  whyActive = false,
  verifyActive = false,
}: {
  children: ReactNode;
  onNewCheck: () => void;
  leaveActive?: boolean;
  whyActive?: boolean;
  verifyActive?: boolean;
}) {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <button type="button" className="brand" onClick={onNewCheck}>
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
              <rect width="24" height="24" rx="4" fill="#111827" />
              <circle cx="9.75" cy="12" r="4.5" stroke="#ffffff" strokeWidth="1.75" />
              <circle cx="14.25" cy="12" r="4.5" stroke="#ffffff" strokeWidth="1.75" />
            </svg>
            <span>Blind Overlap</span>
          </button>
          <nav className="topbar-nav" aria-label="Primary">
            <a
              className="nav-link"
              href="/why"
              aria-current={whyActive ? "page" : undefined}
              target={leaveActive ? "_blank" : undefined}
              rel={leaveActive ? "noopener" : undefined}
            >
              Why
            </a>
            <button type="button" className="nav-link" onClick={onNewCheck}>
              New check
            </button>
          </nav>
        </div>
      </header>
      <main className="workspace">{children}</main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>
            Open-source browser overlap check. Support &amp; feature requests:{" "}
            <a className="footer-link" href="mailto:hello@redeal.dev">
              hello@redeal.dev
            </a>
          </span>
          <div className="footer-links">
            <a
              className="footer-link"
              href="https://github.com/redeal-dev/blind-overlap"
              target="_blank"
              rel="noopener"
            >
              GitHub
            </a>
            <a
              className="footer-link"
              href="/verify"
              aria-current={verifyActive ? "page" : undefined}
              target={leaveActive ? "_blank" : undefined}
              rel={leaveActive ? "noopener" : undefined}
            >
              Verify a receipt
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
