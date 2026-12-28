# Roadmap

Each phase ends with working, tested software and one commit or more.

| # | Phase | You can then | Interview topics |
|---|---|---|---|
| 1 | Contacts (done) | Add, list, delete; duplicates blocked | REST, SQL constraints, validation |
| 2 | Accounts and security (done) | Sign up, log in, see only your data | Password hashing, sessions, CSRF |
| 3 | CSV import (done) | Import with preview and per-row errors | Parsing untrusted files, transactions |
| 4 | Resume (done) | Upload a PDF, review extracted skills | File uploads, LLM structured output |
| 5 | Ranking (done) | Describe a goal, get contacts ranked with reasons | Scoring, embeddings, evaluation |
| 6 | Drafts and demo mode (done) | Generate, edit, approve; "send" to a fake mailbox | State machines, prompt injection |
| 7 | Gmail (done) | Send approved mail for real | OAuth, token encryption, idempotency, retries |
| 8 | Replies and follow-ups (built, verify locally; see `PHASE8.md`) | Detect replies, get reminders (n8n) | Scheduling, webhooks |
| 9 | Dashboard | Charts of campaign results (Recharts) | SQL aggregation |
| 10 | Release | One-command Docker start, browser tests, demo script | Containers, CI/CD |

Automated tests and CI start in Phase 1 and grow with each phase.

## Folder structure

Items marked (later) do not exist yet.

