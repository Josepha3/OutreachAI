import { type FormEvent, useEffect, useState } from "react";
import { addContact, type Contact, listContacts, type NewContact, removeContact } from "./api";

const empty: NewContact = { name: "", email: "", company: "", role: "" };
const fields = [
  { key: "name", label: "Name", type: "text", required: true },
  { key: "email", label: "Email", type: "email", required: true },
  { key: "company", label: "Company", type: "text", required: false },
  { key: "role", label: "Role", type: "text", required: false },
] as const;

export default function App() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [form, setForm] = useState(empty);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const show = (err: unknown) => setError(err instanceof Error ? err.message : "Unexpected error");

  useEffect(() => {
    listContacts().then(setContacts).catch(show).finally(() => setLoading(false));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const created = await addContact(form);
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
      await removeContact(contact.id);
      setContacts((current) => current.filter((c) => c.id !== contact.id));
    } catch (err) {
      show(err);
    }
  }

  return (
    <main>
      <header>
        <h1>OutreachAI</h1>
        <p>Your professional contacts</p>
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
