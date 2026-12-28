# OutreachAI

A web app for managing professional outreach: private contacts, AI resume analysis, contact ranking and AI-drafted email that you approve, then send through Gmail or a simulated mailbox, then track replies and draft follow-ups.

**Status:** Phase 8 of 10 (reply tracking and follow-ups; verify with your Gmail). See [docs/ROADMAP.md](docs/ROADMAP.md).

> Local use only. There is no HTTPS setup yet, so the API listens on 127.0.0.1.

## Setup (Windows with WSL Ubuntu)

See "Required installations" in the roadmap, then:

```bash
cp .env.example .env      # change the database password (3 places) and DEMO_PASSWORD
npm ci
docker compose up -d --wait
npm run db:setup
npm run db:seed           # demo account with fictional contacts
npm run dev               # open http://localhost:5173
```

Check your work with `npm run typecheck && npm test && npm run build`.
Tests erase the database named in `TEST_DATABASE_URL`.

Upgrading from Phase 1: run `npm run db:setup`, register, then
`npm run db:claim -- you@example.com` to move your old contacts to that account.

## Local AI (Ollama)

Resume analysis needs [Ollama](https://ollama.com) and the `qwen2.5:7b` model
(about 4.7 GB, Apache 2.0). Everything else works without it, and tests never
call it.

To use a supported GPU, install Ollama on Windows and let WSL reach it
(Windows 11 22H2 or later):

1. Install Ollama for Windows, then in PowerShell run `ollama pull qwen2.5:7b`.
2. Add to `%UserProfile%\.wslconfig`:

   ```ini
   [wsl2]
   networkingMode=mirrored
   ```
3. Run `wsl --shutdown`, restart Docker Desktop, and reopen Ubuntu.
4. Check with `curl http://127.0.0.1:11434/api/version`.

Then run `npm run ai:check`, which analyses the fictional sample resume.
`ollama ps` (PowerShell) shows whether the model is on the GPU.

Alternative: install Ollama inside Ubuntu with
`curl -fsSL https://ollama.com/install.sh | sh`. It is simpler but will likely
use only the CPU. Change the model with `OLLAMA_MODEL` in `.env`.

## Contact ranking

Describe a goal on the Ranking tab. Contacts are scored from 0 to 100, with a
reason for each part, and you can filter, sort and select up to 50 for drafting.

```bash
ollama pull nomic-embed-text   # PowerShell, about 274 MB, Apache 2.0
```

Without it, ranking still works using rules alone and says so.

| Part | Weight | How it is judged |
|---|---|---|
| Role | 40 | Job title against the kinds of people the goal asks for |
| Similarity | 30 | Embedding of title and company against the goal (70%) and your background (30%) |
| Skills | 15 | Your resume skills that appear in their title or company |
| Company | 15 | Company named in your goal, or also on your resume |

Each part is 0 to 1. **Unknown counts as 0.5**, between a match (1) and a
mismatch (0.1), so missing data is not treated as bad. A contact with neither
title nor company gets no score. Names and emails are never scored.

Flow: goal and resume > embed (contacts cached) > cosine similarity > spread
across your contacts > add the rule scores > explain each part.

**No generative model is used for ranking.** It would cost one slow call per
contact and could invent reasons. Explanations come from the rules that produced
the score.

**Why `nomic-embed-text`:** small, runs locally, Apache 2.0, 8k context, and
designed to be given `search_query:` and `search_document:` prefixes.

**Caching:** contact vectors are stored with a hash of model + text. A changed
title, company or model recomputes that entry; deleting a contact deletes it.
Goal and resume are embedded fresh each time and rankings are not stored, so a
resume change cannot leave stale results. Identical titles are embedded once, in
batches of 64.

**Limitations:** contacts hold only a title and company, so evidence is thin.
Title rules are English keywords and will miss or misread some. Negation in
goals is only handled in simple forms. Similarity scores are relative to your
own contacts. Weights were chosen by hand and are not learned from reply data.
Only the newest 2,000 contacts are ranked.

### Performance and quality

```bash
npm run rank:bench            # your real model
npm run rank:bench -- --fake  # overhead only
```

The benchmark uses the test database. Measured **without a real model** (2-vCPU
Linux cloud machine, PostgreSQL 16, stand-in 768-number vectors), so AI time is
excluded:

| Contacts | First run | Cached run |
|---|---|---|
| 10 | 29 ms | 7 ms |
| 100 | 93 ms | 37 ms |
| 500 | 392 ms | 185 ms |
| 2000 | 1445 ms | 693 ms |

On 18 fictional labelled contacts, **rules alone** scored precision@8 1.00 and
nDCG@8 0.947. The rules and fixtures were written together, so this is a
regression check, not evidence of real-world accuracy. Hybrid quality and real
model speed have not been measured yet; `rank:bench` reports both.

## Email drafting and simulated sending

Save a resume, a ranking goal and selected contacts, then open **Drafts**. Enter
the name that signs your emails, pick a purpose (internship inquiry, networking
or referral request) and generate one email or all the missing ones.

**Simulated send never emails anyone.** It records the approved text in a
mailbox inside the app. Real sending is a separate, optional button (below).

### Lifecycle

```
generate > draft --approve--> approved --simulated send--> sent (permanent)
             ^  \               |
             |   +--reject------+--> rejected
             +---- edit or regenerate (from draft, approved or rejected)
```

| Rule | Enforced by |
|---|---|
| Only an approved draft can be sent | `UPDATE ... WHERE status = 'approved'` |
| You approve the exact text you saw | every change carries a `version`; a stale one gets 409 |
| Changing text withdraws approval | edit and regenerate set `status = 'draft'` |
| One send per draft | status update and mailbox insert in one transaction; `UNIQUE (draft_id)` |
| One open draft per contact | partial unique index |
| A draft's contact is yours | foreign key on `(user_id, contact_id)` |
| Deleted contact | draft stays readable but cannot be approved or sent |

A contact who already has a sent email can get a new draft only with its own
"Write another" button, never from a batch.

### Schema (migration 005)

| Table | Columns that matter |
|---|---|
| `email_drafts` | user, contact, recipient snapshot, purpose, subject, body, status, version |
| `sent_messages` | user, `draft_id` (unique), snapshot of recipient and text, `mode = 'simulated'`, time |
| `sender_settings` | one signing name per user |

### Generation and safety

```
resume subset + goal + recipient title and company > Qwen2.5:7b (JSON)
  > shape and accuracy checks (one retry) > code adds greeting and sign-off > draft
```

- The model never receives recipient names, email addresses or your name.
- Data is fenced with a random marker and labelled untrusted. The model has no tools.
- A reply is refused for placeholders, links, numbers or listed technologies that
  are not in your resume, claims of having met, some invented employers and
  leadership claims, and some flattery.

**These checks are word patterns. They cannot catch every false statement and
may sometimes refuse a good one.** Reading each email before approval is the
real safeguard. Your own edits are not fact-checked.

### Batches and failures

The browser asks for one email at a time, and each is saved as it finishes.
Cancel stops the current model request. A timeout or rejected reply moves on to
the next contact and can be retried; a missing model stops the batch. Running it
again fills only contacts with no draft. Closing or reloading the tab stops a
batch. The server writes one email at a time, 120 requests per 10 minutes per account.

Drafting uses the same context size as resume analysis and asks Ollama to keep
the model loaded for 10 minutes. It does not use the embedding model. Ranking
again may still make Ollama swap models if memory is short.

```bash
npm run draft:bench                 # 6 fictional emails, your real model
npm run draft:bench -- --count 12
```

**Real model speed and writing quality for drafting are not yet measured.**

## Real sending with Gmail

Optional. Setup, Google's limits and a manual test are in
[docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md). **Automated tests use a fake Google;
real delivery is verified only by that manual test.**

Connect Gmail on the Drafts tab, approve a draft, choose **Send with Gmail…**,
check sender, recipient, subject and body, then confirm. There is no batch real
send and nothing is sent automatically.

```
approved draft --confirm--> pending --> sending --> sent
                               |           |------> failed     (draft approved again)
                               |           +------> uncertain  (draft stays locked)
                               +---crash----------> failed                |
                          uncertain --you check Gmail--> sent, or failed (draft needs approval)
```

| Result | When |
|---|---|
| sent | Gmail returned a message id |
| failed: nothing was sent | no connection made, or HTTP 400, 401, 403, 404, 413, 429 |
| uncertain | timeout, dropped connection, 5xx, other statuses, unreadable success |

Each click makes at most one call to Gmail. Nothing is retried automatically.

### Why exactly-once is not possible

PostgreSQL and Gmail cannot share a transaction. The app can stop after Gmail
accepts a message but before the result is saved, or the reply can be lost, and
`messages.send` offers no idempotency key. So the app guarantees **at most one
automatic attempt** and admits when it does not know. With send-only permission
it cannot look in your mailbox, so you settle uncertain cases. Each message
carries our own `Message-ID`, but search by recipient too, since that header may
not be kept.

### Safeguards

- Scopes: `openid email gmail.send`, plus the optional, header-only `gmail.metadata` for reply tracking. Message text cannot be read.
- Sign-in uses a single-use, 10-minute state tied to your login session and a cookie, plus PKCE.
- Tokens are AES-256-GCM encrypted with a key from `.env`, bound to the owning user, and never sent to the browser or logged.
- The server checks approval, version, sender and recipient again at send time.
- A row lock and a unique index block concurrent duplicates.
- Limits: 20 real emails per 24 hours (`GMAIL_DAILY_LIMIT`, at most 50) and 10 send requests per 10 minutes.
- A second real email to the same address needs an extra confirmation.
- Reserved sample domains such as `.example` are refused.

Limits of this design: one server process is assumed; disconnecting revokes
Google access unless another local account uses the same Gmail address; the
encryption key sits beside the app, so it protects a leaked database, not a
compromised computer. Email history is not encrypted.

### Schema (migration 006)

| Table | Holds |
|---|---|
| `gmail_connections` | one per user: address, encrypted tokens, status |
| `gmail_oauth_states` | consent in progress, hashed |
| `gmail_sends` | every attempt: snapshot, status, Gmail ids, error |
| `email_drafts` | gains the locked `sending` status |

## Reply tracking and follow-ups

Optional. The **Tracking** tab shows who replied and who is due a follow-up.
Follow-ups are drafted by your local model and sent only after you approve them.
An n8n profile can run syncs on a schedule. Permissions, setup, statuses,
benchmark and the manual checklist are in [docs/PHASE8.md](docs/PHASE8.md).

## Architecture

Resume flow: PDF > isolated parser process > Ollama on this computer > validation > you review > PostgreSQL.

```
Browser (React, Vite :5173) --/api--> Express (:4000) --SQL--> PostgreSQL (:5432, Docker)
```

Inside the server, each feature has its own folder:

| File | Job |
|---|---|
| `auth/password.ts` | Argon2id hashing |
| `auth/session.ts` | Cookie and login check |
| `auth/routes.ts` | Register, log in, log out, rate limits |
| `auth/repository.ts`, `contacts/repository.ts` | SQL only |
| `contacts/routes.ts` | HTTP for contacts |
| `import/parse.ts` | Read and check a CSV (no database) |
| `import/routes.ts`, `import/repository.ts` | Preview and import |
| `resume/pdf.ts`, `pdf-process.mjs`, `pdf-worker.mjs` | Read an untrusted PDF within limits |
| `ai/ollama.ts` | Talk to the local model: timeout, retry, errors |
| `resume/extract.ts` | Prompt, validate and fact-check the reply |
| `resume/routes.ts`, `resume/repository.ts` | API and storage |
| `ranking/score.ts` | Pure scoring and explanations |
| `ranking/service.ts`, `ai/embed.ts` | Embeddings, batching, cache, fallback |
| `ranking/repository.ts`, `ranking/routes.ts` | Storage and API |
| `drafts/generate.ts` | Prompt, validation, greeting and sign-off |
| `drafts/repository.ts` | State changes and mailbox |
| `drafts/routes.ts` | API, limits, cancellation |
| `gmail/google.ts` | The only calls to Google; classifies send results |
| `gmail/connection.ts`, `gmail/crypto.ts` | OAuth and encrypted tokens |
| `gmail/sending.ts` | Send lifecycle, limits, recovery |
| `gmail/message.ts`, `gmail/routes.ts`, `gmail/config.ts` | Message format, API, settings |
| `tracking/gmail-read.ts`, `tracking/classify.ts` | Header-only Gmail reads; reply, automatic or bounce |
| `tracking/sync.ts` | Incremental, resumable sync |
| `tracking/repository.ts`, `tracking/routes.ts` | Status rules and API |
| `tracking/followup.ts`, `tracking/automation.ts` | Follow-up drafts; token-protected jobs for n8n |
| `csrf.ts` | Cross-site request protection |
| `db/migrations/` | Versioned schema changes |

## Resume analysis

Upload a text-based PDF (up to 2 MB, 5 pages, 20,000 characters). The model
returns a draft. Nothing is saved until you press Save. You can correct, replace
or delete it at any time. Scanned or password-protected PDFs are rejected.

Only the reviewed profile is stored: not the PDF, and not its text. The profile
is private to your account but is not encrypted at rest.

Safeguards against bad or hostile input:

- The parser runs in its own process with no secrets, a 15 s limit and a memory cap of about 512 MB.
- The model has no tools, gets the resume as marked data, and must answer in a fixed shape that is validated again.
- Skill, school, employer and project names not found in the resume are removed, as are highlights and descriptions quoting figures that are not there.
- `OLLAMA_URL` must be this computer, and cloud model names are refused.

These reduce prompt injection and invented content; they cannot eliminate it.
Titles, degrees, dates and wording still need your review.

## CSV import

The first row holds the headings. `name` and `email` are required; `company` and
`role` are optional; other columns are ignored. Limits: UTF-8, comma-separated,
200 KB, 500 contacts, 2,000 lines.

Choosing a file shows a preview and saves nothing. Confirming sends the file
again, the server re-checks it, and saves the valid new rows in one atomic
statement. Invalid and duplicate rows are skipped. Existing contacts are never
overwritten.

## Security

- Drafts: every query filters by user; another user's draft returns 404.
- Ranking: contact text, resume and goal only reach an embedding model, which cannot follow instructions. A contact could still stuff keywords to raise its own score.
- Embedding cache, goals and selections are reached only through the owning user. One ranking per user, three at once, 30 per 10 minutes, 150 s deadline.

- Passwords: Argon2id (19 MiB, 2 passes), random salt, 15 to 128 characters.
- Sessions: random token in an HttpOnly, SameSite=Strict cookie; only its SHA-256 is stored; 7-day expiry; logout revokes it.
- Isolation: every contact query filters by the logged-in user.
- CSRF: writes require a custom header. Cross-origin requests are not allowed.
- Rate limits: 10 failed logins per 15 minutes and 10 registrations per hour, per IP; 30 import requests per 10 minutes, per account.
- Uploads are parsed in memory and never written to disk. Size, row and line limits bound the work.
- If you later add CSV export, escape cells starting with `=`, `+`, `-` or `@`, or a spreadsheet may run them as formulas.

Not yet covered: password reset, email verification, account deletion, HTTPS,
and encryption of contact data at rest. Registration reveals whether an email
already has an account.

## Demo

1. Run `npm run db:seed` and open the app.
2. Log in as `demo@outreachai.example` with your `DEMO_PASSWORD`.
3. Add `PRIYA.RAMAN@northwind.example` with any name: rejected as a duplicate.
4. Under Import from CSV, choose `samples/contacts-with-errors.csv`: 1 row is ready and 5 are skipped, each with a reason. Cancel.
5. Download the sample, choose it, and import 5 contacts.
6. Open Resume, upload the fictional sample (needs Ollama), correct a field and save.
7. Open Ranking, enter a goal, rank, expand "Why this score", select contacts and save.
8. Open Drafts, save your name, generate (needs Ollama), edit, approve and simulate sending.
9. Log out and create a second account: its contacts, resume, selection, drafts and mailbox are empty.
