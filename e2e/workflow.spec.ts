import { expect, type Page, test } from "@playwright/test";

const password = "e2e-only-password";

const section = async (page: Page, name: string) => {
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
};

const kpi = (page: Page, name: string) => page.locator(".kpi").filter({ has: page.getByText(name, { exact: true }) }).locator("dd").first();

async function register(page: Page, email: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New here? Create an account" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
}

test.beforeEach(({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  page.on("pageerror", (error) => {
    throw error;
  });
});

test("a new user goes from sign-up to a tracked reply and follow-up", async ({ page }) => {
  await register(page, "e2e-workflow@outreachai.example");
  await expect(page.getByText("Nothing to measure yet")).toBeVisible();

  // Contacts: add one, refuse the duplicate, import a CSV twice.
  await section(page, "Contacts");
  const add = async () => {
    await page.getByLabel("Name", { exact: true }).fill("Rae Mercer");
    await page.getByLabel("Email", { exact: true }).fill("rae.mercer@brightpeak.example");
    await page.getByLabel("Company", { exact: true }).fill("Brightpeak");
    await page.getByLabel("Role", { exact: true }).fill("Software Engineer");
    await page.getByRole("button", { name: "Add contact" }).click();
  };
  await add();
  await expect(page.getByRole("heading", { name: "Contacts (1)" })).toBeVisible();
  await add();
  await expect(page.getByRole("alert")).toContainText(/already/i);

  const csv = page.getByLabel("CSV file");
  await csv.setInputFiles("client/public/sample-contacts.csv");
  await page.getByRole("button", { name: /^Import/ }).click();
  await expect(page.getByText("Imported 5. Skipped 0.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Contacts (6)" })).toBeVisible();
  await csv.setInputFiles("client/public/sample-contacts.csv");
  await expect(page.getByText("0 ready to import, 5 will be skipped")).toBeVisible();

  // Resume: upload, review, save.
  await section(page, "Resume");
  await page.getByLabel("Resume PDF").setInputFiles("client/public/sample-resume.pdf");
  await expect(page.getByText("Review the details below")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();

  // Ranking: set a goal, rank, pick two people.
  await section(page, "Ranking");
  await page.getByLabel("Outreach goal").fill("Find a software engineering internship on a backend team.");
  await page.getByRole("button", { name: "Rank my contacts" }).click();
  await page.getByLabel("Select Rae Mercer").check();
  await page.getByLabel("Select Lucas Ferreira").check();
  await page.getByRole("button", { name: /^Save selection/ }).click();
  await expect(page.getByRole("button", { name: /^Selection saved/ })).toBeVisible();

  // Drafts: connect the pretend Gmail, write, approve, send. Nothing sends without both steps.
  await section(page, "Drafts");
  await page.getByRole("button", { name: /connect gmail/i }).first().click();
  await expect(page.getByText("Connected as")).toBeVisible();
  await page.getByRole("button", { name: "Enable reply tracking" }).click();
  await expect(page.getByText("Reply tracking is on.")).toBeVisible();
  await page.getByLabel("Your name").fill("Jordan Avery");
  await page.getByRole("button", { name: "Save name" }).click();
  await page.getByRole("button", { name: "Generate all missing (2)" }).click();
  await expect(page.locator("article.draft")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Send with Gmail…" })).toHaveCount(0);

  for (let left = 2; left > 0; left -= 1) {
    await page.getByRole("button", { name: "Approve" }).first().click();
    await page.getByRole("button", { name: "Send with Gmail…" }).click();
    await page.locator(".confirm").getByRole("button", { name: /send/i }).click();
    await expect(page.locator("article.draft")).toHaveCount(left - 1);
  }

  // Tracking: a reply arrives for one, the other gets a follow-up.
  await section(page, "Tracking");
  const rae = page.locator("article.conversation").filter({ hasText: "Rae Mercer" });
  const lucas = page.locator("article.conversation").filter({ hasText: "Lucas Ferreira" });
  await rae.getByRole("button", { name: "Simulate a reply" }).click();
  await expect(page.getByText("A pretend reply is waiting")).toBeVisible();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(rae.getByText("Replied", { exact: true })).toBeVisible();

  await lucas.getByRole("button", { name: "Draft follow-up" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Drafts" })).toBeVisible();
  await expect(page.locator("article.draft")).toHaveCount(1);
  await page.getByRole("button", { name: "Approve" }).click();
  await page.getByRole("button", { name: "Send with Gmail…" }).click();
  await page.locator(".confirm").getByRole("button", { name: /send/i }).click();
  await expect(page.locator("article.draft")).toHaveCount(0);

  // Dashboard reflects exactly what happened.
  await section(page, "Dashboard");
  await expect(kpi(page, "Total contacts")).toHaveText("6");
  await expect(kpi(page, "Emails sent")).toHaveText("3");
  await expect(kpi(page, "Replies received")).toHaveText("1");
  await expect(kpi(page, "Follow-ups sent")).toHaveText("1");
  await expect(kpi(page, "Reply rate")).toHaveText("50%");
});

test("the demo account shows history, date filters work, and a phone screen does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByText("Demo mode.")).toBeVisible();
  await page.getByRole("button", { name: "Explore the demo" }).click();
  await expect(kpi(page, "Total contacts")).toHaveText("60");
  const allTime = async () => Number(await kpi(page, "Emails sent").textContent());

  await page.getByLabel("Period").selectOption("all");
  await expect(page.locator(".dashboard:not(.stale)")).toBeVisible();
  const total = await allTime();
  await page.getByLabel("Period").selectOption("30");
  await expect.poll(allTime).toBeLessThan(total);

  await page.getByLabel("Period").selectOption("custom");
  await page.getByLabel("From").fill("2020-01-01");
  await page.getByLabel("To", { exact: true }).fill("2020-01-31");
  await expect(page.getByText("No email or replies in this period.").first()).toBeVisible();

  for (const name of ["Dashboard", "Contacts", "Resume", "Ranking", "Drafts", "Tracking"]) {
    await section(page, name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0);
  }
});

test("accounts are separated and sessions end on log out", async ({ page, browser }) => {
  await register(page, "e2e-first@outreachai.example");
  const created = await page.request.post("/api/contacts", {
    headers: { "X-OutreachAI-CSRF": "1" },
    data: { name: "Private Person", email: "private@brightpeak.example", company: "", role: "" },
  });
  expect(created.ok()).toBe(true);

  const other = await (await browser.newContext()).newPage();
  await register(other, "e2e-second@outreachai.example");
  await section(other, "Contacts");
  await expect(other.getByRole("heading", { name: "Contacts (0)" })).toBeVisible();

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("heading", { name: "Log in to your account" })).toBeVisible();
  expect((await page.request.get("/api/contacts")).status()).toBe(401);

  await page.getByLabel("Email").fill("e2e-first@outreachai.example");
  await page.getByLabel(/^Password/).fill("not-the-password");
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
});
