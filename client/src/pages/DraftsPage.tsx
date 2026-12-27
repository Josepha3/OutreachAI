import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  ApiError,
  connectGmail,
  disconnectGmail,
  getGmail,
  type GmailState,
  resolveSend,
  sendWithGmail,
  deleteDraft,
  type Draft,
  draftAction,
  type DraftState,
  editDraft,
  generateDraft,
  getDrafts,
  type Purpose,
  regenerateDraft,
  saveSenderName,
  type User,
} from "../api";
import GmailPanel from "../components/GmailPanel";
import { ConfirmSend, RealHistory, Unsettled } from "../components/RealSend";
import { type EmailEdit, unsavedEmails } from "../drafts";

const statusLabels = { draft: "Draft", approved: "Approved", rejected: "Rejected", sending: "Sending / unconfirmed", sent: "Sent" };
const purposeLabels: Record<Purpose, string> = {
  internship: "Internship inquiry",
  networking: "Networking",
  referral: "Referral request",
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Target = { name: string; run: (signal: AbortSignal) => Promise<unknown> };
type Progress = { done: number; total: number; name: string; seconds: number };
type Props = { user: User; onSignedOut: () => void; active: boolean; gmailNotice: string };

export default function DraftsPage({ user, onSignedOut, active, gmailNotice }: Props) {
  const [state, setState] = useState<DraftState | null>(null);
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState<Purpose>("internship");
  const [edits, setEdits] = useState(() => unsavedEmails.get(user.id) ?? new Map<number, EmailEdit>());
  const [progress, setProgress] = useState<Progress | null>(null);
  const [failures, setFailures] = useState<(Target & { reason: string })[]>([]);
  const [working, setWorking] = useState(false);
  const [rewriting, setRewriting] = useState<number | null>(null); // its fields are locked meanwhile
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [gmail, setGmail] = useState<GmailState | null>(null);
  const [connectNotice, setConnectNotice] = useState(gmailNotice);
  // The draft version open in the confirmation box.
  const [confirming, setConfirming] = useState<{ id: number; version: number; repeat: boolean } | null>(null);
  const cancel = useRef<AbortController | null>(null);

  const show = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onSignedOut();
    setError(err instanceof Error ? err.message : "Unexpected error");
  };
  const load = () =>
    Promise.all([getDrafts(user.id), getGmail(user.id)])
      .then(([next, mail]) => {
        setGmail(mail);
        setState(next);
        setName((current) => current || next.senderName);
      })
      .catch(show);

  // Contacts, the selection or the goal may have changed on another tab.
  useEffect(() => {
    if (active) load();
  }, [active]);

  // Logging out stops a running batch.
  useEffect(() => () => cancel.current?.abort(), []);

  useEffect(() => {
    if (edits.size === 0) {
      unsavedEmails.delete(user.id);
      return;
    }
    unsavedEmails.set(user.id, edits);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edits]);

  const setEdit = (id: number, edit: EmailEdit | null) =>
    setEdits((current) => {
      const next = new Map(current);
      if (edit) next.set(id, edit);
      else next.delete(id);
      return next;
    });

  /** One email at a time. Each is saved as it finishes, so stopping loses nothing. */
  async function generate(targets: Target[]) {
    if (cancel.current || targets.length === 0) return;
    const controller = (cancel.current = new AbortController());
    setError("");
    setNotice("");
    setFailures([]);
    const failed: (Target & { reason: string })[] = [];
    let done = 0;
    for (const [index, target] of targets.entries()) {
      setProgress({ done: index, total: targets.length, name: target.name, seconds: 0 });
      const started = Date.now();
      const timer = setInterval(
        () => setProgress((p) => p && { ...p, seconds: Math.round((Date.now() - started) / 1000) }),
        1000,
      );
      let stop = "";
      try {
        for (let attempt = 1; ; attempt += 1) {
          try {
            await target.run(controller.signal);
            break;
          } catch (err) {
            // The model may still be finishing a request that was just cancelled.
            const busy = err instanceof ApiError && err.status === 429 && err.message.startsWith("Another");
            if (!busy || attempt >= 5 || controller.signal.aborted) throw err;
            await pause(2000 * attempt);
          }
        }
        done += 1;
      } catch (err) {
        if (controller.signal.aborted) stop = "Cancelled";
        else if (err instanceof ApiError && err.status === 401) onSignedOut();
        else {
          const reason = err instanceof Error ? err.message : "Unexpected error";
          failed.push({ ...target, reason });
          // Every later request would fail the same way.
          if (!(err instanceof ApiError) || [400, 429, 503].includes(err.status)) stop = "Stopped";
        }
      } finally {
        clearInterval(timer);
      }
      await load();
      if (stop) failed.push(...targets.slice(index + 1).map((t) => ({ ...t, reason: `Not attempted (${stop.toLowerCase()})` })));
      if (stop || controller.signal.aborted) break;
    }
    cancel.current = null;
    setProgress(null);
    setFailures(failed);
    setNotice(`${done} of ${targets.length} finished.`);
  }

  async function act(work: () => Promise<unknown>, draftId?: number) {
    setWorking(true);
    setError("");
    setNotice("");
    try {
      await work();
      if (draftId !== undefined) setEdit(draftId, null);
    } catch (err) {
      show(err);
    } finally {
      await load();
      setWorking(false);
    }
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    await act(() => saveSenderName(user.id, name));
  }

  async function connect(tracking: boolean) {
    if (edits.size > 0 && !window.confirm("Connecting leaves this page and discards unsaved email edits. Continue?")) return;
    await act(async () => window.location.assign((await connectGmail(user.id, tracking)).url));
  }

  function disconnect() {
    if (!window.confirm("Disconnect Gmail? Your history stays.")) return;
    void act(async () => {
      const { revoked } = await disconnectGmail(user.id);
      setConnectNotice("");
      if (!revoked) setNotice("Disconnected here. To remove access at Google too, visit myaccount.google.com/connections.");
    });
  }

  async function sendReal(draft: Draft, repeat: boolean) {
    const sender = gmail?.account?.email;
    if (!sender) return;
    await act(async () => {
      try {
        const { send } = await sendWithGmail(user.id, draft, sender, repeat);
        setConfirming(null);
        if (send.status === "sent") setNotice(`Real email sent to ${send.recipientEmail}.`);
        else if (send.status === "failed") throw new Error(send.error ?? "Not sent");
      } catch (err) {
        if (err instanceof ApiError && err.repeat) return setConfirming({ id: draft.id, version: draft.version, repeat: true });
        setConfirming(null);
        throw err;
      }
    });
  }

  function resolve(sendId: number, wasSent: boolean) {
    const question = wasSent
      ? "Mark as sent? Do this only if you saw it in your Sent folder."
      : "Mark as not sent? If it did go out and you send again, they get it twice.";
    if (window.confirm(question)) void act(() => resolveSend(user.id, sendId, wasSent));
  }

  if (!state || !gmail) return error ? <p className="error" role="alert">{error}</p> : <p>Loading drafts…</p>;

  const missingSetup = [
    !state.senderName && "save your name below",
    !state.hasResume && "save your resume (Resume tab)",
    !state.goal && "enter an outreach goal (Ranking tab)",
  ].filter(Boolean);
  const draftsFor = (contactId: number) => state.drafts.filter((d) => d.contactId === contactId);
  const target = (c: DraftState["selected"][number]): Target => ({
    name: c.name,
    run: (signal) => generateDraft(user.id, c.id, purpose, signal),
  });
  // A batch never rewrites an email you rejected; use the contact's own button for that.
  const missing = state.selected.filter((c) => !state.drafts.some((d) => d.contactId === c.id));
  const blocked = progress !== null || working || missingSetup.length > 0;

  function regenerate(draft: Draft) {
    const warning = edits.has(draft.id) ? "Your unsaved edits will be lost. " : "";
    if (!window.confirm(`${warning}Replace this email with a new one?`)) return;
    void generate([
      {
        name: draft.recipientName,
        run: async (signal) => {
          setRewriting(draft.id);
          try {
            await regenerateDraft(user.id, draft, signal);
            setEdit(draft.id, null);
            await load();
          } finally {
            setRewriting(null);
          }
        },
      },
    ]);
  }

  return (
    <>
      <GmailPanel gmail={gmail} notice={connectNotice} busy={working} onConnect={connect} onDisconnect={disconnect} />

      <section className="card stack">
        <h2>Write emails</h2>
        {missingSetup.length > 0 && <p>Before generating: {missingSetup.join(", ")}.</p>}
        <form onSubmit={saveName}>
          <label>
            Your name (signs each email)
            <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Purpose
            <select value={purpose} onChange={(e) => setPurpose(e.target.value as Purpose)}>
              {Object.entries(purposeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="submit" disabled={working || name.trim() === state.senderName}>
            {name.trim() === state.senderName && state.senderName ? "Name saved" : "Save name"}
          </button>
        </form>

        {state.selected.length === 0 ? (
          <p>No contacts selected. On the Ranking tab, tick contacts and save the selection.</p>
        ) : (
          <>
            <div className="actions">
              <button type="button" disabled={blocked || missing.length === 0} onClick={() => generate(missing.map(target))}>
                Generate all missing ({missing.length})
              </button>
            </div>
            <ul>
              {state.selected.map((c) => {
                const existing = draftsFor(c.id);
                const open = existing.some((d) => d.status === "draft" || d.status === "approved" || d.status === "sending");
                return (
                  <li key={c.id}>
                    <div>
                      <strong>{c.name}</strong>
                      <span>{[c.role || "Role unknown", c.company || "Company unknown"].join(" · ")}</span>
                    </div>
                    {open ? (
                      <small>Has a draft</small>
                    ) : (
                      <button type="button" disabled={blocked} onClick={() => generate([target(c)])}>
                        {existing.length ? "Write another" : "Generate"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {progress && (
          <div>
            <progress value={progress.done} max={progress.total} />
            <p role="status">
              Writing {progress.done + 1} of {progress.total}: {progress.name} ({progress.seconds} s)
            </p>
            <button type="button" className="ghost" onClick={() => cancel.current?.abort()}>Cancel</button>
          </div>
        )}
        {!progress && notice && <p role="status">{notice}</p>}
        {failures.length > 0 && (
          <div>
            {failures.map((f, i) => <p key={i} className="error">{f.name}: {f.reason}</p>)}
            <button type="button" disabled={blocked} onClick={() => generate(failures)}>Retry ({failures.length})</button>
          </div>
        )}
      </section>

      {error && <p className="error" role="alert">{error}</p>}

      <section className="card stack">
        <h2>Drafts</h2>
        <p><small>Read every email before approving. The model can be wrong, and automatic checks do not catch everything.</small></p>
        {state.drafts.every((d) => d.status === "sent") && <p>No unsent drafts.</p>}
        {state.drafts.filter((d) => d.status !== "sent").map((d) => {
          const edit = edits.get(d.id);
          const outdated = edit !== undefined && edit.version !== d.version;
          const text = edit ?? d;
          const change = (field: "subject" | "body", value: string) => {
            const next = { version: edit?.version ?? d.version, subject: text.subject, body: text.body, [field]: value };
            const same = next.subject === d.subject && next.body === d.body;
            setEdit(d.id, same ? null : next);
          };
          const locked = d.status === "sending";
          const canSendReal = gmail.account !== null && !gmail.account.needsReconnect;
          return (
            <article key={d.id} className="draft">
              <p>
                <strong>To {d.recipientName}</strong> <small>{d.recipientEmail} · {d.followUpOf === null ? purposeLabels[d.purpose] : "Follow-up"}</small>
                <span className="badge">{statusLabels[d.status]}</span>
              </p>
              {d.contactId === null && <p className="error">This contact was deleted, so the email cannot be sent.</p>}
              <label>Subject<input maxLength={150} value={text.subject} disabled={working || locked || rewriting === d.id} onChange={(e) => change("subject", e.target.value)} /></label>
              <label>Message<textarea rows={10} maxLength={3000} value={text.body} disabled={working || locked || rewriting === d.id} onChange={(e) => change("body", e.target.value)} /></label>
              {outdated && <p className="error">This draft changed since you started editing. Copy anything you need, then discard your edits.</p>}
              {edit && <p><small>Unsaved edits. Saving returns the email to Draft, so it needs approval again.</small></p>}
              {locked && (
                <Unsettled
                  send={gmail.sends.find((m) => m.draftId === d.id && m.status !== "failed")}
                  busy={working}
                  onResolve={(wasSent) => {
                    const send = gmail.sends.find((m) => m.draftId === d.id && m.status === "uncertain");
                    if (send) resolve(send.id, wasSent);
                  }}
                  onRefresh={() => void load()}
                />
              )}
              {confirming?.id === d.id && confirming.version === d.version && d.status === "approved" && !edit && canSendReal && (
                <ConfirmSend
                  draft={d}
                  sender={gmail.account!.email}
                  repeat={confirming.repeat}
                  busy={working}
                  onSend={() => void sendReal(d, confirming.repeat)}
                  onCancel={() => setConfirming(null)}
                />
              )}
              {!locked && <div className="actions">
                {!edit && d.status === "approved" && canSendReal && (
                  <button
                    type="button"
                    disabled={working || d.contactId === null}
                    onClick={() => setConfirming({ id: d.id, version: d.version, repeat: false })}
                  >
                    Send with Gmail…
                  </button>
                )}
                {edit && (
                  <>
                    <button type="button" disabled={working || outdated} onClick={() => act(() => editDraft(user.id, d.id, edit), d.id)}>Save edits</button>
                    <button type="button" className="link" onClick={() => setEdit(d.id, null)}>Discard edits</button>
                  </>
                )}
                {!edit && d.status === "draft" && (
                  <button type="button" disabled={working || d.contactId === null} onClick={() => act(() => draftAction(user.id, d, "approve"))}>Approve</button>
                )}
                {!edit && d.status === "approved" && d.followUpOf === null && (
                  <button
                    type="button"
                    disabled={working || d.contactId === null}
                    onClick={() => {
                      if (window.confirm(`Simulate sending to ${d.recipientEmail}? No real email will be sent.`)) {
                        void act(() => draftAction(user.id, d, "send"));
                      }
                    }}
                  >
                    Simulated send
                  </button>
                )}
                {d.followUpOf === null && (
                  <button type="button" className="link" disabled={blocked || d.contactId === null} onClick={() => regenerate(d)}>Regenerate</button>
                )}
                {d.status !== "rejected" && (
                  <button type="button" className="ghost" disabled={working} onClick={() => act(() => draftAction(user.id, d, "reject"))}>Reject</button>
                )}
                <button
                  type="button"
                  className="ghost"
                  disabled={working}
                  onClick={() => {
                    if (window.confirm("Delete this draft?")) void act(() => deleteDraft(user.id, d), d.id);
                  }}
                >
                  Delete
                </button>
              </div>}
            </article>
          );
        })}
      </section>

      <RealHistory sends={gmail.sends} />

      <section className="card stack">
        <h2>Simulated mailbox</h2>
        <p><strong>Nothing here was really sent.</strong> <small>This is a record inside OutreachAI for trying out the workflow.</small></p>
        {state.sent.length === 0 && <p>No simulated emails yet.</p>}
        {state.sent.map((m) => (
          <details key={m.id}>
            <summary>[Simulated] {m.subject} — {m.recipientName}, {new Date(m.sentAt).toLocaleString()}</summary>
            <p><small>To {m.recipientEmail}</small></p>
            <p className="email">{m.body}</p>
          </details>
        ))}
      </section>
    </>
  );
}
