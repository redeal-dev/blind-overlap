import { useRef, useState } from "react";
import { StrictJsonError } from "../crypto/jcs";
import { activePubkey, PINNED_PUBKEY_SHA256, PUBKEY_RE, pubkeyFingerprint } from "../crypto/pubkey";
import { CertificateError, UnsupportedMechanismError, verifyCertificate, type VerifiedCert } from "../crypto/verify";
import { Callout, CopyButton, FocusHeading, PageHead, VerifiedBadge } from "./Layout";
import { CertFacts } from "./ResultView";

const MAX_CERT_BYTES = 1024 * 1024;

type VerifyState =
  | { kind: "verified"; cert: VerifiedCert; anchor: string; cli: string }
  | { kind: "unsupported" }
  | { kind: "failed"; message: string };

export function VerifyPage() {
  const [certText, setCertText] = useState("");
  const [pubkeyText, setPubkeyText] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerifyState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadFile = async (file: File) => {
    setFileError(null);
    setResult(null);
    if (file.size > MAX_CERT_BYTES) {
      setFileError("Receipt file is larger than the 1 MiB limit. Nothing was read.");
      return;
    }
    try {
      const text = await file.text();
      if (text.trim() === "") {
        setFileError("That file is empty.");
        return;
      }
      setCertText(text);
    } catch {
      setFileError("Could not read that file.");
    }
  };

  const verifyNow = async () => {
    setFileError(null);
    const trimmed = certText.trim();
    if (trimmed === "") {
      setResult({ kind: "failed", message: "Paste a receipt or drop a cert.json file first." });
      return;
    }
    const custom = pubkeyText.trim();
    if (custom !== "" && !PUBKEY_RE.test(custom)) {
      setResult({
        kind: "failed",
        message: "Custom public key must match mldsa65: followed by 3,904 lowercase hex characters.",
      });
      return;
    }
    setBusy(true);
    try {
      const cert = verifyCertificate(trimmed, custom === "" ? activePubkey : custom);
      const fingerprint = await pubkeyFingerprint(cert.pubkey);
      const isPinned = fingerprint === PINNED_PUBKEY_SHA256;
      const anchor = isPinned
        ? "Verified with built-in Blind Overlap (Redeal) key"
        : custom !== ""
          ? `Verified with custom key (${fingerprint})`
          : `Verified with configured key (${fingerprint})`;
      const cli = isPinned ? "uvx redeal verify cert.json" : `uvx redeal verify cert.json --pubkey '${cert.pubkey}'`;
      setResult({ kind: "verified", cert, anchor, cli });
    } catch (err) {
      if (err instanceof UnsupportedMechanismError) {
        setResult({ kind: "unsupported" });
      } else if (err instanceof StrictJsonError) {
        setResult({
          kind: "failed",
          message: "This receipt file is damaged or not valid JSON (for example, edited or truncated).",
        });
      } else {
        setResult({
          kind: "failed",
          message:
            err instanceof CertificateError || err instanceof Error ? err.message : "Could not verify this receipt.",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Verify a receipt">
        Confirm that a receipt from a past comparison has not been forged or edited. Everything runs locally in your
        browser.
      </PageHead>
      <section className="card stack" aria-labelledby="verify-title">
        <div className="card-head">
          <div>
            <h2 id="verify-title">Receipt file</h2>
            <p className="card-sub">Drop your downloaded receipt or paste its JSON below.</p>
          </div>
        </div>
        <div
          className={`dropzone-large${dragOver ? " dropzone-active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void loadFile(file);
          }}
        >
          <div className="dropzone-copy">
            <strong>Drop receipt (.json) here</strong>
            <span>or choose a file (max 1 MiB)</span>
          </div>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => fileInput.current?.click()}>
            Choose receipt file
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json,text/plain"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void loadFile(file);
            }}
          />
        </div>
        {fileError && (
          <p className="inline-error" role="alert">
            {fileError}
          </p>
        )}
        <div className="field">
          <label className="field-label" htmlFor="cert-text">
            Receipt JSON
          </label>
          <textarea
            id="cert-text"
            className="textarea textarea-sm"
            rows={6}
            placeholder='{"cert_version":"2", ...}'
            value={certText}
            onChange={(e) => {
              setCertText(e.target.value);
              setResult(null);
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
        <details className="inline-details">
          <summary>Using a custom clearing server? Enter its public key</summary>
          <div className="inline-details-body">
            <div className="field">
              <label className="field-label" htmlFor="pubkey-text">
                Custom public key <span className="optional">(optional)</span>
              </label>
              <input
                id="pubkey-text"
                className="input mono"
                type="text"
                placeholder="mldsa65:… for self-hosted server"
                value={pubkeyText}
                onChange={(e) => {
                  setPubkeyText(e.target.value);
                  setResult(null);
                }}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
              <p className="field-hint">
                Leave blank to use the built-in Blind Overlap (Redeal) key. Custom keys must start with{" "}
                <code>mldsa65:</code> followed by 3,904 lowercase hex characters.
              </p>
            </div>
          </div>
        </details>
        {result?.kind === "failed" && (
          <Callout tone="error" title="Verification failed">
            <p>{result.message}</p>
          </Callout>
        )}
        {result?.kind === "unsupported" && (
          <Callout tone="warn" title="Unsupported mechanism" role="status">
            <p>
              This verifier supports <code>overlap.v1</code> receipts only. Run <code>uvx redeal verify cert.json</code>{" "}
              for other formats.
            </p>
          </Callout>
        )}
        <div className="actions">
          <button type="button" className="btn btn-primary btn-block" onClick={() => void verifyNow()} disabled={busy}>
            {busy ? "Verifying locally…" : "Verify receipt"}
          </button>
        </div>
      </section>
      {result?.kind === "verified" && (
        <section className="card stack" aria-labelledby="verified-title">
          <div className="card-head">
            <div>
              <FocusHeading as="h2" id="verified-title">
                Receipt verified offline
              </FocusHeading>
              <p className="card-sub">
                The cryptographic signature (ML-DSA-65) and receipt checks passed locally in this browser.
              </p>
            </div>
          </div>
          <div>
            <VerifiedBadge>{result.anchor}</VerifiedBadge>
          </div>
          <CertFacts cert={result.cert} />
          <div className="cli-block">
            <div className="cli-head">
              <span className="minor-heading">Independent CLI check</span>
              <CopyButton className="btn btn-ghost btn-small" text={result.cli} label="Copy command" />
            </div>
            <pre tabIndex={0} className="code-block">
              <code>{result.cli}</code>
            </pre>
            <p className="field-hint">Replace cert.json with your downloaded receipt file.</p>
          </div>
        </section>
      )}
      <section className="card stack" aria-labelledby="trust-title">
        <div className="card-head">
          <div>
            <h2 id="trust-title">How to verify it yourself</h2>
            <p className="card-sub">Inspect the network traffic or check the receipt outside this browser.</p>
          </div>
        </div>
        <ol className="trust-list">
          <li>
            <strong>Inspect network traffic.</strong> Open your browser's Network tab (DevTools), load the sample lists
            across two tabs, and confirm request bodies contain only check settings, hashes, scrambled 64-character hex
            codes, and salts. Zero domains, emails, or company names are sent.
          </li>
          <li>
            <strong>Verify the receipt offline.</strong> Run <code>uvx redeal verify cert.json</code> (replace{" "}
            <code>cert.json</code> with your downloaded file, or add <code>--pubkey '...'</code> for custom keys) to
            check the signature directly with the open-source Redeal CLI.
          </li>
          <li>
            <strong>Where the trust boundary sits.</strong> Your plaintext list and invite secret never leave your
            browser. Blind Overlap's open-source clearing service (Redeal) sees only scrambled hex codes in memory while
            matching, and stores check metadata plus the signed receipt (matching codes only in Matches mode). No
            request bodies or invite tokens are logged.
          </li>
        </ol>
      </section>
    </>
  );
}
