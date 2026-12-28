import type { Fetch } from "../gmail/google.js";

/** Read-only Gmail calls. With the gmail.metadata scope Google returns headers, never bodies. */

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
export const HEADERS = ["From", "Subject", "Message-ID", "Auto-Submitted", "Precedence", "X-Autoreply", "X-Autorespond"];

export type ReadProblem = "rate" | "auth" | "permission" | "missing" | "temporary" | "other";

const messages: Record<ReadProblem, string> = {
  rate: "Gmail's rate limit was reached. The rest will be checked next time.",
  auth: "Gmail rejected the sign-in. Try again, or reconnect Gmail.",
  permission: "Reply tracking permission is missing. Enable it again.",
  missing: "Gmail no longer has that item.",
  temporary: "Gmail is temporarily unavailable. Try again later.",
  other: "Gmail refused the request.",
};

export class ReadError extends Error {
  constructor(readonly problem: ReadProblem) {
    super(messages[problem]);
  }
}

export type Message = {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: { headers?: { name: string; value: string }[] };
};
export type Thread = { id: string; messages?: Message[] };
export type History = {
  history?: { messagesAdded?: { message?: { threadId?: string } }[] }[];
  historyId?: string;
  nextPageToken?: string;
};

async function get<T>(fetcher: Fetch, token: string, path: string, params: [string, string][] = []): Promise<T> {
  const query = new URLSearchParams(params).toString();
  let res: Response;
  try {
    res = await fetcher(`${BASE}${path}${query ? `?${query}` : ""}`, {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) return (await res.json()) as T;
  } catch {
    throw new ReadError("temporary");
  }
  // Only the machine-readable reason is looked at; the body is never logged.
  const reason = await res.text().catch(() => "");
  if (res.status === 429 || (res.status === 403 && /rateLimit|dailyLimit/i.test(reason))) throw new ReadError("rate");
  if (res.status === 403) throw new ReadError("permission");
  if (res.status === 401) throw new ReadError("auth");
  if (res.status === 404) throw new ReadError("missing");
  throw new ReadError(res.status >= 500 ? "temporary" : "other");
}

const metadata: [string, string][] = [["format", "metadata"], ...HEADERS.map((h): [string, string] => ["metadataHeaders", h])];
const segment = encodeURIComponent;

export const getThread = (f: Fetch, token: string, id: string) => get<Thread>(f, token, `/threads/${segment(id)}`, metadata);
export const getMessage = (f: Fetch, token: string, id: string) => get<Message>(f, token, `/messages/${segment(id)}`, metadata);
export const getProfile = (f: Fetch, token: string) => get<{ historyId: string }>(f, token, "/profile");
export const listHistory = (f: Fetch, token: string, startHistoryId: string, pageToken?: string) =>
  get<History>(f, token, "/history", [
    ["startHistoryId", startHistoryId],
    ["historyTypes", "messageAdded"],
    ["maxResults", "500"],
    ...(pageToken ? ([["pageToken", pageToken]] as [string, string][]) : []),
  ]);
