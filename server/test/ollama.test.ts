import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createOllamaChat } from "../src/ai/ollama.js";

// A stand-in for Ollama, so the real HTTP client is tested without a model.
type Handler = (req: IncomingMessage, res: ServerResponse, call: number) => void;
let server: ReturnType<typeof createServer> | undefined;
let calls = 0;
let lastBody: any;

async function fake(handler: Handler) {
  calls = 0;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      lastBody = JSON.parse(body);
      handler(req, res, ++calls);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

const ok = (res: ServerResponse, extra: object = {}) =>
  res.end(JSON.stringify({ message: { content: '{"a":1}' }, done_reason: "stop", ...extra }));
const ask = (url: string, options = {}) =>
  createOllamaChat({ url, retryDelayMs: 1, ...options })({ system: "s", user: "u", format: { type: "object" } });

describe("Ollama client", () => {
  it("sends the model, schema and settings", async () => {
    const url = await fake((_req, res) => ok(res));
    expect(await ask(url)).toBe('{"a":1}');
    expect(lastBody).toMatchObject({ model: "qwen2.5:7b", stream: false, format: { type: "object" } });
    expect(lastBody.options).toMatchObject({ temperature: 0, num_ctx: 12288 });
  });

  it("retries a server error once", async () => {
    const url = await fake((_req, res, call) => (call === 1 ? res.writeHead(500).end() : ok(res)));
    expect(await ask(url)).toBe('{"a":1}');
    expect(calls).toBe(2);
  });

  it("explains a missing model without retrying", async () => {
    const url = await fake((_req, res) => res.writeHead(404).end());
    await expect(ask(url)).rejects.toMatchObject({ status: 503, message: expect.stringContaining("ollama pull") });
    expect(calls).toBe(1);
  });

  it("never follows a redirect", async () => {
    const url = await fake((_req, res, call) =>
      call === 1 ? res.writeHead(307, { Location: "/elsewhere" }).end() : call === 2 ? res.writeHead(307, { Location: "/elsewhere" }).end() : ok(res),
    );
    await expect(ask(url)).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(2); // the first try and one retry, never the redirect target
  });

  it("stops when the caller cancels", async () => {
    const url = await fake(() => {});
    const abort = new AbortController();
    const chat = createOllamaChat({ url });
    const pending = chat({ system: "s", user: "u", format: {}, signal: abort.signal });
    setTimeout(() => abort.abort(), 30);
    await expect(pending).rejects.toMatchObject({ status: 503 });
  });

  it("reports that Ollama is not running", async () => {
    await expect(ask("http://127.0.0.1:1")).rejects.toMatchObject({ status: 503 });
  });

  it("gives up after the time limit", async () => {
    const url = await fake(() => {});
    await expect(ask(url, { timeoutMs: 50 })).rejects.toMatchObject({ status: 504 });
  });

  it("rejects a cut-off or malformed reply", async () => {
    const cut = await fake((_req, res) => ok(res, { done_reason: "length" }));
    await expect(ask(cut)).rejects.toMatchObject({ status: 502 });
    server!.close();
    const junk = await fake((_req, res) => res.end(JSON.stringify({ nothing: true })));
    await expect(ask(junk)).rejects.toMatchObject({ status: 502 });
  });

  it("refuses to send resumes off this computer", () => {
    expect(() => createOllamaChat({ url: "http://example.com:11434" })).toThrow(/this computer/);
    expect(() => createOllamaChat({ model: "qwen3:480b-cloud" })).toThrow(/local model/);
  });
});
