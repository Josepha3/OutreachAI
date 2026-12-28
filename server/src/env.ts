/** Fails at start-up, with a plain message, rather than on the first request that needs a value. */
export function serverSettings(env: NodeJS.ProcessEnv = process.env) {
  const port = Number(env.PORT || 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be a number from 1 to 65535");
  // Loopback only: there is no HTTPS, so the app must not be reachable from the network.
  // Inside a container it listens on the container's own network; Compose publishes it on 127.0.0.1.
  const host = env.IN_CONTAINER === "1" ? "0.0.0.0" : "127.0.0.1";
  const demo = env.DEMO_MODE === "1";
  const sampleAi = demo && env.DEMO_AI !== "ollama";
  return { port, host, demo, sampleAi, staticDir: env.STATIC_DIR || null };
}
