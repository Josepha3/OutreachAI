import type { Message } from "./gmail-read.js";

/** Decides what a message in a tracked thread is. Everything in a header is untrusted text. */

export type Incoming = { kind: "reply" | "auto" | "bounce"; fromEmail: string; fromName: string };

const header = (message: Message, name: string) =>
  message.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

// Control and direction-changing characters could disguise who wrote.
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();

export function sender(message: Message) {
  const from = clean(header(message, "From")).slice(0, 500);
  const angled = /^(.*)<([^<>]*)>\s*$/.exec(from);
  const email = (angled ? angled[2]! : from).trim().toLowerCase().slice(0, 320);
  const name = angled ? angled[1]!.trim().replace(/^"|"$/g, "").slice(0, 100) : "";
  return { email, name };
}

export const rfcMessageId = (message: Message) => {
  const id = header(message, "Message-ID").trim();
  return /^<[^<>\s]{1,250}>$/.test(id) ? id : null;
};

/** The user's own mail: sent or drafted in this account. */
export const isOwn = (message: Message, account: string) =>
  Boolean(message.labelIds?.some((l) => l === "SENT" || l === "DRAFT")) || sender(message).email === account.toLowerCase();

export function classify(message: Message, account: string): Incoming | null {
  if (isOwn(message, account)) return null;
  const { email, name } = sender(message);
  const who = { fromEmail: email || "unknown", fromName: name };
  if (/^(mailer-daemon|postmaster)@/.test(email)) {
    // "Delayed" notices are temporary: Gmail keeps trying.
    return { kind: /delay/i.test(header(message, "Subject")) ? "auto" : "bounce", ...who };
  }
  const submitted = header(message, "Auto-Submitted").trim().toLowerCase();
  const automatic =
    (submitted !== "" && submitted !== "no") ||
    /^(auto_reply|bulk|junk)$/i.test(header(message, "Precedence").trim()) ||
    header(message, "X-Autoreply") !== "" ||
    header(message, "X-Autorespond") !== "";
  return { kind: automatic ? "auto" : "reply", ...who };
}
