import { PINNED_PUBKEY_SHA256 } from "../crypto/pubkey";
import { PageHead } from "./Layout";

export function WhyPage() {
  return (
    <>
      <PageHead title="Why Blind Overlap" focus>
        Compare customer lists in a minute without handing either list to a third party.
      </PageHead>

      <section className="card stack" aria-labelledby="why-problem">
        <div className="card-head">
          <h2 id="why-problem">The problem</h2>
        </div>
        <div className="prose">
          <p>
            Co-selling teams, advisors, and recruiters often need to know how many accounts they share before signing a
            broader deal. Most either email spreadsheets to a third party and hope nobody leaks them, or spend weeks
            wiring CRM integrations and security reviews.
          </p>
          <p>
            You should be able to answer an overlap question without storing your customer list on someone else's
            server.
          </p>
        </div>
      </section>

      <section className="card stack" aria-labelledby="why-how">
        <div className="card-head">
          <div>
            <h2 id="why-how">How it protects your list</h2>
            <p className="card-sub">Plaintext entries never leave your browser.</p>
          </div>
        </div>
        <ul className="info-list">
          <li>
            <strong>Scrambled in your browser.</strong> Before anything is sent, your browser turns each row into a
            one-way code using a per-check secret kept in the invite link after <code>#</code> (browsers do not send{" "}
            <code>#</code> fragments to servers).
          </li>
          <li>
            <strong>List size stays hidden.</strong> Your list is padded with decoy codes up to the list limit (100,
            250, or 1,000), so neither the server nor your partner learns how many real rows you entered.
          </li>
          <li>
            <strong>Locked before comparing.</strong> Both sides submit a cryptographic commitment before codes are
            compared, so nobody can edit their list after seeing the other side.
          </li>
          <li>
            <strong>Only what you agreed to see.</strong> In Count or Yes / No mode, neither side learns which rows
            matched. In Matches mode, your browser decodes only the rows that appeared in both lists.
          </li>
        </ul>
      </section>

      <section className="card stack" aria-labelledby="why-limits">
        <div className="card-head">
          <div>
            <h2 id="why-limits">Security boundaries</h2>
            <p className="card-sub">What this tool guarantees, and what it assumes.</p>
          </div>
        </div>
        <ul className="info-list">
          <li>
            <strong>Only accept links from people you trust.</strong> Repeated checks from an untrusted sender could
            probe whether specific domains or emails appear in your list. Every check requires you to submit manually;
            nothing runs automatically.
          </li>
          <li>
            <strong>Invite links are one-time keys.</strong> Anyone with an invite link can submit a list and claim the
            partner seat once. Send invite links over a private channel, especially in Matches mode.
          </li>
          <li>
            <strong>What the server sees and keeps.</strong> Plaintext lists and the per-check secret never leave your
            browser. Blind Overlap's open-source clearing service (Redeal) sees only scrambled hex codes in volatile
            memory while matching, and stores check metadata plus the signed receipt (in Matches mode, the receipt
            stores only scrambled matching codes that cannot be decoded from the receipt alone). No request bodies or
            invite tokens are logged.
          </li>
          <li>
            <strong>Check it yourself.</strong> This site's source is open on{" "}
            <a href="https://github.com/redeal-dev/blind-overlap" target="_blank" rel="noopener">
              GitHub
            </a>
            , and your browser runs it locally to scramble your list. Watch your browser's Network tab (DevTools) to
            confirm zero domains, emails, or company names leave this tab, and verify receipts locally on the{" "}
            <a href="/verify">receipt verifier</a> or with the Redeal CLI: <code>uvx redeal verify cert.json</code>.
          </li>
        </ul>
      </section>

      <details className="tech-details">
        <summary>Technical details (hashing, commitments &amp; signatures)</summary>
        <div className="tech-details-body">
          <p className="muted-copy">
            Exact primitives used in your browser and by Redeal's <code>overlap.v1</code> clearing protocol.
          </p>
          <dl className="kv-grid">
            <div>
              <dt>Key derivation</dt>
              <dd>
                32-byte random secret <code>p0</code> (Base64url in <code>#p=</code>) passed through{" "}
                <code>HKDF-SHA256</code> (salt <code>blind-overlap-kdf-v1:&#123;deal_id&#125;</code>, info{" "}
                <code>pepper-v1:&#123;preset_id&#125;</code>) into a non-extractable 256-bit HMAC key. Raw{" "}
                <code>p0</code> bytes are zeroed immediately after derivation.
              </dd>
            </div>
            <div>
              <dt>Row blinding</dt>
              <dd>
                Domain-separated <code>HMAC-SHA256(key, "v1:&#123;preset_id&#125;:&#123;normalized_item&#125;")</code>{" "}
                producing 64 lowercase hex characters per unique row.
              </dd>
            </div>
            <div>
              <dt>Decoy padding</dt>
              <dd>
                Unused slots up to <code>max_items</code> (100, 250, or 1,000) are filled with fresh 32-byte{" "}
                <code>crypto.getRandomValues</code> hex tags, never derived from the shared secret, then sorted in byte
                order.
              </dd>
            </div>
            <div>
              <dt>Commit-reveal</dt>
              <dd>
                Each browser commits{" "}
                <code>"sha256:" || hex(sha256(JCS(&#123;"tags": [...]&#125;) || raw_32_byte_salt))</code> using strict
                RFC 8785 JCS before either side reveals. Revealed tags and salts stay in zeroized RAM on the clearing
                server and are wiped on completion.
              </dd>
            </div>
            <div>
              <dt>Settings lock</dt>
              <dd>
                <code>
                  terms_hash = "sha256:" || hex(sha256(JCS(&#123;"max_items": ..., "mode": ..., "p0_bind": ...,
                  "preset_id": ...&#125;)))
                </code>{" "}
                with <code>p0_bind = "sha256:" || hex(sha256("blind-overlap-p0-bind-v1:" || p0_b64url))</code> over
                the 43-character Base64url <code>#p=</code> secret. The partner's browser recomputes this before
                committing and rejects any mismatch.
              </dd>
            </div>
            <div>
              <dt>Signed receipts</dt>
              <dd>
                FIPS 204 ML-DSA-65 signature (empty context) over canonical <code>JCS</code> of the receipt (excluding{" "}
                <code>signature</code>), verified offline via <code>@noble/post-quantum</code> against raw key digest{" "}
                <code>{PINNED_PUBKEY_SHA256}</code> by default (overridable via <code>VITE_REDEAL_PUBKEY</code> or a
                custom key in the verifier).
              </dd>
            </div>
            <div>
              <dt>Browser hygiene</dt>
              <dd>
                Zero cookies, browser storage, or third-party requests. URL <code>#</code> fragments are captured in
                memory and removed via <code>history.replaceState</code> before React renders. Responses enforce{" "}
                <code>Referrer-Policy: no-referrer</code>, <code>Cache-Control: no-store</code>, and a self-hosted{" "}
                <code>Content-Security-Policy</code> (<code>default-src 'self'</code>, <code>object-src 'none'</code>
                , <code>frame-ancestors 'none'</code>, inline SVG favicon via <code>img-src 'self' data:</code>).
              </dd>
            </div>
          </dl>
        </div>
      </details>

      <div className="button-row">
        <a className="btn btn-primary" href="/">
          Start a check
        </a>
        <a className="btn btn-secondary" href="/verify">
          Verify a receipt
        </a>
      </div>
    </>
  );
}
