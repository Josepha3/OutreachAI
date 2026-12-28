# OutreachAI

Job-search outreach that stays under your control: import contacts, let a **local** AI read your resume and draft personal emails, approve each one, send through Gmail, then track replies and follow-ups on a dashboard. No paid APIs.

![Dashboard with synthetic demo data](docs/screenshots/dashboard.png)

*All screenshots use the built-in demo with fictional people.*

## The problem

Students sending internship outreach juggle spreadsheets, rewrite the same email, forget who replied, and risk sending something a chatbot made up. OutreachAI keeps the list, grounds drafts in your reviewed resume, never sends without your approval, and shows what is working.

## Try it in one command

With Docker installed:

```bash
cp .env.example .env    # set POSTGRES_PASSWORD (letters and digits)
docker compose --profile demo up -d --build --wait
```

Open http://localhost:8080 and choose **Explore the demo**. No Google account, AI model or real email is involved. Stop with `docker compose --profile demo down`. See the [demo walkthrough](docs/DEMO.md).

## Features

- Private accounts, contacts, CSV import with preview and duplicate detection
- Resume analysis from PDF with a local model; you review before anything is saved
- Explainable contact ranking (embeddings plus visible rules)
- Drafts grounded in your resume, with automatic checks and required approval
- Gmail sending that admits when delivery is uncertain and never blindly retries
- Reply and bounce detection from headers only; follow-up reminders and drafts
- Analytics dashboard with defined metrics, date filters and table views
- Optional n8n schedules; demo mode; one-command Docker start

| Ranking | Tracking |
|---|---|
| ![Ranking with reasons](docs/screenshots/ranking.png) | ![Reply tracking](docs/screenshots/tracking.png) |

## Stack

React 19 and TypeScript (Vite, Recharts) · Express 5 · PostgreSQL · Ollama (`qwen2.5:7b`, `nomic-embed-text`) · Gmail API · n8n · Docker · GitHub Actions · Vitest, Supertest, Playwright

```mermaid
flowchart LR
  B[React] --> S[Express] --> P[(PostgreSQL)]
  S --> O[Ollama, local]
  S --> G[Gmail API]
  N[n8n] --> S
```

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): database diagram, AI pipeline, send lifecycle, ranking.

## Run it for real

Docker (app and database; Ollama stays on your computer):

```bash
docker compose --profile app up -d --build --wait   # http://localhost:5173
```

For development (Node 26, see the [roadmap](docs/ROADMAP.md#required-installations)):

```bash
cp .env.example .env      # change the database password (3 places) and DEMO_PASSWORD
npm ci
docker compose up -d --wait
npm run db:setup
npm run db:seed           # optional: a few fictional contacts
npm run dev               # http://localhost:5173
```

After pulling an update, run `npm run db:setup` (the Docker app does this itself). Demo without Docker for the app: `npm run demo` (reset with `npm run demo:reset`). Upgrading from Phase 1: `npm run db:setup`, register, then `npm run db:claim -- you@example.com`.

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

Gmail is optional: follow [docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md). Deployment, backups and shutdown: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Tests

```bash
npm run typecheck && npm test && npm run build
npm run e2e            # browser tests; first: npx playwright install chromium
```

Tests use a separate database (which they erase), a fake Google and no model. CI also runs the browser tests and builds and starts the Docker image.

## Measured results

| What | Result | How it was measured |
|---|---|---|
| Dashboard query, 10,000 conversations | 224 → 71 ms median | Reproducible: synthetic data, 2 vCPU cloud machine, last-90-days range |
| Dashboard query, 100,000 conversations | 3.0 → 0.94 s median | Same |
| Sync of 1,000 conversations | about 2 s | Reproducible: synthetic data, fake Gmail, one run |
| Six-email draft batch | 80.9 → 27.4 s | Developer-reported: small run on a laptop, raw output not saved |
| Drafts passing validation | 50% → 100% | Developer-reported: small set; not a measure of quality or accuracy |

None is from production use. Methods and limitations: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Security

Argon2id passwords, hashed session tokens, per-user isolation in every query, CSRF header, rate limits, encrypted Gmail tokens, PKCE, header-only reply tracking, isolated PDF parsing, and human approval before every send. Details and open risks: [docs/SECURITY.md](docs/SECURITY.md).

## Limitations

- Built to run on your own computer; it is not hardened or verified for public hosting.
- Gmail reply tracking uses a restricted scope: public use would need Google verification.
- Draft checks are word patterns and cannot catch every false statement.
- No password reset, email verification, account deletion, or encryption of contact data at rest.
- English-only ranking rules; no industry data or open tracking.

## Future work

Password reset and account deletion, HTTPS deployment guide with verification, precomputed daily summaries for very large histories, and learning ranking weights from reply data.

## Documents

[Architecture](docs/ARCHITECTURE.md) · [Demo](docs/DEMO.md) · [Deployment](docs/DEPLOYMENT.md) · [Security](docs/SECURITY.md) · [Benchmarks](docs/BENCHMARKS.md) · [Phase 8](docs/PHASE8.md) · [Phase 9](docs/PHASE9.md) · [Phase 10](docs/PHASE10.md) · [Changelog](CHANGELOG.md)
