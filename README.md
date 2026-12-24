# OutreachAI

A web app for managing professional outreach: private contacts and AI resume analysis now; AI-drafted, human-approved email later.

**Status:** Phase 4 of 10 (resume upload and AI skill extraction). See [docs/ROADMAP.md](docs/ROADMAP.md).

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
7. Log out and create a second account: its contact list and resume are empty.
