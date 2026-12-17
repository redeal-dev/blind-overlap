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
            <strong>Check it yourself.</strong> Your browser runs this site's JavaScript locally to scramble your list.
            Watch your browser's Network tab (DevTools) to confirm zero domains, emails, or company names leave this
            tab, and verify receipts locally on the <a href="/verify">receipt verifier</a> or with the Redeal CLI:{" "}
            <code>uvx redeal verify cert.json</code>.
          </li>
        </ul>
      </section>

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
