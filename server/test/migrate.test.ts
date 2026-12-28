import { readFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/repository.js";
import { listContacts } from "../src/contacts/repository.js";
import { claimContacts } from "../src/db/claim-contacts.js";
import { migrate } from "../src/db/migrate.js";
import { createTestPool } from "./helpers.js";

const pool = createTestPool();
afterAll(() => pool.end());

describe("upgrading a Phase 1 database", () => {
  it("keeps existing contacts and lets one account claim them", async () => {
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    await pool.query(await readFile(new URL("../src/db/migrations/001_contacts.sql", import.meta.url), "utf8"));
    await pool.query("INSERT INTO contacts (name, email) VALUES ('Old Friend', 'old@acme.example')");

    expect(await migrate(pool)).toEqual(["001_contacts.sql", "002_accounts.sql", "003_resumes.sql", "004_ranking.sql", "005_drafts.sql", "006_gmail.sql", "007_tracking.sql", "008_sync_failures.sql"]);
    expect(await migrate(pool)).toEqual([]);

    const user = (await createUser(pool, "me@test.example", "unused"))!;
    expect(await listContacts(pool, user.id)).toEqual([]);
    expect(await claimContacts(pool, user.id)).toBe(1);
    expect((await listContacts(pool, user.id))[0]?.name).toBe("Old Friend");
    expect(await claimContacts(pool, user.id)).toBe(0);
  });
});
