import { type FormEvent, useState } from "react";
import { login, register, type User } from "../api";

type Props = { initialError: string; demo: boolean; onSignedIn: (user: User) => void };

export default function AuthPage({ initialError, demo, onSignedIn }: Props) {
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onSignedIn(await (creating ? register : login)({ email, password }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected error");
      setBusy(false);
    }
  }

  async function openDemo() {
    setBusy(true);
    setError("");
    try {
      // The public demo login: it only exists in the demo database.
      onSignedIn(await login({ email: "demo@outreachai.example", password: "demo-outreachai-password" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected error");
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <header>
        <h1>OutreachAI</h1>
        <p className="hint">Personal, human-approved outreach, drafted on your own computer.</p>
        <h2>{creating ? "Create your account" : "Log in to your account"}</h2>
      </header>
      {demo && <button type="button" disabled={busy} onClick={openDemo}>Explore the demo</button>}

      <form className="card" onSubmit={submit}>
        <label>
          Email
          <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input
            type="password"
            required
            minLength={creating ? 15 : undefined}
            maxLength={128}
            autoComplete={creating ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {creating && <small>At least 15 characters. A few random words work well.</small>}
        </label>
        <button type="submit" disabled={busy}>
          {busy ? "Please wait…" : creating ? "Create account" : "Log in"}
        </button>
      </form>

      {error && <p className="error" role="alert">{error}</p>}

      <button className="link" onClick={() => { setCreating(!creating); setError(""); }}>
        {creating ? "Already have an account? Log in" : "New here? Create an account"}
      </button>
    </main>
  );
}
