import { useEffect, useState } from "react";
import { ApiError, logout, type User } from "../api";
import { drafts, unsavedEmails, unsavedPicks } from "../drafts";
import ContactsPage from "./ContactsPage";
import DraftsPage from "./DraftsPage";
import RankingPage from "./RankingPage";
import ResumePage from "./ResumePage";
import TrackingPage from "./TrackingPage";

const views = { contacts: "Contacts", resume: "Resume", ranking: "Ranking", drafts: "Drafts", tracking: "Tracking" } as const;
type View = keyof typeof views;

type Props = { user: User; onSignedOut: () => void };

// Where the server sends the browser back after Google's consent screen.
const gmailMessages: Record<string, string> = {
  connected: "Gmail connected.",
  cancelled: "Gmail was not connected: you cancelled.",
  no_permission: "Gmail was not connected: permission to send was not granted. Try again and leave it ticked.",
  expired: "That sign-in attempt expired. Start again, using the same browser and address (localhost).",
  failed: "Gmail could not be connected. Try again, and check the setup guide.",
};
const gmailResult = () => gmailMessages[new URLSearchParams(window.location.search).get("gmail") ?? ""] ?? "";

export default function Workspace({ user, onSignedOut }: Props) {
  const [gmailNotice] = useState(gmailResult);
  const [view, setView] = useState<View>(gmailNotice ? "drafts" : "contacts");
  useEffect(() => {
    if (window.location.search.includes("gmail=")) window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const [error, setError] = useState("");
  // Bumped when contacts or the resume change, so ranking can say its results are out of date.
  const [dataVersion, setDataVersion] = useState(0);
  const dataChanged = () => setDataVersion((v) => v + 1);

  async function signOut() {
    if ((drafts.has(user.id) || unsavedPicks.has(user.id) || unsavedEmails.has(user.id)) && !window.confirm("Log out and discard your unsaved changes?")) return;
    try {
      await logout();
      drafts.delete(user.id);
      unsavedPicks.delete(user.id);
      unsavedEmails.delete(user.id);
      onSignedOut();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSignedOut();
      setError(err instanceof Error ? err.message : "Unexpected error"); // the session may still be active
    }
  }

  return (
    <main>
      <header className="bar">
        <div>
          <h1>OutreachAI</h1>
          <p>Signed in as {user.email}</p>
        </div>
        <button className="link" onClick={signOut}>Log out</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}

      <nav className="tabs" aria-label="Sections">
        {(Object.keys(views) as View[]).map((key) => (
          <button key={key} aria-current={view === key ? "page" : undefined} onClick={() => setView(key)}>
            {views[key]}
          </button>
        ))}
      </nav>

      {/* All stay mounted, so switching tabs never loses an unsaved draft. */}
      <div className="stack" hidden={view !== "contacts"}>
        <ContactsPage user={user} onSignedOut={onSignedOut} onChanged={dataChanged} />
      </div>
      <div className="stack" hidden={view !== "resume"}>
        <ResumePage user={user} onSignedOut={onSignedOut} onChanged={dataChanged} />
      </div>
      <div className="stack" hidden={view !== "ranking"}>
        <RankingPage user={user} onSignedOut={onSignedOut} dataVersion={dataVersion} />
      </div>
      <div className="stack" hidden={view !== "drafts"}>
        <DraftsPage user={user} onSignedOut={onSignedOut} active={view === "drafts"} gmailNotice={gmailNotice} />
      </div>
      <div className="stack" hidden={view !== "tracking"}>
        <TrackingPage user={user} onSignedOut={onSignedOut} active={view === "tracking"} onOpenDrafts={() => setView("drafts")} />
      </div>
    </main>
  );
}
