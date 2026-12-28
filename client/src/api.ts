export type User = { id: number; email: string };
export type Contact = { id: number; name: string; email: string; company: string; role: string };
export type NewContact = Omit<Contact, "id">;
export type Credentials = { email: string; password: string };

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly repeat = false) {
    super(message);
  }
}

// The session cookie is sent automatically; scripts never see it.
async function request<T>(path: string, method = "GET", body?: unknown, asUser?: number, signal?: AbortSignal): Promise<T> {
  const isFile = body instanceof Blob;
  const fileType = isFile && body.type ? body.type : "text/csv";
  const res = await fetch(path, {
    method,
    signal,
    headers: {
      "Content-Type": isFile ? fileType : "application/json",
      "X-OutreachAI-CSRF": "1",
      ...(asUser === undefined ? {} : { "X-OutreachAI-User": String(asUser) }),
    },
    body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
  });
  // Another tab switched accounts: start over with the right one.
  if (res.status === 412) window.location.reload();
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(data?.error ?? "Cannot reach the server", res.status, data?.repeat === true);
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

export type Education = { school: string; degree: string; field: string; dates: string };
export type Experience = { title: string; organization: string; dates: string; highlights: string[] };
export type Project = { name: string; description: string; technologies: string[] };
export type Profile = {
  version: 1;
  technicalSkills: string[];
  programmingLanguages: string[];
  frameworks: string[];
  interests: string[];
  education: Education[];
  experience: Experience[];
  projects: Project[];
};
export type Resume = { filename: string; profile: Profile };

export const getResume = (userId: number) => request<{ resume: Resume | null }>("/api/resume", "GET", undefined, userId);
export const analyzeResume = (userId: number, file: Blob) =>
  request<{ profile: Profile; removed: string[] }>("/api/resume/analyze", "POST", file, userId);
export const saveResume = (userId: number, resume: Resume) =>
  request<{ resume: Resume }>("/api/resume", "PUT", resume, userId);
export const deleteResume = (userId: number) => request<void>("/api/resume", "DELETE", undefined, userId);

export type Factor = {
  factor: "role" | "similarity" | "skills" | "company";
  status: "match" | "partial" | "mismatch" | "unknown";
  reason: string;
};
export type Ranked = Contact & { score: number | null; families: string[]; factors: Factor[] };
export type Ranking = { results: Ranked[]; intent: string[]; semantic: boolean; warnings: string[]; truncated: boolean };

export const getRankingState = (userId: number) =>
  request<{ goal: string; selected: number[] }>("/api/ranking", "GET", undefined, userId);
export const rankContacts = (userId: number, goal: string) =>
  request<Ranking>("/api/ranking", "POST", { goal }, userId);
export const saveSelection = (userId: number, contactIds: number[]) =>
  request<{ selected: number[] }>("/api/ranking/selection", "PUT", { contactIds }, userId);

export type Purpose = "internship" | "networking" | "referral";
export type Draft = {
  id: number;
  contactId: number | null;
  recipientName: string;
  recipientEmail: string;
  purpose: Purpose;
  subject: string;
  body: string;
  status: "draft" | "approved" | "rejected" | "sending" | "sent";
  version: number;
  followUpOf: number | null;
};
export type SentMessage = { id: number; recipientName: string; recipientEmail: string; subject: string; body: string; sentAt: string };
export type DraftState = {
  drafts: Draft[];
  sent: SentMessage[];
  senderName: string;
  selected: { id: number; name: string; role: string; company: string }[];
  goal: string;
  hasResume: boolean;
};

export const getDrafts = (userId: number) => request<DraftState>("/api/drafts", "GET", undefined, userId);
export const saveSenderName = (userId: number, name: string) =>
  request<{ senderName: string }>("/api/drafts/sender", "PUT", { name }, userId);
export const generateDraft = (userId: number, contactId: number, purpose: Purpose, signal: AbortSignal) =>
  request<{ draft: Draft; skipped?: boolean }>("/api/drafts/generate", "POST", { contactId, purpose }, userId, signal);
export const regenerateDraft = (userId: number, draft: Draft, signal: AbortSignal) =>
  request<{ draft: Draft }>(`/api/drafts/${draft.id}/regenerate`, "POST", { version: draft.version }, userId, signal);
export const editDraft = (userId: number, id: number, edit: { version: number; subject: string; body: string }) =>
  request<{ draft: Draft }>(`/api/drafts/${id}`, "PUT", edit, userId);
export const draftAction = (userId: number, draft: Draft, action: "approve" | "reject" | "send") =>
  request<{ draft: Draft }>(`/api/drafts/${draft.id}/${action}`, "POST", { version: draft.version }, userId);
export const deleteDraft = (userId: number, draft: Draft) =>
  request<unknown>(`/api/drafts/${draft.id}?version=${draft.version}`, "DELETE", undefined, userId);

export type GmailSend = {
  id: number;
  draftId: number | null;
  senderEmail: string;
  recipientName: string;
  recipientEmail: string;
  subject: string;
  body: string;
  messageId: string;
  status: "pending" | "sending" | "sent" | "failed" | "uncertain";
  gmailMessageId: string | null;
  error: string | null;
  resolvedByUser: boolean;
  createdAt: string;
};
export type GmailState = {
  configured: boolean;
  account: { email: string; needsReconnect: boolean; canTrack: boolean } | null;
  sends: GmailSend[];
  usedToday: number;
  dailyLimit: number;
};

export const getGmail = (userId: number) => request<GmailState>("/api/gmail", "GET", undefined, userId);
export const connectGmail = (userId: number, tracking: boolean) =>
  request<{ url: string }>("/api/gmail/connect", "POST", { tracking }, userId);
export const disconnectGmail = (userId: number) =>
  request<{ revoked: boolean }>("/api/gmail", "DELETE", undefined, userId);
export const sendWithGmail = (userId: number, draft: Draft, sender: string, repeat: boolean) =>
  request<{ send: GmailSend }>(
    `/api/gmail/send/${draft.id}`,
    "POST",
    { version: draft.version, sender, recipient: draft.recipientEmail, repeat },
    userId,
  );
export const resolveSend = (userId: number, sendId: number, wasSent: boolean) =>
  request<unknown>(`/api/gmail/sends/${sendId}/resolve`, "POST", { wasSent }, userId);

export type TrackingStatus =
  | "uncertain" | "closed" | "replied" | "bounced" | "follow_up_drafted" | "follow_up_due" | "awaiting_reply";
export type Conversation = {
  id: number;
  recipientName: string;
  recipientEmail: string;
  threadId: string | null;
  company: string;
  subject: string;
  status: TrackingStatus;
  sentAt: string | null;
  lastReplyAt: string | null;
  dueAt: string | null;
  checkedAt: string | null;
  dismissedAt: string | null;
  unavailable: boolean;
  replyCount: number;
  autoCount: number;
  followUpsSent: number;
};
export type TrackingState = {
  configured: boolean;
  account: { email: string; active: boolean; canTrack: boolean } | null;
  sync: { lastSyncAt: string | null; status: "ok" | "partial" | "failed" | null; error: string | null };
  intervalDays: number;
  simulatedCount: number;
  conversations: Conversation[];
};
export type ConversationDetail = {
  emails: { id: number; subject: string; body: string; status: string; at: string }[];
  replies: { id: number; fromEmail: string; fromName: string; kind: "reply" | "auto" | "bounce"; at: string }[];
};
export type SyncResult = { status: "ok" | "partial" | "failed"; checked: number; newReplies: number; remaining: number; error: string | null };
export type ConversationAction = "close" | "reopen" | "dismiss" | "restore" | "postpone";

export const getTracking = (userId: number) => request<TrackingState>("/api/tracking", "GET", undefined, userId);
export const syncReplies = (userId: number) => request<SyncResult>("/api/tracking/sync", "POST", undefined, userId);
export const saveInterval = (userId: number, intervalDays: number) =>
  request<unknown>("/api/tracking/settings", "PUT", { intervalDays }, userId);
export const getConversation = (userId: number, id: number) =>
  request<ConversationDetail>(`/api/tracking/${id}`, "GET", undefined, userId);
export const conversationAction = (userId: number, id: number, action: ConversationAction, days?: number) =>
  request<unknown>(`/api/tracking/${id}/action`, "POST", { action, days }, userId);
export const draftFollowUp = (userId: number, id: number) =>
  request<{ draftId: number; skipped?: boolean }>(`/api/tracking/${id}/follow-up`, "POST", undefined, userId);

export type AppConfig = { demo: boolean; sampleAi: boolean };
export const getConfig = () => request<AppConfig>("/api/config");
export const simulateReply = (userId: number, conversationId: number) =>
  request<void>("/api/demo/reply", "POST", { conversationId }, userId);

export type Analytics = {
  summary: {
    totalContacts: number;
    contacted: number;
    tracked: number;
    replied: number;
    bounced: number;
    followedUp: number;
    repliedAfterFollowUp: number;
    emailsSent: number;
    followUpsSent: number;
    repliesReceived: number;
    awaitingReply: number;
    uncertain: number;
    simulated: number;
  };
  bucket: "day" | "week" | "month";
  activity: { date: string; emails: number; followUps: number; replies: number }[];
  statuses: { status: TrackingStatus; count: number }[];
  funnel: { contacts: number; drafted: number; emailed: number; replied: number };
  stages: { followUps: number; conversations: number; replied: number }[];
  companies: { company: string; tracked: number; replied: number }[];
};

export const getAnalytics = (userId: number, range: { from?: string; to?: string; tz: string }, signal?: AbortSignal) =>
  request<Analytics>(`/api/analytics?${new URLSearchParams(range as Record<string, string>)}`, "GET", undefined, userId, signal);
