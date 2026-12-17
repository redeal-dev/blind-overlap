import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Bytes } from "../crypto/jcs";
import { activePubkey, activePubkeyIsOverride } from "../crypto/pubkey";
import {
  assertLiveBinding,
  flakerAttribution,
  verifyCertificate,
  type OverlapMode,
  type OverlapResult,
  type VerifiedCert,
} from "../crypto/verify";
import { runSession, type DealView } from "../protocol/api";
import { toCsv } from "../protocol/csv";
import { PRESET_LABELS, type PresetId } from "../protocol/normalize";
import {
  Callout,
  CopyButton,
  FocusHeading,
  HUMAN_MODE_LABELS,
  MetaLine,
  PageHead,
  VerifiedBadge,
  downloadText,
  formatUtc,
  shortHex,
} from "./Layout";

export interface ActiveSession {
  dealId: string;
  partyIndex: bigint;
  token: string;
  commitment: string;
  termsHash: string;
  mode: OverlapMode;
  maxItems: number;
  presetId: PresetId;
  sortedTags: string[];
  saltBytes: Bytes;
  saltHex: string;
  localLookup: Map<string, string>;
  pepperKey: CryptoKey | null;
  inviteLink?: string;
  invitePreview?: string;
}

/** Zeroes reveal salt and drops ephemeral secrets; clears localLookup unless tags results need it. */
export function wipeTransientSecrets(session: ActiveSession, keepLookup: boolean): void {
  session.saltBytes.fill(0);
  session.saltHex = "";
  session.sortedTags = [];
  session.pepperKey = null;
  session.inviteLink = undefined;
  if (!keepLookup) session.localLookup.clear();
}

type ComputedOutcome = {
  kind: "computed";
  cert: VerifiedCert;
  raw: string;
  localLookup: Map<string, string>;
  presetId: PresetId;
  partyIndex?: bigint;
};

type VoidOutcome = {
  kind: "void";
  cert: VerifiedCert;
  raw: string;
  presetId: PresetId;
  mode: OverlapMode;
  maxItems: number;
  partyIndex?: bigint;
};

export type Outcome = ComputedOutcome | VoidOutcome | { kind: "expired" } | { kind: "cancelled" };

export interface DealUpdate {
  state: string;
  skew: number;
  deadline: bigint | null;
}

export interface DealHandlers {
  onUpdate: (update: DealUpdate) => void;
  onOutcome: (outcome: Outcome) => void;
  onReject: (message: string) => void;
}

/** Drives the long-poll/resilience loop, then verifies + binds the certificate before display. */
export function useDealSession(session: ActiveSession | null, handlers: DealHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    if (!session) return;
    const ac = new AbortController();
    let alive = true;
    runSession({
      dealId: session.dealId,
      token: session.token,
      partyIndex: session.partyIndex,
      signal: ac.signal,
      reveal: { sortedTags: session.sortedTags, saltHex: session.saltHex },
      onUpdate: (deal: DealView, skew: number) => {
        if (!alive) return;
        const deadline = deal.state === "REVEALING" ? deal.reveal_deadline : deal.commit_deadline;
        ref.current.onUpdate({
          state: deal.state,
          skew,
          deadline: typeof deadline === "bigint" ? deadline : null,
        });
      },
    }).then((res) => {
      if (!alive || res.kind === "aborted") return;
      if (res.kind === "expired") return ref.current.onOutcome({ kind: "expired" });
      if (res.kind === "cancelled") return ref.current.onOutcome({ kind: "cancelled" });
      if (res.kind === "seat_taken") return ref.current.onReject("This partner seat has already been claimed.");
      if (res.kind === "error") return ref.current.onReject("The check could not be completed: " + res.message);
      try {
        const cert = verifyCertificate(res.raw, activePubkey);
        assertLiveBinding(cert, {
          dealId: session.dealId,
          partyIndex: session.partyIndex,
          commitment: session.commitment,
          termsHash: session.termsHash,
          mode: session.mode,
          maxItems: session.maxItems,
          localLookup: session.localLookup,
        });
        ref.current.onOutcome(
          cert.outcome === "VOID"
            ? {
                kind: "void",
                cert,
                raw: res.raw,
                presetId: session.presetId,
                mode: session.mode,
                maxItems: session.maxItems,
                partyIndex: session.partyIndex,
              }
            : {
                kind: "computed",
                cert,
                raw: res.raw,
                localLookup: session.localLookup,
                presetId: session.presetId,
                partyIndex: session.partyIndex,
              },
        );
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        ref.current.onReject(`Receipt verification failed: ${detail} The result was not shown.`);
      }
    });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [session]);
}

