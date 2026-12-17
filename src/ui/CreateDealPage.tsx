import { useEffect, useRef, useState } from "react";
import { blindEntries, commitmentForTags, derivePepperKey, padTags } from "../crypto/blind";
import { lowercaseHex } from "../crypto/jcs";
import type { OverlapMode } from "../crypto/verify";
import { ApiError, cancelDealBestEffort, commitDealWithRetry, createDeal, isAbortError } from "../protocol/api";
import { PRESET_LABELS, PRESET_NOTES, type PresetId } from "../protocol/normalize";
import {
  buildInviteLink,
  computeTermsHash,
  DEFAULT_MAX_ITEMS,
  generateP0,
  maskInviteLink,
  MAX_ITEMS_OPTIONS,
  MODE_DESCRIPTIONS,
  type MaxItems,
} from "../protocol/terms";
import {
  Callout,
  CopyButton,
  ErrorView,
  HUMAN_MODE_LABELS,
  LockIcon,
  MetaLine,
  PageHead,
  StatusPanel,
  useCountdown,
} from "./Layout";
import { ListInputCard, useListInput } from "./ListInputCard";
import {
  ResultView,
  useDealSession,
  wipeTransientSecrets,
  type ActiveSession,
  type DealUpdate,
  type Outcome,
} from "./ResultView";

const MODE_ORDER: OverlapMode[] = ["count", "exists", "tags"];
const PRESET_ORDER: PresetId[] = ["domains", "emails", "exact"];
const LEAVE_MESSAGE =
  "Leave this check? Copy your invite link first. Closing this tab discards the key needed to finish.";

