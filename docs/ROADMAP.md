# Roadmap

Each phase ends with working, tested software and one commit or more.

| # | Phase | You can then | Interview topics |
|---|---|---|---|
| 1 | Contacts (done) | Add, list, delete; duplicates blocked | REST, SQL constraints, validation |
| 2 | Accounts and security | Sign up, log in, see only your data | Password hashing, sessions, CSRF |
| 3 | CSV import | Import with preview and per-row errors | Parsing untrusted files, transactions |
| 4 | Resume | Upload a PDF, review extracted skills | File uploads, LLM structured output |
| 5 | Ranking | Describe a goal, get contacts ranked with reasons | Scoring, embeddings, evaluation |
| 6 | Drafts and demo mode | Generate, edit, approve; "send" to a fake mailbox | State machines, prompt injection |
| 7 | Gmail | Send approved mail for real | OAuth, token encryption, idempotency, retries |
| 8 | Replies and follow-ups | Detect replies, get reminders (n8n) | Scheduling, webhooks |
| 9 | Dashboard | Charts of campaign results (Recharts) | SQL aggregation |
| 10 | Release | One-command Docker start, browser tests, demo script | Containers, CI/CD |

Automated tests and CI start in Phase 1 and grow with each phase.

## Folder structure

Items marked (later) do not exist yet.

```
outreachai/
  client/src/            React app
    pages/  components/  (later)
  server/src/
    contacts/            one folder per feature
    db/                  schema, pool, seed
    auth/ resume/ ranking/ drafts/ mail/   (later)
  server/test/
  n8n/                   exported workflows (later)
  samples/               fictional CSV and resume (later)
  docs/
  .github/workflows/     CI
  docker-compose.yml
```

## Required installations

In **PowerShell as administrator** (skip if WSL Ubuntu already works):

```powershell
wsl --install -d Ubuntu
```

On Windows: install VS Code with the "WSL" extension, and Docker Desktop
(free for personal and educational use). In Docker Desktop, open
Settings > Resources > WSL integration and turn on Ubuntu.

In the **Ubuntu** terminal:

```bash
sudo apt update && sudo apt install -y git curl unzip
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh | bash
source ~/.bashrc
nvm install 26
node -v && docker --version && git --version
```

Keep the project inside Linux (`~/outreachai`), not under `/mnt/c`, where file
watching and installs are slow and unreliable. Ollama is installed in Phase 4
and n8n in Phase 8.

## Limits and external requirements

- **Memory (Phases 4-6).** A 3-4B model is the realistic choice on 8 GB of RAM.
  16 GB is much more comfortable. A GPU is optional but CPU generation is slower.
  WSL does not get all of your RAM by default.
- **Gmail (Phase 7).** Needs a Google Cloud project. Sending uses a "sensitive"
  scope; reading replies needs a "restricted" one. While the OAuth app is in
  "Testing", refresh tokens expire after 7 days. Demo mode needs none of this.
- **Gmail cost.** The default Standard tier has no charges. Stay on it, and do
  not link billing for the Scaled tier.
- **n8n.** The self-hosted Community edition is free for personal use. It is
  source-available, not open source. It will never be able to send email on its own.
- **GitHub Actions.** Use a public repository to keep it free without minute limits.

## Phase 1 explained

**What:** a form and list in React, an API in Express, a table in PostgreSQL.

**Why first:** every later feature works on contacts, and this proves the whole
path from browser to database before any AI is involved.

**Follow one request:** `App.tsx` calls `addContact` in `api.ts` > Vite proxies
`/api` > Express applies security headers and rate limit > `routes.ts` validates
with Zod > `repository.ts` inserts > the status code travels back (201, 400 or 409).

### Interview questions

**Why enforce duplicates in the database instead of checking first?**
Two requests can both check, both find nothing, and both insert. A UNIQUE
constraint with `ON CONFLICT DO NOTHING` is atomic. See the concurrency test.

**Is email matching enough?** It catches case and spacing differences, not one
person with two addresses. Fuzzy matching risks merging different people, so
it should only ever suggest.

**How do you prevent SQL injection?** Parameters (`$1`) keep data apart from SQL.

**Why split `app.ts` from `index.ts`?** Tests drive the app without opening a fixed port.

**Why test against real PostgreSQL?** A mock would not enforce the constraints
that the behaviour depends on.

**Why no ORM?** Five columns do not justify one, and you learn SQL. The cost is
that row types are asserted by hand, not checked.

**Why is `schema.sql` not a migration system?** `CREATE TABLE IF NOT EXISTS`
cannot change an existing table. Phase 2 adds versioned migrations.

**What is missing?** Login, pagination and editing contacts.
