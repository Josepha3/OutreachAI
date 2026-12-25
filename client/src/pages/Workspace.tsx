import { useState } from "react";
import { ApiError, logout, type User } from "../api";
import { drafts, unsavedEmails, unsavedPicks } from "../drafts";
import ContactsPage from "./ContactsPage";
import DraftsPage from "./DraftsPage";
import RankingPage from "./RankingPage";
import ResumePage from "./ResumePage";

const views = { contacts: "Contacts", resume: "Resume", ranking: "Ranking", drafts: "Drafts" } as const;
type View = keyof typeof views;

type Props = { user: User; onSignedOut: () => void };

export default function Workspace({ user, onSignedOut }: Props) {
  const [view, setView] = useState<View>("contacts");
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
        <DraftsPage user={user} onSignedOut={onSignedOut} active={view === "drafts"} />
      </div>
    </main>
  );
}
