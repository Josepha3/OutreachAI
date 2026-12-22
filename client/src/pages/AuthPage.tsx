import { type FormEvent, useState } from "react";
import { login, register, type User } from "../api";

type Props = { initialError: string; onSignedIn: (user: User) => void };

export default function AuthPage({ initialError, onSignedIn }: Props) {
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

  return (
    <main className="narrow">
      <header>
        <h1>OutreachAI</h1>
        <p>{creating ? "Create your account" : "Log in to your account"}</p>
      </header>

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
