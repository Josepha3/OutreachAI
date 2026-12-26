import type { Draft, GmailSend } from "../api";

type ConfirmProps = {
  draft: Draft;
  sender: string;
  repeat: boolean; // this person already got a real email
  busy: boolean;
  onSend: () => void;
  onCancel: () => void;
};

/** The last look before a real email leaves. */
export function ConfirmSend({ draft, sender, repeat, busy, onSend, onCancel }: ConfirmProps) {
  return (
    <div className="confirm" role="group" aria-label="Confirm real email">
      <p><strong>This sends a real email. It cannot be undone.</strong></p>
      <dl>
        <dt>From</dt><dd>{sender}</dd>
        <dt>To</dt><dd>{draft.recipientName} &lt;{draft.recipientEmail}&gt;</dd>
        <dt>Subject</dt><dd>{draft.subject}</dd>
        <dt>Message</dt><dd className="email">{draft.body}</dd>
      </dl>
      {repeat && <p className="error">You already sent this person a real email. Send another only if you mean to.</p>}
      <div className="actions">
        <button type="button" disabled={busy} onClick={onSend}>
          {busy ? "Sending…" : repeat ? "Send to them again" : "Send real email"}
        </button>
        <button type="button" className="link" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

type UnsettledProps = {
  send: GmailSend | undefined;
  busy: boolean;
  onResolve: (wasSent: boolean) => void;
  onRefresh: () => void;
};

/** Shown while a draft is locked because Gmail's answer is missing. */
export function Unsettled({ send, busy, onResolve, onRefresh }: UnsettledProps) {
  if (send?.status !== "uncertain") {
    return (
      <div className="actions">
        <span>Sending through Gmail…</span>
        <button type="button" className="link" onClick={onRefresh}>Check again</button>
      </div>
    );
  }
  return (
    <div className="confirm">
      <p className="error"><strong>Delivery uncertain.</strong> {send.error}</p>
      <p>
        Wait a few minutes, then look in the Sent folder of {send.senderEmail}. Search for{" "}
        <code>to:{send.recipientEmail}</code>. It will not be resent automatically.
      </p>
      <p><small>Message-ID: <code>{send.messageId}</code></small></p>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => onResolve(true)}>It is in my Sent folder</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => onResolve(false)}>It was not sent</button>
      </div>
    </div>
  );
}

const labels = { pending: "Preparing", sending: "Sending", sent: "Sent", failed: "Not sent", uncertain: "Uncertain" };

export function RealHistory({ sends }: { sends: GmailSend[] }) {
  return (
    <section className="card stack" aria-label="Real emails">
      <h2>Real emails (Gmail)</h2>
      {sends.length === 0 && <p>No real emails yet.</p>}
      {sends.map((m) => (
        <details key={m.id}>
          <summary>
            [{labels[m.status]}] {m.subject} — {m.recipientName}, {new Date(m.createdAt).toLocaleString()}
          </summary>
          <p><small>From {m.senderEmail} to {m.recipientEmail}</small></p>
          {m.error && <p className="error">{m.error}</p>}
          {m.resolvedByUser && <p><small>Outcome confirmed by you.</small></p>}
          {m.gmailMessageId && <p><small>Gmail message id: {m.gmailMessageId}</small></p>}
          <p className="email">{m.body}</p>
        </details>
      ))}
    </section>
  );
}
