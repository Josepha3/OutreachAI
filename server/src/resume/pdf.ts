import { fork } from "node:child_process";

export const MAX_PDF_BYTES = 2 * 1024 * 1024;
export const MAX_PAGES = 5;
export const MAX_CHARS = 20_000;
const MIN_CHARS = 200;
const TIMEOUT_MS = 15_000;
const MAX_RSS_MB = 512;

export type PdfLimits = { timeoutMs?: number; maxRssMb?: number };

/** A problem with the uploaded file, safe to show to the user. */
export class PdfError extends Error {}

const messages: Record<string, string> = {
  password: "This PDF is password protected. Upload an unprotected copy.",
  too_many_pages: `A resume can have at most ${MAX_PAGES} pages.`,
  unreadable: "The PDF could not be read. It may be damaged.",
  too_complex: "That PDF needs too much memory to read. Export it again as a simpler PDF.",
};

/** Parses in a separate process with memory and time limits, so a hostile file cannot take down the server. */
function parseInProcess(file: Buffer, limits: PdfLimits): Promise<{ text?: string; error?: string }> {
  return new Promise((resolve) => {
    const child = fork(new URL("./pdf-process.mjs", import.meta.url), [], {
      env: {}, // the parser gets no database password or other settings
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const finish = (result: { text?: string; error?: string }) => {
      clearTimeout(timer);
      resolve(result);
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => finish({ error: "unreadable" }), limits.timeoutMs ?? TIMEOUT_MS);
    child.once("message", (result) => finish(result as { text?: string; error?: string }));
    child.once("error", () => finish({ error: "unreadable" }));
    child.once("exit", () => finish({ error: "unreadable" }));
    const job = { data: new Uint8Array(file), maxPages: MAX_PAGES, maxChars: MAX_CHARS };
    child.send({ ...job, maxRssMb: limits.maxRssMb ?? MAX_RSS_MB }, (error) => error && finish({ error: "unreadable" }));
  });
}

export async function extractText(file: Buffer, limits: PdfLimits = {}): Promise<string> {
  // Check the content itself: the file name and Content-Type are chosen by the sender.
  if (!file.subarray(0, 1024).includes("%PDF-")) throw new PdfError("That file is not a PDF.");

  const result = await parseInProcess(file, limits);
  if (result.error !== undefined) throw new PdfError(messages[result.error] ?? messages.unreadable);

  const text = (result.text ?? "")
    .toWellFormed()
    .normalize("NFKC") // turns ligatures such as "ﬁ" back into letters
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (text.length > MAX_CHARS) throw new PdfError("The resume has too much text. Upload a shorter version.");
  if (text.length < MIN_CHARS) {
    throw new PdfError("Almost no text was found. Scanned or image-only PDFs are not supported.");
  }
  return text;
}
