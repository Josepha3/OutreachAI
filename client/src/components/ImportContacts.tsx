import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { ApiError, importContacts, type ImportPreview, previewImport } from "../api";

const MAX_BYTES = 200 * 1024; // the server enforces this too

const labels = {
  ready: "Ready",
  invalid: "Invalid",
  duplicate_in_file: "Duplicate in file",
  already_exists: "Already saved",
};

type Props = {
  userId: number;
  onImported: () => Promise<void>;
  onError: (error: unknown) => void;
};

export default function ImportContacts({ userId, onImported, onError }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ file: Blob; preview: ImportPreview } | null>(null);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  // Disabling or removing a control drops keyboard focus, so put it back afterwards.
  const refocus = useRef(false);
  useEffect(() => {
    if (!busy && refocus.current) {
      refocus.current = false;
      input.current?.focus();
    }
  });

  const ready = pending?.preview.rows.filter((row) => row.status === "ready").length ?? 0;

  function reset() {
    setPending(null);
    if (input.current) input.current.value = ""; // lets the same file be chosen again
  }

  function fail(error: unknown) {
    if (error instanceof ApiError && error.status === 401) return onError(error); // session expired
    reset();
    setMessage({ text: error instanceof Error ? error.message : "Unexpected error", failed: true });
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    if (!chosen) return;
    setPending(null);
    setMessage(null);
    setBusy(true);
    refocus.current = true;
    try {
      if (chosen.size > MAX_BYTES) throw new Error("The file is larger than 200 KB");
      // Keep one copy of the bytes, so what is imported is what was previewed.
      const file = new Blob([await chosen.arrayBuffer()]);
      setPending({ file, preview: await previewImport(userId, file) });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!pending) return;
    setBusy(true);
    refocus.current = true;
    try {
      const { imported, skipped } = await importContacts(userId, pending.file);
      reset();
      const summary = `Imported ${imported}. Skipped ${skipped}.`;
      setMessage({ text: summary, failed: false });
      // The import is already saved; a failed reload must not look like a failed import.
      await onImported().catch((error) => {
        if (error instanceof ApiError && error.status === 401) return onError(error);
        setMessage({ text: `${summary} Refresh the page to see them.`, failed: false });
      });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card import">
      <h2>Import from CSV</h2>
      <p>
        Columns: name, email, company, role. Up to 500 contacts.{" "}
        <a href="/sample-contacts.csv" download>Download a sample</a>
      </p>
      <input ref={input} type="file" accept=".csv,text/csv" onChange={choose} disabled={busy} aria-label="CSV file" />
      {/* Always mounted, so screen readers announce changes to it. */}
      <p className={!busy && message?.failed ? "error" : ""} role="status">
        {busy
          ? "Working…"
          : pending
            ? `${ready} ready to import, ${pending.preview.rows.length - ready} will be skipped. Nothing is saved yet.`
            : message?.text}
      </p>

      {pending && (
        <>
          {pending.preview.ignoredColumns.length > 0 && (
            <p>Ignored columns: {pending.preview.ignoredColumns.join(", ")}</p>
          )}
          <div className="table" tabIndex={0} role="region" aria-label="Import preview">
            <table>
              <thead>
                <tr><th>Row</th><th>Status</th><th>Name</th><th>Email</th><th>Company</th><th>Role</th></tr>
              </thead>
              <tbody>
                {pending.preview.rows.map((row) => (
                  <tr key={row.row}>
                    <td>{row.row}</td>
                    <td className={row.status === "ready" ? "" : "error"}>
                      {labels[row.status]}
                      {row.errors.map((error) => <small key={error}>{error}</small>)}
                    </td>
                    <td>{row.name}</td>
                    <td>{row.email}</td>
                    <td>{row.company}</td>
                    <td>{row.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <button onClick={confirm} disabled={busy || ready === 0}>
              Import {ready} {ready === 1 ? "contact" : "contacts"}
            </button>
            <button className="link" onClick={() => { reset(); input.current?.focus(); }} disabled={busy}>Cancel</button>
          </div>
        </>
      )}
    </section>
  );
}