export function CreateDealPage({
  setLeaveGuard,
  discardRef,
}: {
  setLeaveGuard: (message: string | null) => void;
  discardRef: { current: (() => void) | null };
}) {
  const [mode, setMode] = useState<OverlapMode>("count");
  const [presetId, setPresetId] = useState<PresetId>("domains");
  const [maxItems, setMaxItems] = useState<MaxItems>(DEFAULT_MAX_ITEMS);
  const input = useListInput(presetId, "a");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<ActiveSession | null>(null);
  const sessionRef = useRef<ActiveSession | null>(null);
  const runAbort = useRef<AbortController | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const [deal, setDeal] = useState<DealUpdate | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reject, setReject] = useState<string | null>(null);

  const waiting = session !== null && outcome === null && reject === null;
  const guarded = busy || waiting;
  useEffect(() => {
    setLeaveGuard(guarded ? LEAVE_MESSAGE : null);
    return () => setLeaveGuard(null);
  }, [guarded, setLeaveGuard]);

  useDealSession(session, { onUpdate: setDeal, onOutcome: setOutcome, onReject: setReject });

  useEffect(() => {
    if (!sessionRef.current || (outcome === null && reject === null)) return;
    wipeTransientSecrets(sessionRef.current, outcome?.kind === "computed" && outcome.cert.result?.mode === "tags");
  }, [outcome, reject]);

  useEffect(() => {
    const dispose = () => {
      runAbort.current?.abort();
      cleanup.current?.();
      cleanup.current = null;
      if (sessionRef.current) {
        wipeTransientSecrets(sessionRef.current, false);
        sessionRef.current = null;
      }
    };
    discardRef.current = dispose;
    return () => {
      if (discardRef.current === dispose) discardRef.current = null;
    };
  }, [discardRef]);

  const remaining = useCountdown(waiting ? (deal?.deadline ?? null) : null, deal?.skew ?? 0);
  const wipe = () => {
    discardRef.current?.();
    discardRef.current = null;
    setSession(null);
    setOutcome(null);
    setReject(null);
    window.location.replace("/");
  };

  const valid = input.analysis.valid;
  const tooMany = valid > maxItems;
  const canSeal = valid > 0 && !tooMany && !busy;

  const seal = async () => {
    if (!canSeal) return;
    setError(null);
    setBusy(true);
    const p0 = generateP0();
    const ac = new AbortController();
    runAbort.current = ac;
    cleanup.current = () => p0.p0Bytes.fill(0);
    let dealId = "";
    let creatorToken = "";
    let committed = false;
    let zeroSalt: Uint8Array<ArrayBuffer> | null = null;
    let zeroLookup: Map<string, string> | null = null;

    try {
      const termsHash = await computeTermsHash({ mode, maxItems, presetId, p0B64Url: p0.p0B64Url });
      ac.signal.throwIfAborted();
      const created = await createDeal({ mode, maxItems, termsHash, signal: ac.signal });
      dealId = created.deal_id;
      creatorToken = created.creator_token;
      ac.signal.throwIfAborted();
      const pepperKey = await derivePepperKey(p0.p0Bytes, dealId, presetId);
      ac.signal.throwIfAborted();
      const localLookup = await blindEntries(pepperKey, presetId, input.analysis.entries);
      zeroLookup = localLookup;
      ac.signal.throwIfAborted();
      const sortedTags = padTags(localLookup, maxItems);
      const saltBytes = crypto.getRandomValues(new Uint8Array(32));
      const saltHex = lowercaseHex(saltBytes);
      zeroSalt = saltBytes;
      cleanup.current = () => {
        localLookup.clear();
        saltBytes.fill(0);
        p0.p0Bytes.fill(0);
      };
      const commitment = await commitmentForTags(sortedTags, saltBytes);
      ac.signal.throwIfAborted();
      await commitDealWithRetry(dealId, created.party_a_token, commitment, ac.signal);
      committed = true;
      ac.signal.throwIfAborted();
      const next: ActiveSession = {
        dealId,
        partyIndex: 0n,
        token: created.party_a_token,
        commitment,
        termsHash,
        mode,
        maxItems,
        presetId,
        sortedTags,
        saltBytes,
        saltHex,
        localLookup,
        pepperKey,
        inviteLink: buildInviteLink(window.location.origin, dealId, created.party_b_token, p0.p0B64Url, presetId),
        invitePreview: maskInviteLink(window.location.origin, dealId, presetId),
      };
      runAbort.current = null;
      cleanup.current = null;
      sessionRef.current = next;
      setSession(next);
      setBusy(false);
    } catch (err) {
      p0.p0Bytes.fill(0);
      zeroSalt?.fill(0);
      zeroLookup?.clear();
      if (dealId && !committed) await cancelDealBestEffort(dealId, creatorToken);
      cleanup.current = null;
      if (runAbort.current === ac) runAbort.current = null;
      if (ac.signal.aborted || isAbortError(err)) return;
      const detail =
        err instanceof ApiError
          ? err.status === 0
            ? "Could not reach the server. Check your connection and try again."
            : err.message
          : err instanceof Error
            ? err.message
            : "Unexpected error.";
      setError(`Could not create check: ${detail}${dealId && !committed ? " The unfinished check was cancelled." : ""}`);
      setBusy(false);
    }
  };

  if (outcome) return <ResultView outcome={outcome} onWipe={wipe} />;
  if (reject) {
    return (
      <ErrorView title="This check could not be completed" onWipe={wipe}>
        <p>{reject}</p>
        <p>No result is shown. Clear this tab's memory and start a new check if needed.</p>
      </ErrorView>
    );
  }
  if (session) {
    const comparing = deal?.state === "REVEALING";
    return (
      <>
        <PageHead title="Send this link to your partner" focus>
          Your list is locked in. Share the link below so your partner can add theirs.
        </PageHead>
        <section className="card stack" aria-labelledby="invite-title">
          <div className="card-head">
            <div>
              <h2 id="invite-title">One-time invite link</h2>
              <p className="card-sub">
                Your partner reviews the check settings, adds their list, and both browsers compute the overlap.
              </p>
            </div>
          </div>
          <div className="invite-box">
            <code className="invite-preview" title="Secret key is kept in the link fragment">
              {session.invitePreview}
            </code>
            <CopyButton className="btn btn-primary" text={session.inviteLink ?? ""} label="Copy invite link" />
            <p className="field-hint">
              Clicking Copy places the full invite link on your clipboard; the secret at the end is hidden here for
              privacy.
            </p>
          </div>
          <Callout tone="warn" title="Send privately to your partner">
            <p>
              Anyone with this link can claim the partner seat once.
              {session.mode === "tags"
                ? " Matches mode is on, so both sides will see which items matched."
                : ""}
            </p>
          </Callout>
          <StatusPanel comparing={comparing} remaining={remaining} />
          <p className="keep-open">
            <LockIcon />
            <span>Keep this tab open. Refreshing or closing it discards your local key.</span>
          </p>
          <MetaLine mode={session.mode} presetId={session.presetId} maxItems={session.maxItems} />
        </section>
      </>
    );
  }

  return (
    <>
      <PageHead title="See how many customers you share, without sharing your list">
        Your browser scrambles every row before anything leaves this tab. Neither this site nor your partner sees
        non-matching items, and your list is never stored.
      </PageHead>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void seal();
        }}
        noValidate
      >
        <div className="seg-row">
          <div className="seg-group" role="group" aria-label="Show">
            <span className="seg-label">Show</span>
            <div className="seg-track">
              {MODE_ORDER.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`seg-btn${mode === m ? " seg-btn-active" : ""}`}
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                >
                  {HUMAN_MODE_LABELS[m]}
                </button>
              ))}
            </div>
          </div>
          <div className="seg-group" role="group" aria-label="Format">
            <span className="seg-label">Format</span>
            <div className="seg-track">
              {PRESET_ORDER.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`seg-btn${presetId === p ? " seg-btn-active" : ""}`}
                  aria-pressed={presetId === p}
                  onClick={() => setPresetId(p)}
                >
                  {PRESET_LABELS[p]}
                </button>
              ))}
            </div>
          </div>
          <div className="seg-group" role="group" aria-label="List limit">
            <span className="seg-label">List limit</span>
            <div className="seg-track">
              {MAX_ITEMS_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`seg-btn${maxItems === n ? " seg-btn-active" : ""}`}
                  aria-pressed={maxItems === n}
                  onClick={() => setMaxItems(n)}
                >
                  {n.toLocaleString("en-US")}
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode === "tags" ? (
          <Callout tone="warn" title="Matches mode reveals which items overlap">
            <p>Both sides will see the exact matching items. Share it privately with a trusted partner.</p>
          </Callout>
        ) : (
          <p className="field-hint">{MODE_DESCRIPTIONS[mode]}</p>
        )}
        <p className="field-hint">{PRESET_NOTES[presetId]}</p>

        <ListInputCard presetId={presetId} maxItems={maxItems} controller={input} />

        {error && <Callout tone="error">{error}</Callout>}

        <div className="actions">
          {valid === 0 && (
            <p className="guidance" id="seal-guidance">
              Add at least one valid item above to continue.
            </p>
          )}
          {tooMany && (
            <p className="guidance guidance-warn" id="seal-guidance">
              You have {valid} valid items, above the {maxItems.toLocaleString("en-US")} limit. Raise List limit or
              remove items. Nothing is silently dropped.
            </p>
          )}
          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={!canSeal}
            aria-describedby={valid === 0 || tooMany ? "seal-guidance" : undefined}
          >
            {busy ? "Creating invite link…" : "Create invite link"}
          </button>
          <p className="fine-print">Your partner gets 30 minutes to join while you keep this tab open.</p>
        </div>
      </form>
    </>
  );
}
