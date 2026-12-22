# OutreachAI

A web app for managing professional outreach: contacts now; AI-drafted, human-approved email later.

**Status:** Phase 1 of 10 (contacts). See [docs/ROADMAP.md](docs/ROADMAP.md).

> Local use only for now. There is no login yet, so the API listens on 127.0.0.1.

## Setup (Windows with WSL Ubuntu)

See "Required installations" in the roadmap, then:

```bash
cp .env.example .env      # then change the password in all three places
npm ci
docker compose up -d --wait
npm run db:setup
npm run db:seed           # fictional sample contacts
npm run dev               # open http://localhost:5173
```

Check your work with `npm run typecheck && npm test && npm run build`.

## Architecture

```
Browser (React, Vite :5173) --/api--> Express (:4000) --SQL--> PostgreSQL (:5432, Docker)
```

Inside the server, each layer has one job:

| File | Job |
|---|---|
| `contacts/routes.ts` | HTTP: status codes and messages |
| `contacts/schema.ts` | Validate and normalise input |
| `contacts/repository.ts` | SQL only |
| `db/schema.sql` | Rules the database enforces |
| `app.ts` / `index.ts` | Build the app / start listening |

## Demo

1. Run `npm run db:seed` and open the app.
2. Add a contact.
3. Add `PRIYA.RAMAN@northwind.example` with any name: it is rejected as a duplicate.
4. Delete the contact you added.
