import { useEffect, useState } from "react";
import { ApiError, type AppConfig, currentUser, getConfig, type User } from "./api";
import AuthPage from "./pages/AuthPage";
import Workspace from "./pages/Workspace";

export default function App() {
  // undefined: still checking. null: signed out.
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [config, setConfig] = useState<AppConfig>({ demo: false, sampleAi: false });
  const [error, setError] = useState("");

  useEffect(() => {
    getConfig().then(setConfig).catch(() => {});
    currentUser()
      .then(setUser)
      .catch((err) => {
        if (!(err instanceof ApiError && err.status === 401)) setError("Cannot reach the server");
        setUser(null);
      });
  }, []);

  if (user === undefined) return <main className="narrow"><p role="status">Loading…</p></main>;
  return (
    <>
      {config.demo && (
        <p className="demo-banner" role="note">
          <strong>Demo mode.</strong> All people and messages are fictional, and no email is ever sent.
          {config.sampleAi && " Text comes from templates, not an AI model."}
        </p>
      )}
      {user === null ? (
        <AuthPage initialError={error} demo={config.demo} onSignedIn={setUser} />
      ) : (
        // The key discards one user's data from memory before another's is shown.
        <Workspace key={user.id} user={user} config={config} onSignedOut={() => { setError(""); setUser(null); }} />
      )}
    </>
  );
}
