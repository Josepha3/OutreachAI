# OutreachAI

A web app for managing professional outreach: accounts and private contacts now; AI-drafted, human-approved email later.

**Status:** Phase 3 of 10 (CSV import). See [docs/ROADMAP.md](docs/ROADMAP.md).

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

## Architecture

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
| `csrf.ts` | Cross-site request protection |
| `db/migrations/` | Versioned schema changes |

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
6. Log out and create a second account: its contact list is empty.
