import { useEffect, useState } from "react";
import {
  ApiError,
  type Conversation,
  type ConversationAction,
  conversationAction,
  type ConversationDetail,
  draftFollowUp,
  getConversation,
  getTracking,
  saveInterval,
  syncReplies,
  type TrackingState,
  type TrackingStatus,
  type User,
  simulateReply,
} from "../api";
import { statusLabels } from "../labels";

const sorts = {
  sent: "Newest sent",
  reply: "Latest reply",
  due: "Follow-up due date",
  name: "Contact name",
  company: "Company",
} as const;
type Sort = keyof typeof sorts;

const time = (value: string | null, missing: number) => (value ? new Date(value).getTime() : missing);
const compare: Record<Sort, (a: Conversation, b: Conversation) => number> = {
  sent: (a, b) => time(b.sentAt, 0) - time(a.sentAt, 0),
  reply: (a, b) => time(b.lastReplyAt, 0) - time(a.lastReplyAt, 0),
  due: (a, b) => time(a.dueAt, Number.MAX_SAFE_INTEGER) - time(b.dueAt, Number.MAX_SAFE_INTEGER),
  name: (a, b) => a.recipientName.localeCompare(b.recipientName),
  company: (a, b) => (a.company || "￿").localeCompare(b.company || "￿"),
};
const day = (value: string | null) => (value ? new Date(value).toLocaleDateString() : "—");

type Props = { demo: boolean; user: User; onSignedOut: () => void; active: boolean; onOpenDrafts: () => void };

