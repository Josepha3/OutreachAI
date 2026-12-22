import pg from "pg";

export function createPool(connectionString: string | undefined): pg.Pool {
  if (!connectionString) {
    throw new Error("Database URL is missing. Copy .env.example to .env.");
  }
  return new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
}
