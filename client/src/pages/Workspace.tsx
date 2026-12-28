import { lazy, Suspense, useEffect, useState } from "react";
import { ApiError, type AppConfig, logout, type User } from "../api";
import { drafts, unsavedEmails, unsavedPicks } from "../drafts";
import ContactsPage from "./ContactsPage";
import DraftsPage from "./DraftsPage";
import RankingPage from "./RankingPage";
import ResumePage from "./ResumePage";
import TrackingPage from "./TrackingPage";

// The charting library is large, so it loads only when needed.
const DashboardPage = lazy(() => import("./DashboardPage"));

const views = {
  dashboard: { name: "Dashboard", about: "How your outreach is going." },
  contacts: { name: "Contacts", about: "The people you may write to." },
  resume: { name: "Resume", about: "The facts your emails are allowed to use." },
  ranking: { name: "Ranking", about: "Who is worth writing to first, and why." },
  drafts: { name: "Drafts", about: "Write, review, approve and send." },
  tracking: { name: "Tracking", about: "Replies and follow-ups." },
} as const;
type View = keyof typeof views;

type Props = { user: User; config: AppConfig; onSignedOut: () => void };

// Where the server sends the browser back after Google's consent screen.
const gmailMessages: Record<string, string> = {
  connected: "Gmail connected.",
  cancelled: "Gmail was not connected: you cancelled.",
  no_permission: "Gmail was not connected: permission to send was not granted. Try again and leave it ticked.",
  expired: "That sign-in attempt expired. Start again, using the same browser and address (localhost).",
  failed: "Gmail could not be connected. Try again, and check the setup guide.",
};
const gmailResult = () => gmailMessages[new URLSearchParams(window.location.search).get("gmail") ?? ""] ?? "";

export default function Workspace({ user, config, onSignedOut }: Props) {
  const [gmailNotice] = useState(gmailResult);
  const [view, setView] = useState<View>(gmailNotice ? "drafts" : "dashboard");
  useEffect(() => {
    if (window.location.search.includes("gmail=")) window.history.replaceState(null, "", window.location.pathname);
  }, []);
  useEffect(() => {
    document.title = `${views[view].name} · OutreachAI`;
  }, [view]);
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
    <div className="shell">
      <a className="skip" href="#content">Skip to content</a>
      <header className="sidebar">
        <p className="brand">OutreachAI</p>
        <nav aria-label="Sections">
          {(Object.keys(views) as View[]).map((key) => (
            <button key={key} aria-current={view === key ? "page" : undefined} onClick={() => { setView(key); window.scrollTo(0, 0); }}>
              {views[key].name}
            </button>
          ))}
        </nav>
        <div className="account">
          <small>{user.email}</small>
          <button className="link" onClick={signOut}>Log out</button>
        </div>
      </header>

      <main id="content">
        <div>
          <h1>{views[view].name}</h1>
          <p className="hint">{views[view].about}</p>
        </div>
        {error && <p className="error" role="alert">{error}</p>}

        {/* All stay mounted, so switching tabs never loses an unsaved draft. */}
        <div className="stack" hidden={view !== "dashboard"}>
          <Suspense fallback={<p role="status">Loading your dashboard…</p>}>
            <DashboardPage user={user} onSignedOut={onSignedOut} active={view === "dashboard"} onNavigate={setView} />
          </Suspense>
        </div>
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
          <TrackingPage user={user} demo={config.demo} onSignedOut={onSignedOut} active={view === "tracking"} onOpenDrafts={() => setView("drafts")} />
        </div>
      </main>
    </div>
  );
}
