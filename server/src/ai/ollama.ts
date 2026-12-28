export type ChatRequest = {
  system: string;
  user: string;
  format: object;
  signal?: AbortSignal;
  options?: { temperature?: number; maxTokens?: number };
};
/** Sends one prompt and returns the model's reply text. Tests supply a fake. */
export type Chat = (request: ChatRequest) => Promise<string>;

export class AiError extends Error {
  constructor(message: string, readonly status: 502 | 503 | 504) {
    super(message);
  }
}

type Options = { url?: string; model?: string; timeoutMs?: number; retryDelayMs?: number };

export function ollamaConfig(env: NodeJS.ProcessEnv = process.env): Options {
  return {
    url: env.OLLAMA_URL || undefined,
    model: env.OLLAMA_MODEL || undefined,
    timeoutMs: Number(env.OLLAMA_TIMEOUT_MS) || undefined,
  };
}

/** Resumes and contacts are personal data: refuse any setting that would send them off this machine. */
export function localOllamaUrl(value: string | undefined, model: string): URL {
  const url = new URL(value ?? "http://127.0.0.1:11434");
  if (!["127.0.0.1", "localhost", "[::1]", "host.docker.internal"].includes(url.hostname)) {
    throw new Error("OLLAMA_URL must point to this computer (127.0.0.1 or localhost)");
  }
  if (/cloud$/i.test(model)) throw new Error("The Ollama model must be a local model, not a cloud model");
  return url;
}

export function createOllamaChat(options: Options = {}): Chat {
  const model = options.model ?? "qwen2.5:7b";
  const url = localOllamaUrl(options.url, model);
  const timeoutMs = Math.min(options.timeoutMs ?? 180_000, 290_000);
  const retryDelayMs = options.retryDelayMs ?? 1000;

  async function send(request: ChatRequest, signal: AbortSignal): Promise<Response> {
    return fetch(new URL("/api/chat", url), {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        model,
        stream: false,
        format: request.format,
        keep_alive: "10m", // stays loaded between the emails of a batch
        // One context size for every task: changing it makes Ollama reload the model.
        options: {
          temperature: request.options?.temperature ?? 0,
          num_ctx: 12_288,
          num_predict: request.options?.maxTokens ?? 4000,
        },
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
      }),
    });
  }

  return async (request) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
    const unreachable = new AiError("The AI model is not reachable. Start Ollama and try again.", 503);

    try {
      // One retry, only for failures that often clear: no connection or a server error.
      let response = await send(request, signal).catch(() => null);
      if (!response || response.status >= 500) {
        signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        response = await send(request, signal);
      }
      if (response.status === 404) {
        throw new AiError(`The AI model "${model}" is not installed. Run: ollama pull ${model}`, 503);
      }
      if (!response.ok) throw new AiError("The AI model reported an error. Check Ollama and try again.", 502);

      const body = (await response.json()) as { message?: { content?: unknown }; done_reason?: string };
      if (body.done_reason === "length") throw new AiError("The AI response was cut off. Try again.", 502);
      if (typeof body.message?.content !== "string") throw new AiError("The AI model sent an unexpected reply.", 502);
      return body.message.content;
    } catch (error) {
      if (error instanceof AiError) throw error;
      if (timeout.aborted) throw new AiError("The AI model took too long. Try again once it has loaded.", 504);
      throw unreachable;
    }
  };
}
