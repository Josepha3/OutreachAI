import { type FormEvent, useEffect, useState } from "react";
import { addContact, ApiError, type Contact, listContacts, logout, type NewContact, removeContact, type User } from "../api";
import ImportContacts from "../components/ImportContacts";

const empty: NewContact = { name: "", email: "", company: "", role: "" };
const fields = [
  { key: "name", label: "Name", type: "text", required: true },
  { key: "email", label: "Email", type: "email", required: true },
  { key: "company", label: "Company", type: "text", required: false },
  { key: "role", label: "Role", type: "text", required: false },
] as const;

type Props = { user: User; onSignedOut: () => void };

export default function ContactsPage({ user, onSignedOut }: Props) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [form, setForm] = useState(empty);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const show = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onSignedOut(); // session expired
    setError(err instanceof Error ? err.message : "Unexpected error");
  };

  useEffect(() => {
    listContacts(user.id).then(setContacts).catch(show).finally(() => setLoading(false));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const created = await addContact(user.id, form);
      setContacts((current) => [created, ...current]);
      setForm(empty);
    } catch (err) {
      show(err);
    } finally {
      setSaving(false);
    }
  }

  async function remove(contact: Contact) {
    if (!window.confirm(`Delete ${contact.name}?`)) return;
    setError("");
    try {
      await removeContact(user.id, contact.id);
      setContacts((current) => current.filter((c) => c.id !== contact.id));
    } catch (err) {
      show(err);
    }
  }

  async function signOut() {
    try {
      await logout();
      onSignedOut();
    } catch (err) {
      show(err); // stay signed in if the server never ended the session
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

      <form className="card" onSubmit={submit}>
        {fields.map((field) => (
          <label key={field.key}>
            {field.label}
            <input
              type={field.type}
              required={field.required}
              maxLength={field.key === "email" ? 254 : 100}
              value={form[field.key]}
              onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
            />
          </label>
        ))}
        <button type="submit" disabled={saving}>{saving ? "Saving…" : "Add contact"}</button>
      </form>

      {error && <p className="error" role="alert">{error}</p>}

      <ImportContacts
        userId={user.id}
        onError={show}
        onImported={async () => setContacts(await listContacts(user.id))}
      />

      <section className="card">
        <h2>Contacts ({contacts.length})</h2>
        {loading ? (
          <p>Loading…</p>
        ) : contacts.length === 0 ? (
          <p>No contacts yet. Add one above.</p>
        ) : (
          <ul>
            {contacts.map((c) => (
              <li key={c.id}>
                <div>
                  <strong>{c.name}</strong>
                  <span>{[c.role, c.company].filter(Boolean).join(" · ")}</span>
                  <span>{c.email}</span>
                </div>
                <button className="ghost" onClick={() => remove(c)} aria-label={`Delete ${c.name}`}>Delete</button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