export default function TrackingPage({ demo, user, onSignedOut, active, onOpenDrafts }: Props) {
  const [state, setState] = useState<TrackingState | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<TrackingStatus | "">("");
  const [sort, setSort] = useState<Sort>("sent");
  const [open, setOpen] = useState<{ id: number; detail: ConversationDetail | null } | null>(null);
  const [days, setDays] = useState("");
  const [limit, setLimit] = useState(25);
  // What is running, so the right button can say so.
  const [busy, setBusy] = useState<"" | "sync" | "write" | "save">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const show = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onSignedOut();
    setError(err instanceof Error ? err.message : "Unexpected error");
  };
  const load = () =>
    getTracking(user.id)
      .then((next) => {
        setState(next);
        setDays((current) => current || String(next.intervalDays));
      })
      .catch(show);

  // Sending happens on the Drafts tab, and scheduled syncs happen on the server.
  useEffect(() => {
    if (active) void load();
  }, [active]);

  async function run(kind: "sync" | "write" | "save", work: () => Promise<string | void>) {
    setBusy(kind);
    setError("");
    setNotice("");
    try {
      setNotice((await work()) ?? "");
    } catch (err) {
      show(err);
    } finally {
      await load();
      setBusy("");
    }
  }

  const sync = () =>
    run("sync", async () => {
      const result = await syncReplies(user.id);
      setOpen(null);
      if (result.error) throw new Error(result.error);
      const left = result.remaining ? ` ${result.remaining} still to check: sync again.` : "";
      return `Checked ${result.checked} conversations. ${result.newReplies} new replies.${left}`;
    });

  const change = (c: Conversation, action: ConversationAction, postponeDays?: number) =>
    run("save", async () => void (await conversationAction(user.id, c.id, action, postponeDays)));

  const write = (c: Conversation) =>
    run("write", async () => {
      await draftFollowUp(user.id, c.id);
      onOpenDrafts();
    });

  function toggle(id: number) {
    if (open?.id === id) return setOpen(null);
    setOpen({ id, detail: null });
    getConversation(user.id, id)
      .then((detail) => setOpen((current) => (current?.id === id ? { id, detail } : current)))
      .catch((err) => {
        setOpen(null);
        show(err);
      });
  }

  if (!state) return error ? <p className="error" role="alert">{error}</p> : <p>Loading tracking…</p>;

  const { account, conversations } = state;
  const canSync = state.configured && !!account?.active && account.canTrack;
  const query = search.trim().toLowerCase();
  const shown = conversations
    .filter((c) => !status || c.status === status)
    .filter((c) => !query || `${c.recipientName} ${c.recipientEmail} ${c.company} ${c.subject}`.toLowerCase().includes(query))
    .sort(compare[sort]);
  const visible = shown.slice(0, limit);
  const due = conversations.filter((c) => c.status === "follow_up_due").length;

  return (
    <>
      <section className="card stack">
        <h2>Reply tracking</h2>
        {!canSync && (
          <p>
            {!state.configured
              ? "Gmail is not set up on this server, so replies cannot be checked."
              : !account
                ? "Connect Gmail on the Drafts tab to check for replies."
                : !account.active
                  ? "Gmail access expired or was removed. Reconnect on the Drafts tab."
                  : "Reply tracking is off. Turn it on in the Gmail box on the Drafts tab. Sending works without it."}
          </p>
        )}
        <div className="actions">
          <button type="button" disabled={!canSync || busy !== ""} onClick={sync}>
            {busy === "sync" ? "Checking Gmail…" : "Sync now"}
          </button>
        </div>
        <p>
          <small>
            Last sync: {state.sync.lastSyncAt ? new Date(state.sync.lastSyncAt).toLocaleString() : "never"}
            {state.sync.status === "partial" && " (not everything was checked)"}
          </small>
        </p>
        {state.sync.error && <p className="error">{state.sync.error}</p>}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run("save", async () => {
              await saveInterval(user.id, Number(days));
              return "Saved.";
            });
          }}
        >
          <label>
            Days to wait before a follow-up
            <input type="number" required min={1} max={60} value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <button type="submit" disabled={busy !== "" || Number(days) === state.intervalDays}>Save</button>
        </form>
        <p><small>A follow-up is only drafted when you ask, and is never sent without your approval.</small></p>
      </section>

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy === "write" && <p role="status">Checking for a reply and writing the follow-up with your local model…</p>}

      <section className="card stack">
        <h2>Outreach{due > 0 && <span className="badge">{due} due</span>}</h2>
        <div className="filters">
          <label>Search<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, company or subject" /></label>
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value as TrackingStatus | "")}>
              <option value="">All</option>
              {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>
            Sort by
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {Object.entries(sorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>

        {conversations.length === 0 ? (
          <p>No real emails sent yet. Emails you send with Gmail appear here.</p>
        ) : (
          shown.length === 0 && <p>Nothing matches.</p>
        )}
        {state.simulatedCount > 0 && (
          <p><small>{state.simulatedCount} simulated emails are not listed: nothing was sent, so no one can reply.</small></p>
        )}

        {visible.map((c) => (
          <article key={c.id} className="conversation">
            <p>
              <strong>{c.recipientName}</strong> <small>{c.company || "Company unknown"}</small>
              <span className="badge">{statusLabels[c.status]}</span>
            </p>
            <p>{c.subject}</p>
            <dl className="facts">
              <div><dt>Sent</dt><dd>{day(c.sentAt)}</dd></div>
              <div><dt>Latest reply</dt><dd>{day(c.lastReplyAt)}</dd></div>
              <div><dt>Follow-up due</dt><dd>{day(c.dueAt)}{c.dismissedAt && " (dismissed)"}</dd></div>
              <div><dt>Last checked</dt><dd>{c.checkedAt ? new Date(c.checkedAt).toLocaleString() : "never"}</dd></div>
            </dl>
            {!c.threadId && c.status !== "uncertain" && <p><small>Replies to this email cannot be tracked, so no follow-up is suggested.</small></p>}
            {c.unavailable && <p className="error">Gmail no longer has this thread, so replies cannot be checked.</p>}
            {c.status === "uncertain" && <p className="error">Check your Sent folder, then settle this on the Drafts tab. It is never retried automatically.</p>}
            {c.autoCount > 0 && c.replyCount === 0 && <p><small>Got an automatic answer (such as out of office), which does not count as a reply.</small></p>}
            <div className="actions">
              <button type="button" className="link" aria-expanded={open?.id === c.id} onClick={() => toggle(c.id)}>
                {open?.id === c.id ? "Hide conversation" : "View conversation"}
              </button>
              {demo && c.status !== "replied" && c.status !== "closed" && c.status !== "uncertain" && (
                <button type="button" className="link" disabled={busy !== ""} onClick={() =>
                  run("save", async () => {
                    await simulateReply(user.id, c.id);
                    return "A pretend reply is waiting. Choose Sync now to pick it up.";
                  })}>
                  Simulate a reply
                </button>
              )}
              {c.status === "follow_up_drafted" && <button type="button" onClick={onOpenDrafts}>Review draft</button>}
              {(c.status === "follow_up_due" || (c.status === "awaiting_reply" && c.dueAt !== null)) && (
                <button type="button" className={c.status === "follow_up_due" ? "" : "link"} disabled={busy !== ""} onClick={() => write(c)}>
                  Draft follow-up
                </button>
              )}
              {c.dueAt !== null && c.status !== "follow_up_drafted" && (
                <>
                  <button type="button" className="link" disabled={busy !== ""} onClick={() => change(c, "postpone", state.intervalDays)}>
                    Postpone {state.intervalDays} days
                  </button>
                  <button type="button" className="link" disabled={busy !== ""} onClick={() => change(c, "dismiss")}>Dismiss reminder</button>
                </>
              )}
              {c.dismissedAt && c.status === "awaiting_reply" && (
                <button type="button" className="link" disabled={busy !== ""} onClick={() => change(c, "restore")}>Restore reminder</button>
              )}
              {c.status === "closed" ? (
                <button type="button" className="link" disabled={busy !== ""} onClick={() => change(c, "reopen")}>Reopen</button>
              ) : (
                c.status !== "uncertain" && (
                  <button type="button" className="ghost" disabled={busy !== ""} onClick={() => change(c, "close")}>Close</button>
                )
              )}
            </div>
            {open?.id === c.id &&
              (open.detail === null ? (
                <p>Loading conversation…</p>
              ) : (
                <div className="stack">
                  {open.detail.emails.map((m) => (
                    <div key={m.id}>
                      <p><small>You wrote to {c.recipientEmail}, {new Date(m.at).toLocaleString()}</small></p>
                      <p><strong>{m.subject}</strong></p>
                      <p className="email">{m.body}</p>
                    </div>
                  ))}
                  {open.detail.replies.map((r) => (
                    <p key={r.id}>
                      {r.kind === "reply" ? "Reply" : r.kind === "auto" ? "Automatic answer" : "Delivery failure"} from{" "}
                      {r.fromName || r.fromEmail} <small>{r.fromName && r.fromEmail} · {new Date(r.at).toLocaleString()}</small>
                    </p>
                  ))}
                  <p><small>OutreachAI does not read what replies say. Open Gmail to read them.</small></p>
                </div>
              ))}
          </article>
        ))}
        {shown.length > visible.length && (
          <button type="button" className="secondary" onClick={() => setLimit((n) => n + 25)}>
            Show more ({shown.length - visible.length} left)
          </button>
        )}
      </section>
    </>
  );
}
