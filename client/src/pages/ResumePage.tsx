import { type ChangeEvent, useEffect, useState } from "react";
import { analyzeResume, ApiError, deleteResume, getResume, type Resume, saveResume, type User } from "../api";
import ProfileEditor from "../components/ProfileEditor";
import { drafts } from "../drafts";

const MAX_BYTES = 2 * 1024 * 1024; // the server enforces this too

type Props = { user: User; onSignedOut: () => void; onChanged: () => void };

export default function ResumePage({ user, onSignedOut, onChanged }: Props) {
  const [saved, setSaved] = useState<Resume | null>(null);
  const [draft, setDraft] = useState<Resume | null>(() => drafts.get(user.id) ?? null); // edits not yet saved
  const [removed, setRemoved] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "loading" | "analysing" | "saving">("loading");
  const [loadFailed, setLoadFailed] = useState(false);

  const show = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onSignedOut();
    setError(err instanceof Error ? err.message : "Unexpected error");
  };

  useEffect(() => {
    getResume(user.id)
      .then(({ resume }) => setSaved(resume))
      .catch((err) => { setLoadFailed(true); show(err); })
      .finally(() => setBusy(""));
  }, []);

  useEffect(() => {
    if (draft) drafts.set(user.id, draft);
    else drafts.delete(user.id);
  }, [draft]);

  // Warn before closing the page with unsaved work.
  useEffect(() => {
    if (!draft) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft !== null]);

  async function run(state: "analysing" | "saving", work: () => Promise<void>) {
    setBusy(state);
    setError("");
    setStatus("");
    try {
      await work();
    } catch (err) {
      show(err);
    } finally {
      setBusy("");
    }
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = ""; // lets the same file be chosen again
    if (!file) return;
    if (draft && !window.confirm("Replace your unsaved changes with this file?")) return;
    if (file.size > MAX_BYTES) return setError("The file is larger than 2 MB");
    await run("analysing", async () => {
      const pdf = new Blob([await file.arrayBuffer()], { type: "application/pdf" });
      const result = await analyzeResume(user.id, pdf);
      setDraft({ filename: file.name.slice(0, 200), profile: result.profile });
      setRemoved(result.removed);
      setStatus("Review the details below, then save. Nothing is saved yet.");
    });
  }

  const save = () =>
    run("saving", async () => {
      const { resume } = await saveResume(user.id, draft!);
      setSaved(resume);
      setDraft(null);
      setRemoved([]);
      setStatus("Saved.");
      onChanged();
    });

  async function remove() {
    if (!window.confirm("Delete your saved resume information?")) return;
    await run("saving", async () => {
      await deleteResume(user.id);
      setSaved(null);
      setDraft(null);
      setRemoved([]);
      setStatus("Deleted.");
      onChanged();
    });
  }

  const current = draft ?? saved;

  if (busy === "loading") return <p>Loading…</p>;

  return (
    <>
      <section className="card import">
        <h2>{saved ? "Replace your resume" : "Upload your resume"}</h2>
        <p>
          PDF, up to 2 MB and 5 pages. It is analysed by a model on your computer, and the file itself is not stored.{" "}
          <a href="/sample-resume.pdf" download>Download a fictional sample</a>
        </p>
        <input type="file" accept="application/pdf,.pdf" onChange={upload} disabled={busy !== "" || loadFailed} aria-label="Resume PDF" />
        <p role="status">
          {busy === "analysing" ? "Analysing… the first run can take a few minutes while the model loads." : status}
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        {removed.length > 0 && (
          <p>Left out because it does not match your resume: {removed.join("; ")}. Add back anything that is correct.</p>
        )}
      </section>

      {current && (
        <>
          <p>
            <strong>{current.filename}</strong> {draft ? "· unsaved changes" : "· saved"}
          </p>
          {draft && <p>Check titles, degrees, dates and descriptions against your resume. The AI can get them wrong.</p>}
          <fieldset className="plain stack" disabled={busy !== ""}>
            <ProfileEditor profile={current.profile} onChange={(profile) => setDraft({ ...current, profile })} />
          </fieldset>
          <div className="actions">
            <button onClick={save} disabled={!draft || busy !== ""}>{busy === "saving" ? "Saving…" : "Save"}</button>
            {draft && (
              <button className="link" disabled={busy !== ""} onClick={() => { setDraft(null); setRemoved([]); setStatus(""); setError(""); }}>
                Discard changes
              </button>
            )}
            {saved && <button className="ghost" disabled={busy !== ""} onClick={remove}>Delete resume</button>}
          </div>
        </>
      )}
    </>
  );
}