function resultCli(): string {
  return activePubkeyIsOverride ? `uvx redeal verify cert.json --pubkey '${activePubkey}'` : "uvx redeal verify cert.json";
}

const UNITS: Record<PresetId, { one: string; many: string }> = {
  domains: { one: "shared domain", many: "shared domains" },
  emails: { one: "shared email address", many: "shared email addresses" },
  exact: { one: "shared item", many: "shared items" },
};

function verdictFor(mode: OverlapMode, result: OverlapResult, presetId: PresetId): { title: string; sub: string } {
  if (mode === "exists") {
    return result.overlap
      ? {
          title: "Overlap found",
          sub: "At least one item appears in both lists. Neither side learns how many or which ones.",
        }
      : { title: "No overlap found", sub: "None of the items in the two lists matched." };
  }
  const count = result.overlap_count ?? 0n;
  if (count === 0n) return { title: "No overlap found", sub: "None of the items in the two lists matched." };
  const n = Number(count);
  if (mode === "count") {
    return {
      title: `${n.toLocaleString("en-US")} ${n === 1 ? UNITS[presetId].one : UNITS[presetId].many}`,
      sub: `Both lists include ${n === 1 ? "this item" : `these ${n.toLocaleString("en-US")} items`}. Neither side learns which ${
        n === 1 ? "one" : "ones"
      }.`,
    };
  }
  return {
    title: `${n.toLocaleString("en-US")} matching ${n === 1 ? "item" : "items"}`,
    sub: "Non-matching items stay private.",
  };
}

function partyName(index: bigint): string {
  return index === 0n ? "Party A" : "Party B";
}

function partyRole(index: bigint, viewerIndex?: bigint): string {
  if (viewerIndex === undefined) {
    return index === 0n ? "Party A (check creator)" : "Party B (invited partner)";
  }
  if (index === viewerIndex) return `${partyName(index)} (you)`;
  return `${partyName(index)} (${viewerIndex === 0n ? "your partner" : "sender"})`;
}

