export type User = { id: number; email: string };
export type Contact = { id: number; name: string; email: string; company: string; role: string };
export type NewContact = Omit<Contact, "id">;
export type Credentials = { email: string; password: string };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// The session cookie is sent automatically; scripts never see it.
async function request<T>(path: string, method = "GET", body?: unknown, asUser?: number): Promise<T> {
  const isFile = body instanceof Blob;
  const res = await fetch(path, {
    method,
    headers: {
      "Content-Type": isFile ? "text/csv" : "application/json",
      "X-OutreachAI-CSRF": "1",
      ...(asUser === undefined ? {} : { "X-OutreachAI-User": String(asUser) }),
    },
    body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
  });
  // Another tab switched accounts: start over with the right one.
  if (res.status === 412) window.location.reload();
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(data?.error ?? "Cannot reach the server", res.status);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const currentUser = () => request<User>("/api/auth/me");
export const register = (details: Credentials) => request<User>("/api/auth/register", "POST", details);
export const login = (details: Credentials) => request<User>("/api/auth/login", "POST", details);
export const logout = () => request<void>("/api/auth/logout", "POST");

// Contact calls name the user on screen, so a stale tab cannot write to another account.
export const listContacts = (userId: number) => request<Contact[]>("/api/contacts", "GET", undefined, userId);
export const addContact = (userId: number, contact: NewContact) =>
  request<Contact>("/api/contacts", "POST", contact, userId);
export const removeContact = (userId: number, id: number) =>
  request<void>(`/api/contacts/${id}`, "DELETE", undefined, userId);

export type ImportRow = NewContact & {
  row: number;
  status: "ready" | "invalid" | "duplicate_in_file" | "already_exists";
  errors: string[];
};
export type ImportPreview = { rows: ImportRow[]; ignoredColumns: string[] };

export const previewImport = (userId: number, file: Blob) =>
  request<ImportPreview>("/api/contacts/import/preview", "POST", file, userId);
export const importContacts = (userId: number, file: Blob) =>
  request<{ imported: number; skipped: number }>("/api/contacts/import", "POST", file, userId);
