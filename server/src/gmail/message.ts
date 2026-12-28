/** Builds the RFC 2822 message Gmail expects. Nothing user-written can add a header. */

// One plain ASCII address. No display names, lists, spaces or line breaks.
const address = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
// Domains that can never receive mail, such as the sample contacts.
const reserved = /(\.(example|test|invalid|localhost)|[@.]example\.(com|net|org))$/i;

export function recipientProblem(email: string, simulated = false): string | null {
  if (!address.test(email)) return "This recipient address cannot be used for real email.";
  // The demo only accepts addresses that could never receive mail.
  if (simulated) return reserved.test(email) ? null : "Demo mode only accepts fictional addresses, such as name@company.example.";
  if (reserved.test(email)) return "This is a fictional sample address. Use simulated send for it.";
  return null;
}

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

/** RFC 2047: keeps non-ASCII subjects intact and newlines out of the headers. */
function encodeHeader(text: string): string {
  const chunks = [""];
  for (const char of text.replace(/[\r\n]+/g, " ")) {
    if (Buffer.byteLength(chunks.at(-1) + char) > 39) chunks.push("");
    chunks[chunks.length - 1] += char;
  }
  return chunks.map((chunk) => `=?UTF-8?B?${base64(chunk)}?=`).join("\r\n ");
}

export type Mail = { from: string; to: string; subject: string; body: string; messageId: string; inReplyTo?: string | null };

export function buildRawMessage({ from, to, subject, body, messageId, inReplyTo }: Mail): string {
  if (!address.test(from) || !address.test(to)) throw new Error("Invalid address");
  const content = base64(body.replace(/\r\n?|\n/g, "\r\n")).replace(/.{76}/g, "$&\r\n");
  const message = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Message-ID: ${messageId}`,
    // Keeps a follow-up in the same conversation. Anything odd is left out.
    ...(inReplyTo && /^<[^<>\s]{1,250}>$/.test(inReplyTo) ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    content,
  ].join("\r\n");
  return Buffer.from(message).toString("base64url");
}
