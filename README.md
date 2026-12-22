# OutreachAI

A web app for managing professional outreach: accounts and private contacts now; AI-drafted, human-approved email later.

**Status:** Phase 2 of 10 (accounts and security). See [docs/ROADMAP.md](docs/ROADMAP.md).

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
| `csrf.ts` | Cross-site request protection |
| `db/migrations/` | Versioned schema changes |

## Security

- Passwords: Argon2id (19 MiB, 2 passes), random salt, 15 to 128 characters.
- Sessions: random token in an HttpOnly, SameSite=Strict cookie; only its SHA-256 is stored; 7-day expiry; logout revokes it.
- Isolation: every contact query filters by the logged-in user.
- CSRF: writes require a custom header. Cross-origin requests are not allowed.
- Rate limits: 10 failed logins per 15 minutes and 10 registrations per hour, per IP.

Not yet covered: password reset, email verification, account deletion, HTTPS,
and encryption of contact data at rest. Registration reveals whether an email
already has an account.

## Demo

1. Run `npm run db:seed` and open the app.
2. Log in as `demo@outreachai.example` with your `DEMO_PASSWORD`.
3. Add `PRIYA.RAMAN@northwind.example` with any name: rejected as a duplicate.
4. Log out and create a second account: its contact list is empty.
