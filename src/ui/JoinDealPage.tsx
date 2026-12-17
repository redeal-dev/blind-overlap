import { useEffect, useRef, useState } from "react";
import { blindEntries, commitmentForTags, derivePepperKey, padTags } from "../crypto/blind";
import { lowercaseHex, type Json } from "../crypto/jcs";
import { activePubkey } from "../crypto/pubkey";
import { assertLiveBinding, verifyCertificate } from "../crypto/verify";
import {
  ApiError,
  commitDealWithRetry,
  getCertificateWithRetry,
  getDealWithRetry,
  isAbortError,
  recoverCommit409,
} from "../protocol/api";
import { PRESET_LABELS, PRESET_NOTES } from "../protocol/normalize";
import {
  CAUTION_REMAINING_S,
  DEAL_ID_RE,
  MODE_DESCRIPTIONS,
  precheckPartyB,
  type FragmentSecret,
  type JoinBootstrap,
  type PrecheckResult,
} from "../protocol/terms";
import {
  Callout,
  ErrorView,
  formatCountdown,
  HUMAN_MODE_LABELS,
  LockIcon,
  MetaLine,
  PageHead,
  StatusPanel,
  useCountdown,
  VerifiedBadge,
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

type OkPrecheck = Extract<PrecheckResult, { kind: "ok" }>;
type PrecheckState =
  | PrecheckResult
  | { kind: "loading" }
  | { kind: "invalid_token" }
  | { kind: "invalid_link" }
  | { kind: "network"; message: string };

const PRECHECK_ERRORS: Record<"invalid_token" | "invalid_link" | "seat_taken" | "expiring", { title: string; body: string[] }> = {
  invalid_token: {
    title: "Invite link not recognized",
    body: [
      "This link is invalid, or its invite has expired.",
      "Ask the sender to send a fresh invite link.",
    ],
  },
  invalid_link: {
    title: "This invite link is not valid",
    body: ["This check could not be found. Ask the sender to resend the original invite link."],
  },
  seat_taken: {
    title: "This partner seat has already been claimed",
    body: [
      "Someone has already used this one-time invite link.",
      "If you didn't expect this, ask the sender to start a new check.",
    ],
  },
  expiring: {
    title: "This check is about to expire",
    body: [
      "Less than 30 seconds remain to join, so this invite can no longer be accepted. Nothing was shared.",
      "Ask the sender to start a new check.",
    ],
  },
};

const LEAVE_MESSAGE =
  "Leave this check? Your invite secret lives only in this tab. Refreshing or leaving now means the sender must resend the link.";

function Err({
  title,
  tone = "warn",
  retry,
  onWipe,
  lines,
}: {
  title: string;
  tone?: "warn" | "error";
  retry?: () => void;
  onWipe?: () => void;
  lines: string[];
}) {
  return (
    <ErrorView title={title} tone={tone} retry={retry} onWipe={onWipe}>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </ErrorView>
  );
}

export function JoinDealPage({
  dealId,
  bootstrap,
  setLeaveGuard,
  discardRef,
}: {
  dealId: string;
  bootstrap: JoinBootstrap | null;
  setLeaveGuard: (message: string | null) => void;
  discardRef: { current: (() => void) | null };
}) {
  const secret: FragmentSecret | null = bootstrap?.secret ?? null;
  const dealIdValid = DEAL_ID_RE.test(dealId);
  const input = useListInput(secret?.presetId ?? "domains", "b");
  const [pre, setPre] = useState<PrecheckState>({ kind: "loading" });
  const [retryTick, setRetryTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sealConsumed, setSealConsumed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<ActiveSession | null>(null);
  const sessionRef = useRef<ActiveSession | null>(null);
  const runAbort = useRef<AbortController | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const [deal, setDeal] = useState<DealUpdate | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reject, setReject] = useState<string | null>(null);

  useEffect(() => {
    if (!secret || !dealIdValid) return;
    const ac = new AbortController();
    let alive = true;
    setPre({ kind: "loading" });
    getDealWithRetry(dealId, secret.inviteToken, ac.signal)
      .then(async (dealView) => {
        if (!alive) return;
        const result = await precheckPartyB(dealView as unknown as Json, secret, dealId);
        if (alive) setPre(result);
      })
      .catch((err) => {
        if (!alive || isAbortError(err)) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setPre({ kind: "invalid_token" });
        } else if (err instanceof ApiError && err.status === 404) {
          setPre({ kind: "invalid_link" });
        } else {
          setPre({
            kind: "network",
            message: err instanceof Error ? err.message : "Could not load this check.",
          });
        }
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [dealId, dealIdValid, secret, retryTick]);

  const terminalPrecheckError = !dealIdValid || (pre.kind !== "loading" && pre.kind !== "ok" && pre.kind !== "network");
  const waiting = session !== null && outcome === null && reject === null;
  const guarded = secret !== null && outcome === null && reject === null && !terminalPrecheckError;
  useEffect(() => {
    setLeaveGuard(guarded ? LEAVE_MESSAGE : null);
    return () => setLeaveGuard(null);
  }, [guarded, setLeaveGuard]);

  useEffect(() => {
    if ((terminalPrecheckError || reject !== null) && secret) secret.p0Bytes.fill(0);
  }, [terminalPrecheckError, reject, secret]);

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
      if (secret) secret.p0Bytes.fill(0);
    };
    discardRef.current = dispose;
    return () => {
      if (discardRef.current === dispose) discardRef.current = null;
    };
  }, [secret, discardRef]);

  const termsDeadline = pre.kind === "ok" && !session && outcome === null && reject === null ? pre.deal.commit_deadline : null;
  const remaining = useCountdown(
    waiting ? (deal?.deadline ?? null) : termsDeadline,
    waiting ? (deal?.skew ?? 0) : pre.kind === "ok" ? pre.skewSec : 0,
  );

  const wipe = () => {
    discardRef.current?.();
    discardRef.current = null;
    setSession(null);
    setOutcome(null);
    setReject(null);
    window.location.replace("/");
  };

  const valid = input.analysis.valid;
  const tooMany = pre.kind === "ok" && valid > pre.maxItems;
  const canSeal = pre.kind === "ok" && valid > 0 && !tooMany && !busy && !sealConsumed;

  const seal = async (info: OkPrecheck) => {
    if (!secret || !canSeal) return;
    setBusy(true);
    setError(null);
    const ac = new AbortController();
    runAbort.current = ac;
    cleanup.current = () => secret.p0Bytes.fill(0);
    let zeroSalt: Uint8Array<ArrayBuffer> | null = null;
    let zeroLookup: Map<string, string> | null = null;

    try {
      const pepperKey = await derivePepperKey(secret.p0Bytes, dealId, info.presetId);
      ac.signal.throwIfAborted();
      const localLookup = await blindEntries(pepperKey, info.presetId, input.analysis.entries);
      zeroLookup = localLookup;
      ac.signal.throwIfAborted();
      const sortedTags = padTags(localLookup, info.maxItems);
      const saltBytes = crypto.getRandomValues(new Uint8Array(32));
      const saltHex = lowercaseHex(saltBytes);
      zeroSalt = saltBytes;
      cleanup.current = () => {
        localLookup.clear();
        saltBytes.fill(0);
        secret.p0Bytes.fill(0);
      };
      const commitment = await commitmentForTags(sortedTags, saltBytes);
      ac.signal.throwIfAborted();

      try {
        await commitDealWithRetry(dealId, secret.inviteToken, commitment, ac.signal);
      } catch (err) {
        if (ac.signal.aborted) throw err;
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        const conflict = await recoverCommit409(dealId, secret.inviteToken, ac.signal);
        ac.signal.throwIfAborted();
        if (conflict.kind === "seat_taken") {
          zeroSalt.fill(0);
          zeroLookup.clear();
          setPre({ kind: "seat_taken" });
          setBusy(false);
          return;
        }
        if (conflict.kind === "terminal") {
          if (conflict.state === "EXPIRED" || conflict.state === "CANCELLED") {
            zeroSalt.fill(0);
            zeroLookup.clear();
            setPre({ kind: conflict.state === "EXPIRED" ? "expired" : "cancelled" });
            setBusy(false);
            return;
          }
          if (!conflict.certId) throw new Error("The check completed without a receipt reference.");
          const raw = await getCertificateWithRetry(conflict.certId, ac.signal, {});
          ac.signal.throwIfAborted();
          const cert = verifyCertificate(raw, activePubkey);
          assertLiveBinding(cert, {
            dealId,
            partyIndex: 1n,
            commitment,
            termsHash: info.termsHash,
            mode: info.mode,
            maxItems: info.maxItems,
            localLookup,
          });
          zeroSalt.fill(0);
          if (cert.outcome !== "COMPUTED" || cert.result?.mode !== "tags") zeroLookup.clear();
          runAbort.current = null;
          setOutcome(
            cert.outcome === "VOID"
              ? {
                  kind: "void",
                  cert,
                  raw,
                  presetId: info.presetId,
                  mode: info.mode,
                  maxItems: info.maxItems,
                  partyIndex: 1n,
                }
              : { kind: "computed", cert, raw, localLookup, presetId: info.presetId, partyIndex: 1n },
          );
          setBusy(false);
          return;
        }
        throw new Error(conflict.kind === "error" ? conflict.message : "The check closed before your list was submitted.");
      }

      ac.signal.throwIfAborted();
      const next: ActiveSession = {
        dealId,
        partyIndex: 1n,
        token: secret.inviteToken,
        commitment,
        termsHash: info.termsHash,
        mode: info.mode,
        maxItems: info.maxItems,
        presetId: info.presetId,
        sortedTags,
        saltBytes,
        saltHex,
        localLookup,
        pepperKey,
      };
      runAbort.current = null;
      cleanup.current = null;
      sessionRef.current = next;
      setSession(next);
      setBusy(false);
    } catch (err) {
      zeroSalt?.fill(0);
      zeroLookup?.clear();
      cleanup.current = null;
      if (runAbort.current === ac) runAbort.current = null;
      if (ac.signal.aborted || isAbortError(err)) return;
      const detail =
        err instanceof ApiError
          ? err.status === 0
            ? "Could not reach the server. Check your connection."
            : err.message
          : err instanceof Error
            ? err.message
            : "Unexpected error.";
      setError(`Could not submit your list: ${detail}`);
      setSealConsumed(true);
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
  if (!dealIdValid) {
    return (
      <Err
        title="This invite link is not valid"
        lines={["This invite address is malformed. Ask the sender to resend the original invite link."]}
      />
    );
  }
  if (!secret) {
    const lead =
      bootstrap?.hadFragment === true
        ? "The private key at the end of this link (after #) is malformed or incomplete."
        : "The private key at the end of this link (after #) was missing.";
    return (
      <Err
        title="Invite link incomplete"
        lines={[
          `${lead} This usually happens if the page was refreshed or a chat preview stripped the link.`,
          "Ask the sender to resend the original invite link.",
        ]}
      />
    );
  }
  if (session) {
    const comparing = deal?.state === "REVEALING";
    return (
      <>
        <PageHead key="join-wait" title="Comparing lists…" focus>
          Both lists are locked in. Completing the overlap with the sender now.
        </PageHead>
        <section className="card stack" aria-labelledby="join-wait-title">
          <div className="card-head">
            <div>
              <h2 id="join-wait-title">List locked in</h2>
              <p className="card-sub">Only scrambled codes leave your browser.</p>
            </div>
          </div>
          <StatusPanel role="joiner" comparing={comparing} remaining={remaining} />
          <p className="keep-open">
            <LockIcon />
            <span>Keep this tab open. Refreshing clears the local secret needed to show your result.</span>
          </p>
          <MetaLine mode={session.mode} presetId={session.presetId} maxItems={session.maxItems} />
        </section>
      </>
    );
  }
  if (pre.kind === "loading") {
    return (
      <>
        <PageHead title="Loading invite…">Checking the invite terms in your browser.</PageHead>
        <section className="card">
          <div className="loading-panel">
            <span className="spinner" aria-hidden="true" />
            <span>Loading check details…</span>
          </div>
        </section>
      </>
    );
  }
  if (pre.kind === "expired" || pre.kind === "cancelled") {
    return <ResultView outcome={{ kind: pre.kind }} onWipe={wipe} />;
  }
  if (pre.kind === "tampered") {
    return (
      <Err
        title="Invite link does not match this check"
        tone="error"
        lines={[
          `This invite may have been modified. ${pre.reason}`,
          "Ask the sender to resend the original link without edits. Nothing was sent.",
        ]}
      />
    );
  }
  if (pre.kind === "network") {
    return (
      <Err
        title="Could not load this invite"
        tone="error"
        retry={() => setRetryTick((n) => n + 1)}
        lines={[pre.message, "Check your connection and try again."]}
      />
    );
  }
  if (pre.kind !== "ok") {
    const info = PRECHECK_ERRORS[pre.kind];
    return <Err title={info.title} lines={info.body} />;
  }

  const urgent = remaining !== null && remaining < Number(CAUTION_REMAINING_S);
  return (
    <>
      <PageHead key="join-terms" title="Compare lists privately" focus>
        Review the check settings below, then add your list. The sender's list is already locked in, and nothing leaves
        your browser unscrambled.
      </PageHead>
      <section className="card stack" aria-labelledby="terms-title">
        <div className="card-head">
          <div>
            <h2 id="terms-title">Check details</h2>
            <p className="card-sub">Locked by the sender. Any change rejects this link.</p>
          </div>
          <VerifiedBadge>Terms locked</VerifiedBadge>
        </div>
        <dl className="terms-grid">
          <div>
            <dt>Result</dt>
            <dd>
              <strong>{HUMAN_MODE_LABELS[pre.mode]}</strong>
              <span>{MODE_DESCRIPTIONS[pre.mode]}</span>
            </dd>
          </div>
          <div>
            <dt>Format</dt>
            <dd>
              <strong>{PRESET_LABELS[pre.presetId]}</strong>
              <span>{PRESET_NOTES[pre.presetId]}</span>
            </dd>
          </div>
          <div>
            <dt>List limit</dt>
            <dd>
              <strong>{pre.maxItems.toLocaleString("en-US")} items</strong>
              <span>Padded with decoy codes so list sizes stay hidden.</span>
            </dd>
          </div>
          <div>
            <dt>Expires in</dt>
            <dd>
              <strong className="mono countdown-inline">{remaining === null ? "--:--" : formatCountdown(remaining)}</strong>
              <span>Time left to review and submit.</span>
            </dd>
          </div>
        </dl>
        {urgent && remaining !== null && remaining > 0 && (
          <Callout tone="warn" title="Less than 3 minutes left">
            <p>Submit soon. If time runs out, the check expires cleanly and nothing is shared.</p>
          </Callout>
        )}
        <Callout tone="warn" title="Only accept checks from people you trust">
          <p>
            Repeated checks from an untrusted sender can probe whether specific items appear in your list. Nothing is
            ever checked automatically.
          </p>
        </Callout>
      </section>
      <section className="card stack" aria-labelledby="seal-title">
        <ListInputCard
          presetId={pre.presetId}
          maxItems={pre.maxItems}
          controller={input}
          title="Add your list"
          subtitle="Scrambled locally in this tab before comparing."
          titleId="seal-title"
        />
        {error && <Callout tone="error">{error}</Callout>}
        <div className="actions">
          {valid === 0 && !sealConsumed && (
            <p className="guidance" id="join-seal-guidance">
              Add at least one valid item above to continue.
            </p>
          )}
          {tooMany && !sealConsumed && (
            <p className="guidance guidance-warn" id="join-seal-guidance">
              You have {valid} valid items, above the {pre.maxItems.toLocaleString("en-US")} limit. Trim your list.
              Nothing is silently dropped.
            </p>
          )}
          {sealConsumed && (
            <p className="guidance" id="join-seal-guidance">
              This attempt was interrupted, so the one-time link won't retry automatically. Ask the sender to confirm or
              send a new link.
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={!canSeal}
            aria-describedby={valid === 0 || tooMany || sealConsumed ? "join-seal-guidance" : undefined}
            onClick={() => void seal(pre)}
          >
            {busy ? "Comparing lists…" : "Compare lists"}
          </button>
          <p className="fine-print">Refreshing this page discards the one-time invite secret.</p>
        </div>
      </section>
    </>
  );
}