```
outreachai/
  client/src/            React app
    pages/               login and one page per tab
    components/          (later)
  server/src/
    auth/ contacts/ import/ resume/ ranking/ drafts/ gmail/ tracking/ ai/   one folder per feature
    db/                  migrations, pool, seed
  server/test/
  n8n/                   importable scheduled workflows
  samples/               test CSV with errors; fictional resume (later)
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
watching and installs are slow and unreliable. Ollama is installed in Phase 4 (see the README)
and n8n in Phase 8.

## Limits and external requirements

- **AI hardware (Phases 4-6).** Target laptop: 32 GB RAM, Intel Arc 140V. Model:
  `qwen2.5:7b` (about 4.7 GB). GPU use needs Ollama on Windows; verify with
  `ollama ps`. The NPU is not used. On 8 GB machines use a smaller model.
- **Gmail (Phase 7).** Needs a Google Cloud project; see `GMAIL_SETUP.md`.
  Sending uses the sensitive `gmail.send` scope. While the OAuth app is in
  "Testing", refresh tokens expire after 7 days. Reply tracking adds the
  optional restricted `gmail.metadata` scope. Do not add a billing account. Demo mode needs none of this.
- **n8n.** The self-hosted Community edition is free for personal use. It is
  source-available, not open source. It will never be able to send email on its own.
- **GitHub Actions.** A private repository on GitHub Free has a monthly included
  allowance, ample for this project. With no payment method on file, runs stop
  when it is used up, so there is no charge.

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

**What was missing?** Login (added in Phase 2), pagination and editing contacts.

## Phase 2 explained

**What:** accounts, login and logout, and contacts that belong to one user.

**Why now:** resumes, drafts and Gmail tokens are private. Ownership is much
cheaper to add before those tables exist.

**Follow one request:** the browser sends its cookie > `csrf.ts` checks writes >
`requireAuth` hashes the token and finds the user > the route passes that user's
id to the repository > SQL filters on `user_id`. The id never comes from input.

### Interview questions

**Why Argon2id and not SHA-256 for passwords?** SHA-256 is fast, which helps an
attacker guess. Argon2id is deliberately slow and memory-hungry. A random salt
makes equal passwords hash differently.

**Then why SHA-256 for session tokens?** A token is 256 random bits, so it
cannot be guessed. A slow hash would only slow every request.

**Why sessions instead of JWTs?** Logout must revoke access at once. A JWT stays
valid until it expires unless you add server state, which is a session again.
The cost is a database lookup per request.

**XSS against CSRF?** XSS runs an attacker's script in your page. HttpOnly stops
it reading the cookie, though not acting while the page is open. CSRF makes your
browser send a request from another site. SameSite and a custom header stop it.

**Why 404, not 403, for someone else's contact?** 403 would confirm it exists.

**What does a migration add over `schema.sql`?** Each change runs once, in order,
in a transaction. 002 also preserves Phase 1 rows until an account claims them.

**Why can two users save the same email?** Uniqueness is now `(user_id, email)`.

**What would you change for production?** HTTPS with `NODE_ENV=production`, a
shared rate-limit store, per-account throttling, password reset and email
verification, and a check of passwords against known breaches.

## Phase 3 explained

**What:** upload a CSV, preview every row's status, then import the good ones.

**Why:** typing contacts one by one does not scale, and real files are messy.

**Follow one file:** the browser reads it and posts it to `/preview` > login, CSRF
and rate-limit checks > `parse.ts` decodes and validates > one query finds emails
you already have > you confirm > the same bytes are posted again, re-checked and
inserted.

### Interview questions

**Why not split each line on commas?** Quoted fields can contain commas and line
breaks. Use a tested parser and spend your effort on validation.

**Why upload the file twice instead of sending back the previewed rows?** The
browser can be altered, so its "validated" rows cannot be trusted. It also keeps
the server stateless. The cost is parsing twice.

**Where is the transaction?** A single multi-row INSERT is already atomic, so an
explicit BEGIN and COMMIT would add nothing. One test forces a row to fail and
checks that nothing was saved. Several dependent statements would need one, as
in the migrations.

**What if the data changes between preview and import?** The unique constraint
with `ON CONFLICT DO NOTHING` still skips duplicates, and the result reports the
real counts.

**Why sort by email before inserting?** Two overlapping imports that lock the
same keys in opposite orders can deadlock. A shared order prevents it.

**Why `unnest`?** One round trip and a fixed number of parameters, however many rows.

**How do you protect against hostile files?** Byte, record, line and row limits,
strict UTF-8, parameterised SQL, and a rate limit. Parsing is synchronous, so
the limits also protect every other request.

**What would you change for much larger files?** Stream the parse, run it as a
background job and report progress.

## Phase 4 explained

**What:** upload a PDF resume, have a local model structure it, review, save.

**Why:** ranking (Phase 5) and email drafting (Phase 6) need facts about you.

**Follow one upload:** route checks login, CSRF, rate limit, type and size >
a child process extracts text > the prompt and a JSON schema go to Ollama > the
reply is validated, trimmed and fact-checked > you edit > `PUT` validates again
> one JSONB row per user.

### Interview questions

**How is this more than an AI wrapper?** The model is one untrusted component.
Around it are input limits, process isolation, schema validation, grounding,
human review, failure handling and tests that run without it.

**What is prompt injection, and can you prevent it?** Text in the data that the
model treats as instructions. It cannot be fully prevented. Limit what a
successful one can do: no tools, a fixed output shape, checks and human review.

**What is grounding here, and its limit?** Names must appear in the resume and
figures must too. It cannot judge wording, and cannot stop text that really is
in the document.

**Why validate if Ollama already takes a JSON schema?** The schema shapes the
reply but does not guarantee limits or truth, and support varies by model.

**Why a separate process for PDF parsing?** Review found a 1 MB file could use
gigabytes. Worker heap limits do not cover buffers. A process can be measured
and killed, and it holds no secrets. The cost is startup time per upload.

**What do you retry, and why not everything?** A refused connection or 5xx once,
and unusable JSON once. Not a timeout (it doubles the wait) or a missing model.

**How do you test something non-deterministic?** Inject the model call and fake
it in tests; test the HTTP client against a fake server. Measure real model
quality separately with `npm run ai:check`.

**Why JSONB, and why not store the PDF?** The profile is read and written as one
document, so child tables add little yet. Not keeping the file means less
personal data to protect. The cost is a new upload to re-analyse.

**Why a local model?** Zero cost and the resume stays on your computer. The cost
is setup, speed and lower accuracy than large hosted models.

**What would you change for production?** A job queue instead of one request at
a time, encryption at rest, a stronger sandbox for parsing, and an evaluation
set of many resumes.

## Phase 5 explained

**What:** rank your contacts against a goal, with reasons.

**Why:** it decides who is worth writing to before any email is drafted.

**Follow one ranking:** login, CSRF and rate checks > goal saved > contacts and
cached vectors loaded in one query > goal, then uncached texts, embedded in
batches > `score.ts` combines similarity with rules > results returned, not stored.

### Interview questions

**What is an embedding?** A list of numbers representing text, placed so that
related meanings are near each other.

**Why cosine similarity?** It compares direction and ignores length:
dot(a, b) / (|a| |b|). 1 is the same direction, 0 unrelated.

**Why hybrid instead of embeddings only?** Similar text is not the same as a
useful contact. Rules are predictable and explainable; embeddings handle titles
the rules do not know, such as "Member of Technical Staff".

**Why normalise, and what does it cost?** Raw cosines from one model sit close
together. Min-max spreading separates them, with a minimum span so tiny gaps are
not exaggerated. Scores then depend on the other contacts.

**Why is missing data 0.5?** Zero would punish incomplete records; dropping the
part and re-weighting would let a contact with one good field score 100.

**Why not ask the LLM to rank?** Slow per contact, hard to repeat, open to
prompt injection, and its reasons may be invented.

**How is the cache invalidated?** By content: the key is a hash of model and
text, so there is no update path to forget. Vector size is checked too.

**Why `REAL[]` and not pgvector?** At most 2,000 vectors are compared in memory.
A vector index would pay off when searching far more than that.

**What if Ollama stops half way?** Finished batches stay cached and are used;
the rest are ranked by rules, and the page says so.

**How would you know the ranking is good?** precision@k and nDCG on labelled
examples. Today's set is small and written by the author; next would be labels
from real users and reply rates, on data held out from tuning.

**What bugs did review find?** "Software Engineer, Recruiting Platform" was read
as a recruiter. The fix reads the role before the separator, with tests.

## Phase 6 explained

**What:** a local model drafts emails; you edit and approve; "send" files them in a fake mailbox.

**Why before Gmail:** approval and no-duplicate rules are proven while a mistake costs nothing.

**Follow one email:** login, CSRF and rate checks > your contact, resume, goal
and name are loaded > prompt > Ollama > checks > greeting and sign-off > insert
as `draft` > you approve version n > send moves it to `sent` and writes the
mailbox row in one transaction.

### Engineering trade-offs

| Choice | Benefit | Cost |
|---|---|---|
| Browser drives the batch | No job queue; progress, cancel and resume are simple | Stops if the tab closes |
| One generation at a time | Predictable on a laptop GPU | Other users wait |
| Code writes greeting and sign-off | Names cannot be garbled or sent to the model | Less varied openings |
| Pattern checks, not a second model | Fast, testable | Misses paraphrased claims; some false refusals |
| Version numbers, not locks | No lock held while a model runs | The loser must refresh |
| Recipient copied into the draft | History survives contact deletion | Old details are kept |

### Interview questions

**How do you guarantee nothing is sent without approval?** The send statement
only matches `status = 'approved'` and the version the user saw. Any text change
returns the draft to `draft`. Tests try every other route.

**Two send clicks arrive together. What happens?** The first UPDATE locks the
row; the second waits, then matches nothing and gets 409. `UNIQUE (draft_id)` is
a backstop.

**The user edits while the model regenerates?** Regeneration saves only if the
version is unchanged, so the edit wins.

**Why is this not yet true idempotency for real email?** A database transaction
cannot include Gmail. Phase 7 needs a "sending" state and a way to reconcile an
unknown result.

**How do you handle prompt injection from a contact's job title?** It is data
inside a random fence, the model has no tools, output is checked and a person
approves it. None of that makes injection impossible.

**How do you stop hallucinations?** You cannot fully. Give few facts, forbid
claims, check names and figures, and require review.

**What did code review find?** Words such as "express" and "spring" were treated
as invented skills, some false claims passed, and regenerating a rejected draft
could return a 500. Each fix has a test.

### Resume bullets (after you verify locally)

- Built a full-stack outreach app (React, TypeScript, Express, PostgreSQL) with
  local LLM drafting, human approval and simulated sending, at no API cost.
- Designed a versioned draft state machine that blocks unapproved and duplicate
  sends, including under concurrent requests.
- Wrote 194 automated tests covering account isolation, failure recovery and
  model output validation.

Say "simulated sending", not "sends emails". Quote drafting speed only from your
own `draft:bench` run, and do not claim the checks prevent hallucinations.

## Phase 7 explained

**What:** connect your Gmail account and send an approved draft for real.

**Why after drafting:** approval and locking rules were already tested when mistakes were free.

**Follow one send:** confirm > login, CSRF, rate checks > one transaction locks
your connection and draft, checks everything, records `pending` > access token
(refreshed if needed) > `sending` > one call to Gmail > result and draft saved together.

### Engineering trade-offs

| Choice | Benefit | Cost |
|---|---|---|
| No automatic retries | Never knowingly sends twice | You click again, or settle by hand |
| Send-only scope | Least access; no security assessment | Cannot check delivery |
| Send inside the request, no queue | Simple, visible | Assumes one server process |
| State table for the OAuth callback | Works with a Strict session cookie | One more table |
| Lock plus unique index | Holds under concurrency | Sends per user are claimed one at a time |
| Hand-built message and `fetch` | No Google or mail libraries | We own the format and error handling |

### Interview questions

**Can you guarantee exactly-once delivery?** No. Two systems cannot commit
together and the send call has no idempotency key. You choose between possibly
losing and possibly duplicating; here an unknown result stops and asks a person.

**Why separate `pending` from `sending`?** After a crash, `pending` proves Gmail
was not called, so it is safe to fail it; `sending` does not.

**Which errors are safe to call "failed"?** Only those proving nothing was
accepted: no connection, or a client-error rejection. A 500 or timeout does not.

**Why does the callback not use the session cookie?** It is SameSite=Strict, so a
redirect from Google does not carry it. A single-use state plus a Lax cookie
identifies the browser that started, which also stops someone attaching their
Gmail to your account or yours to theirs.

**What does token encryption protect against?** A stolen database or backup, not
an attacker who can read the server's environment.

**What did review find?** A laptop sleeping mid-send could let a live attempt be
marked abandoned, and a disconnect could be undone by a sign-in still in
progress. Both are fixed with tests.

**What would production need?** A job queue with leases, a key service with
rotation, HTTPS, Google verification, and shared rate limits.

### Resume bullets (the first only after your manual test passes)

- Integrated Gmail with OAuth 2.0 (state, PKCE, send-only scope) and AES-256-GCM token storage.
- Designed a send lifecycle that separates failed from unknown delivery and blocks concurrent duplicates.
- Wrote 266 automated tests, including OAuth attacks, API failures and account isolation, with no real network calls.
