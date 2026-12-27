import type { GmailState } from "../api";

type Props = {
  gmail: GmailState;
  notice: string;
  busy: boolean;
  onConnect: (tracking: boolean) => void;
  onDisconnect: () => void;
};

export default function GmailPanel({ gmail, notice, busy, onConnect, onDisconnect }: Props) {
  const { account } = gmail;
  return (
    <section className="card stack" aria-label="Gmail connection">
      <h2>Gmail</h2>
      {notice && <p role="status">{notice}</p>}
      {!gmail.configured ? (
        <p>Real sending is switched off. Simulated sending works. To set up Gmail, see docs/GMAIL_SETUP.md.</p>
      ) : !account ? (
        <>
          <p>Not connected. OutreachAI asks only to send email; it cannot read your mail.</p>
          <p><small>Reply tracking is optional and can be enabled after connecting.</small></p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => onConnect(false)}>Connect Gmail</button>
          </div>
        </>
      ) : (
        <>
          <p>
            {account.needsReconnect ? "Access expired or was removed for " : "Connected as "}
            <strong>{account.email}</strong>. {gmail.usedToday} of {gmail.dailyLimit} real emails used in the last 24 hours.
          </p>
          {account.canTrack ? (
            <p><small>Reply tracking is on. OutreachAI can read email headers (who, when, subject), never message text or attachments.</small></p>
          ) : (
            <div>
              <p><strong>Reply tracking is off.</strong></p>
              <p>
                <small>
                  Turning it on asks Google for one more permission, <em>view message headers</em> (gmail.metadata). It is needed to
                  see whether someone answered your outreach. Google grants it for your whole mailbox, but OutreachAI only reads the
                  threads it sent and a list of which threads changed. It cannot read message text or attachments.
                </small>
              </p>
            </div>
          )}
          <div className="actions">
            {!account.canTrack && (
              <button type="button" disabled={busy} onClick={() => onConnect(true)}>Enable reply tracking</button>
            )}
            <button type="button" className={account.needsReconnect ? "" : "link"} disabled={busy} onClick={() => onConnect(account.canTrack)}>
              Reconnect
            </button>
            {account.canTrack && (
              <button type="button" className="link" disabled={busy} onClick={() => onConnect(false)}>Switch to sending only</button>
            )}
            <button type="button" className="ghost" disabled={busy} onClick={onDisconnect}>Disconnect</button>
          </div>
        </>
      )}
    </section>
  );
}