export function CertFacts({
  cert,
  mode,
  maxItems,
  viewerIndex,
}: {
  cert: VerifiedCert;
  mode?: OverlapMode;
  maxItems?: number;
  viewerIndex?: bigint;
}) {
  const result = cert.result;
  const isVoid = cert.outcome === "VOID";
  const effMode = result?.mode ?? mode;
  const effCap = result ? Number(result.max_items) : maxItems;
  const outcomeText = isVoid
    ? `VOID: ${flakerAttribution(cert)} did not reveal before the deadline`
    : result?.mode === "exists"
      ? `COMPUTED: ${result.overlap ? "Overlap found" : "No overlap found"}`
      : result
        ? `COMPUTED: ${Number(result.overlap_count ?? 0n)} matched (list limit ${Number(result.max_items)} items${
            result.mode === "tags" ? ", matches included" : ""
          })`
        : "COMPUTED";

  const rows: [string, ReactNode, string?][] = [
    ["Outcome", <strong>{outcomeText}</strong>],
    ["Check ID", cert.deal_id, "mono break"],
    ["Receipt ID", cert.cert_id, "mono break"],
  ];
  if (cert.terms_hash) rows.push(["Terms hash", cert.terms_hash, "mono break"]);
  if (cert.external_ref) rows.push(["External ref", cert.external_ref, "break"]);
  if (effMode) rows.push(["Result", HUMAN_MODE_LABELS[effMode]]);
  if (effCap !== undefined) rows.push(["List limit", `${effCap.toLocaleString("en-US")} items (padded)`]);
  if (isVoid) {
    rows.push([
      "Non-revealing",
      (cert.void_flakers ?? []).map((f) => partyRole(f.index, viewerIndex)).join(" and "),
    ]);
    rows.push(["Details", "No overlap result was computed or disclosed."]);
  }
  const times: [string, bigint][] = [
    ["Created", cert.timing.created_at],
    ["Commits closed", cert.timing.commits_closed_at],
    ...(cert.timing.reveals_closed_at !== undefined
      ? [["Reveals closed", cert.timing.reveals_closed_at] as [string, bigint]]
      : []),
    ["Computed", cert.timing.computed_at],
  ];

  return (
    <div className="facts">
      <dl className="kv-grid">
        {rows.map(([dt, dd, cls]) => (
          <div key={dt}>
            <dt>{dt}</dt>
            <dd className={cls}>{dd}</dd>
          </div>
        ))}
      </dl>
      <div className="commitments">
        <h3 className="minor-heading">Party commitments</h3>
        {cert.parties.map((p) => (
          <div className="commitment-row" key={p.label}>
            <span className="party-name">{partyRole(p.index, viewerIndex)}</span>
            <code className="mono break">{p.commitment}</code>
          </div>
        ))}
      </div>
      <div className="timeline">
        <h3 className="minor-heading">Timestamps (UTC)</h3>
        <dl className="kv-grid">
          {times.map(([dt, ts]) => (
            <div key={dt}>
              <dt>{dt}</dt>
              <dd className="mono">{formatUtc(ts)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

function receiptFilename(cert: VerifiedCert): string {
  return `blind-overlap-cert-${cert.cert_id.slice(2, 10)}.json`;
}

function PrintSheet({ outcome }: { outcome: ComputedOutcome | VoidOutcome }) {
  const { cert, partyIndex } = outcome;
  const isVoid = outcome.kind === "void";
  const result = cert.result;
  const mode = isVoid ? outcome.mode : result!.mode;
  const cap = isVoid ? outcome.maxItems : Number(result!.max_items);
  const file = receiptFilename(cert);
  const verdict = isVoid
    ? `VOID: ${flakerAttribution(cert)} did not reveal before the deadline`
    : `COMPUTED: ${verdictFor(result!.mode, result!, outcome.presetId).title}${
        result!.mode === "exists" ? "" : ` (list limit ${Number(result!.max_items)})`
      }`;
  const kv: [string, ReactNode][] = [
    ["Check ID", cert.deal_id],
    ["Receipt ID", cert.cert_id],
    ["Result", HUMAN_MODE_LABELS[mode]],
    ["List limit", `${cap.toLocaleString("en-US")} items (padded)`],
    ["Verified outcome", <strong>{verdict}</strong>],
    [
      "Verification",
      <>
        ML-DSA-65 signature verified offline
        {cert.terms_hash ? (
          <>
            {" "}
            (settings hash <code>{cert.terms_hash}</code>)
          </>
        ) : null}
      </>,
    ],
    ["Created (UTC)", formatUtc(cert.timing.created_at)],
    ["Commits closed (UTC)", formatUtc(cert.timing.commits_closed_at)],
    ...(cert.timing.reveals_closed_at !== undefined
      ? [["Reveals closed (UTC)", formatUtc(cert.timing.reveals_closed_at)] as [string, ReactNode]]
      : []),
    ["Computed (UTC)", formatUtc(cert.timing.computed_at)],
  ];

  return (
    <section className="print-sheet" aria-label="Printable audit sheet">
      <header className="print-head">
        <div>
          <p className="print-kicker">Blind Overlap</p>
          <h1>Check Audit Sheet</h1>
        </div>
        <p className="print-date">
          Check date (UTC)
          <br />
          <strong>{formatUtc(cert.timing.computed_at)}</strong>
        </p>
      </header>
      <table className="print-table print-kv">
        <tbody>
          {kv.map(([k, v]) => (
            <tr key={k}>
              <th>{k}</th>
              <td className={k === "Check ID" || k === "Receipt ID" ? "mono" : undefined}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Party commitments</h2>
      <table className="print-table">
        <thead>
          <tr>
            <th>Party</th>
            <th>Commitment</th>
          </tr>
        </thead>
        <tbody>
          {cert.parties.map((p) => (
            <tr key={p.label}>
              <td>{partyRole(p.index, partyIndex)}</td>
              <td className="mono">{p.commitment}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {isVoid && (
        <p className="print-note">
          <strong>Non-revealing party:</strong>{" "}
          {(cert.void_flakers ?? []).map((f) => partyRole(f.index, partyIndex)).join(", ")}. No overlap result was
          computed or disclosed.
        </p>
      )}
      <div className="print-scope">
        <h2>Scope</h2>
        <p>
          This audit sheet summarizes the result of the private overlap check identified above. The cryptographic proof
          resides in the downloaded <code>{file}</code> receipt, which can be verified offline at <code>/verify</code>{" "}
          or with the open-source Redeal CLI (<code>uvx redeal verify {file}</code>; add <code>--pubkey</code> for
          custom keys). This summary alone is not a cryptographic proof.
        </p>
      </div>
      <footer className="print-foot">Generated locally in your browser.</footer>
    </section>
  );
}

function ResultActions({
  cert,
  raw,
  viewerIndex,
  onWipe,
}: {
  cert: VerifiedCert;
  raw: string;
  viewerIndex?: bigint;
  onWipe: () => void;
}) {
  const cli = resultCli();
  const file = receiptFilename(cert);
  return (
    <>
      <div className="button-row no-print">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => downloadText(file, raw, "application/json")}
        >
          Download receipt
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => window.print()}>
          Print summary
        </button>
        <button type="button" className="btn btn-secondary" onClick={onWipe}>
          Clear &amp; start over
        </button>
      </div>
      <details className="tech-details no-print">
        <summary>Signed proof &amp; offline receipt</summary>
        <div className="tech-details-body">
          <p className="muted-copy">
            Download a signed, timestamped record of this outcome in case you need proof for an NDA, deal room, or
            dispute later. Signed by Blind Overlap's clearing service (Redeal, ML-DSA-65).
          </p>
          <CertFacts cert={cert} viewerIndex={viewerIndex} />
          <div className="cli-block">
            <div className="cli-head">
              <span className="minor-heading">Verify independently with Redeal CLI</span>
              <CopyButton className="btn btn-ghost btn-small" text={cli} label="Copy command" />
            </div>
            <pre tabIndex={0} className="code-block">
              <code>{cli}</code>
            </pre>
            <p className="field-hint">Replace cert.json with your downloaded receipt ({file}).</p>
          </div>
        </div>
      </details>
    </>
  );
}

function ClosedView({ kind, onWipe }: { kind: "expired" | "cancelled"; onWipe: () => void }) {
  const expired = kind === "expired";
  return (
    <>
      <PageHead title={expired ? "Check expired" : "Check cancelled"} focus>
        {expired
          ? "The check timed out before both sides finished. Nothing was shared."
          : "The sender cancelled the check before both sides locked in."}
      </PageHead>
      <section className="card stack">
        <Callout tone="neutral" title="No receipt was issued">
          <p>
            {expired
              ? "Neither side's list was revealed, and no party was blamed."
              : "No sealed inputs were exchanged and no overlap was computed."}
          </p>
        </Callout>
        <div className="button-row">
          <button type="button" className="btn btn-primary" onClick={onWipe}>
            Clear &amp; start over
          </button>
        </div>
      </section>
    </>
  );
}

function ComputedResult({ outcome, onWipe }: { outcome: ComputedOutcome; onWipe: () => void }) {
  const { cert, raw, localLookup, presetId } = outcome;
  const result = cert.result!;
  const [query, setQuery] = useState("");
  const verdict = verdictFor(result.mode, result, presetId);
  const rows = (result.matched_tags ?? []).map((tag) => ({
    tag,
    display: localLookup.get(tag) ?? "Unknown item",
  }));
  const q = query.trim().toLowerCase();
  const filtered =
    q === "" ? rows : rows.filter((row) => row.display.toLowerCase().includes(q) || row.tag.includes(q));
  const exportCsv = () =>
    downloadText(
      `blind-overlap-matches-${cert.cert_id.slice(2, 10)}.csv`,
      toCsv([["Item", "Code"], ...rows.map((row) => [row.display, row.tag])]),
      "text/csv;charset=utf-8",
    );

  return (
    <>
      <section className="card verdict-card" aria-labelledby="verdict-title">
        <div className="verdict-head">
          <span className="outcome-pill outcome-ok">Complete</span>
          <VerifiedBadge>Verified offline</VerifiedBadge>
        </div>
        <FocusHeading id="verdict-title" className="verdict-title">
          {verdict.title}
        </FocusHeading>
        <p className="verdict-sub">{verdict.sub}</p>
        <MetaLine mode={result.mode} presetId={presetId} maxItems={Number(result.max_items)} />
      </section>
      {result.mode === "tags" && rows.length > 0 && (
        <section className="card stack" aria-labelledby="matches-title">
          <div className="card-head">
            <div>
              <h2 id="matches-title">Matching items</h2>
              <p className="card-sub">Decoded in your browser from your original list.</p>
            </div>
            <button type="button" className="btn btn-secondary btn-small" onClick={exportCsv}>
              Export CSV
            </button>
          </div>
          <>
            <label className="search-field">
              <span className="sr-only">Search matching items</span>
              <input
                type="search"
                className="input"
                placeholder="Search matching items…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="table-wrap">
              <table className="matches-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Code</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => (
                    <tr key={row.tag}>
                      <td className="item-cell">{row.display}</td>
                      <td className="tag-cell mono" title={row.tag}>
                        {shortHex(row.tag, 8, 6)}
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={2} className="empty-cell">
                        No matching items for “{query.trim()}”.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="table-foot" aria-live="polite">
              Showing {filtered.length} of {rows.length} {rows.length === 1 ? "match" : "matches"}
            </p>
          </>
        </section>
      )}
      <ResultActions cert={cert} raw={raw} viewerIndex={outcome.partyIndex} onWipe={onWipe} />
      {createPortal(<PrintSheet outcome={outcome} />, document.body)}
    </>
  );
}

function VoidResult({ outcome, onWipe }: { outcome: VoidOutcome; onWipe: () => void }) {
  const { cert, raw, presetId, mode, maxItems, partyIndex } = outcome;
  const blame = flakerAttribution(cert);
  const flakers = (cert.void_flakers ?? []).map((f) => partyRole(f.index, partyIndex));
  return (
    <>
      <section className="card verdict-card verdict-error" aria-labelledby="verdict-title">
        <div className="verdict-head">
          <span className="outcome-pill outcome-void">Voided</span>
          <VerifiedBadge>Verified offline</VerifiedBadge>
        </div>
        <FocusHeading id="verdict-title" className="verdict-title">
          Check voided: {blame} did not finish in time
        </FocusHeading>
        <p className="verdict-sub">
          No overlap was computed and nothing from your list was shared. The signed receipt records{" "}
          <strong>{flakers.join(" and ")}</strong> as non-revealing.
        </p>
        <MetaLine mode={mode} presetId={presetId} maxItems={maxItems} />
      </section>
      <ResultActions cert={cert} raw={raw} viewerIndex={partyIndex} onWipe={onWipe} />
      {createPortal(<PrintSheet outcome={outcome} />, document.body)}
    </>
  );
}

export function ResultView({ outcome, onWipe }: { outcome: Outcome; onWipe: () => void }) {
  if (outcome.kind === "expired" || outcome.kind === "cancelled") {
    return <ClosedView kind={outcome.kind} onWipe={onWipe} />;
  }
  return outcome.kind === "void" ? (
    <VoidResult outcome={outcome} onWipe={onWipe} />
  ) : (
    <ComputedResult outcome={outcome} onWipe={onWipe} />
  );
}
