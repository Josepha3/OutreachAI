import type { GmailState } from "../api";

type Props = {
  gmail: GmailState;
  notice: string;
  busy: boolean;
  onConnect: () => void;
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
          <div className="actions">
            <button type="button" disabled={busy} onClick={onConnect}>Connect Gmail</button>
          </div>
        </>
      ) : (
        <>
          <p>
            {account.needsReconnect ? "Access expired or was removed for " : "Connected as "}
            <strong>{account.email}</strong>. {gmail.usedToday} of {gmail.dailyLimit} real emails used in the last 24 hours.
          </p>
          <div className="actions">
            <button type="button" className={account.needsReconnect ? "" : "link"} disabled={busy} onClick={onConnect}>
              Reconnect
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={onDisconnect}>Disconnect</button>
          </div>
        </>
      )}
    </section>
  );
}
