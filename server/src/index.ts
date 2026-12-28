import { createOllamaEmbedder } from "./ai/embed.js";
import { createOllamaChat, ollamaConfig } from "./ai/ollama.js";
import { createApp } from "./app.js";
import { createPool } from "./db/pool.js";
import { sampleChat, sampleEmbedder } from "./demo/ai.js";
import { demoDatabaseUrl, demoGmailConfig } from "./demo/config.js";
import { createDemoGmail } from "./demo/gmail.js";
import { serverSettings } from "./env.js";

const settings = serverSettings();
const pool = createPool(settings.demo ? demoDatabaseUrl() : process.env.DATABASE_URL);
pool.on("error", (err) => console.error("Idle database connection failed:", err.message));

const chat = settings.sampleAi ? sampleChat : createOllamaChat(ollamaConfig());
const embedder = settings.sampleAi ? sampleEmbedder : createOllamaEmbedder();
const demoGmail = settings.demo ? createDemoGmail(pool) : null;
// Demo mode never looks at Google credentials, so it cannot reach a real mailbox.
const gmail = demoGmail ? { config: demoGmailConfig, fetch: demoGmail.fetch } : undefined;

const app = createApp(pool, chat, embedder, gmail, settings.demo ? "" : undefined, {
  staticDir: settings.staticDir,
  demo: demoGmail ? { gmail: demoGmail, sampleAi: settings.sampleAi } : null,
});
app.listen(settings.port, settings.host, (error) => {
  if (error) throw error;
  console.log(`API listening on http://${settings.host}:${settings.port}${settings.demo ? " (DEMO MODE: nothing is real)" : ""}`);
});
