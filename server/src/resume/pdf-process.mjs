// Runs in its own process. Decompressed PDF data lives outside the JavaScript heap, so
// heap limits cannot bound it: this thread watches total memory while a worker parses.
import { Worker } from "node:worker_threads";

process.once("message", ({ maxRssMb, ...job }) => {
  const done = (result) => process.send(result, () => process.exit(0));
  const worker = new Worker(new URL("./pdf-worker.mjs", import.meta.url), {
    workerData: job,
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  const watch = setInterval(() => {
    if (process.memoryUsage.rss() <= maxRssMb * 1024 * 1024) return;
    clearInterval(watch);
    done({ error: "too_complex" });
  }, 10);
  worker.once("message", done);
  worker.once("error", () => done({ error: "unreadable" }));
  worker.once("exit", (code) => code !== 0 && done({ error: "unreadable" }));
});

// Never outlive the server.
process.once("disconnect", () => process.exit(0));
