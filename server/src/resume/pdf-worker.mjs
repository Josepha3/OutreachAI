// Plain JavaScript so a worker thread can load it directly. Parses one untrusted PDF.
import { parentPort, workerData } from "node:worker_threads";
import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";

const { data, maxPages, maxChars } = workerData;

try {
  const task = getDocument({
    data,
    verbosity: VerbosityLevel.ERRORS,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
  });
  const document = await task.promise;
  if (document.numPages > maxPages) {
    parentPort.postMessage({ error: "too_many_pages" });
  } else {
    let text = "";
    for (let number = 1; number <= document.numPages && text.length <= maxChars; number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : "");
        if (text.length > maxChars) break;
      }
      text += "\n";
    }
    parentPort.postMessage({ text });
  }
  await task.destroy();
} catch (error) {
  parentPort.postMessage({ error: error?.name === "PasswordException" ? "password" : "unreadable" });
}
