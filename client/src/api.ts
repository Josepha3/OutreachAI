export type Contact = { id: number; name: string; email: string; company: string; role: string };
export type NewContact = Omit<Contact, "id">;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? "Cannot reach the server");
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const listContacts = () => request<Contact[]>("/api/contacts");
export const addContact = (contact: NewContact) =>
  request<Contact>("/api/contacts", { method: "POST", body: JSON.stringify(contact) });
export const removeContact = (id: number) => request<void>(`/api/contacts/${id}`, { method: "DELETE" });
