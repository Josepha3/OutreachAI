import { AiError, localOllamaUrl } from "./ollama.js";

/** Turns texts into vectors. Tests supply a fake. */
export type Embedder = { model: string; embed: (texts: string[], signal?: AbortSignal) => Promise<number[][]> };

type Options = { url?: string; model?: string; timeoutMs?: number; retryDelayMs?: number };

export function createOllamaEmbedder(options: Options = {}): Embedder {
  const model = options.model ?? (process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text");
  const url = localOllamaUrl(options.url ?? (process.env.OLLAMA_URL || undefined), model);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const retryDelayMs = options.retryDelayMs ?? 1000;

  async function embed(texts: string[], caller?: AbortSignal): Promise<number[][]> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
    const send = () =>
      fetch(new URL("/api/embed", url), {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ model, input: texts }),
      });

    let body: { embeddings?: unknown };
    try {
      let response = await send().catch(() => null);
      if (!response || response.status >= 500) {
        signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        response = await send();
      }
      if (response.status === 404) {
        throw new AiError(`The embedding model "${model}" is not installed. Run: ollama pull ${model}`, 503);
      }
      if (!response.ok) throw new AiError("The embedding model reported an error.", 502);
      body = (await response.json()) as { embeddings?: unknown };
    } catch (error) {
      if (error instanceof AiError) throw error;
      if (timeout.aborted) throw new AiError("The embedding model took too long.", 504);
      if (error instanceof SyntaxError) throw new AiError("The embedding model sent an unexpected reply.", 502);
      throw new AiError("Ollama is not reachable.", 503);
    }
    return checkVectors(body.embeddings, texts.length);
  }

  return { model, embed };
}

/** One finite, non-zero vector per input, all the same size. */
export function checkVectors(value: unknown, count: number): number[][] {
  const valid =
    Array.isArray(value) &&
    value.length === count &&
    value.every(
      (v) =>
        Array.isArray(v) &&
        v.length > 0 &&
        v.length <= 8192 &&
        v.length === (value[0] as unknown[]).length &&
        v.every(Number.isFinite) &&
        v.some((n) => n !== 0),
    );
  if (!valid) throw new AiError("The embedding model sent an unexpected reply.", 502);
  return value as number[][];
}
