import { createApp } from "./app.js";
import { createPool } from "./db/pool.js";

const pool = createPool(process.env.DATABASE_URL);
pool.on("error", (err) => console.error("Idle database connection failed:", err.message));

const port = Number(process.env.PORT ?? 4000);
// Loopback only: there is no login yet, so the API must not be reachable from the network.
createApp(pool).listen(port, "127.0.0.1", (error) => {
  if (error) throw error;
  console.log(`API listening on http://127.0.0.1:${port}`);
});
