import { useEffect, useState } from "react";
import { ApiError, currentUser, type User } from "./api";
import AuthPage from "./pages/AuthPage";
import ContactsPage from "./pages/ContactsPage";

export default function App() {
  // undefined: still checking. null: signed out.
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    currentUser()
      .then(setUser)
      .catch((err) => {
        if (!(err instanceof ApiError && err.status === 401)) setError("Cannot reach the server");
        setUser(null);
      });
  }, []);

  if (user === undefined) return <main><p>Loading…</p></main>;
  if (user === null) return <AuthPage initialError={error} onSignedIn={setUser} />;
  // The key discards one user's data from memory before another's is shown.
  return <ContactsPage key={user.id} user={user} onSignedOut={() => { setError(""); setUser(null); }} />;
}
