# Running and deploying

## Local, with Docker (recommended)

1. `cp .env.example .env` and set `POSTGRES_PASSWORD` to letters and digits (`openssl rand -hex 16`). It goes into a connection URL.
2. Optional: fill in the Gmail values ([GMAIL_SETUP.md](GMAIL_SETUP.md)) and `AUTOMATION_TOKEN` ([PHASE8.md](PHASE8.md)).
3. Start: `docker compose --profile app up -d --build --wait`, then open http://localhost:5173.

| Task | Command |
|---|---|
| Logs | `docker compose --profile app logs -f app` |
| Stop, keeping data | `docker compose --profile app down` |
| Update | `git pull`, then the start command again (migrations run on start) |
| Back up | `docker compose exec -T db pg_dump -U outreach outreachai > ~/outreachai-backup.sql` |
| Erase everything | `docker compose --profile app down -v` |

The backup holds contact data and encrypted tokens: keep it private and outside the project folder. Keep `TOKEN_ENCRYPTION_KEY` too, or Gmail must be reconnected.

Do not run `npm run dev` and the app container together: both use ports 4000 and 5173. A database already used for development keeps working.

**Ollama.** It runs on your computer, so an Intel Arc GPU stays usable through Ollama on Windows. The container reaches it at `host.docker.internal:11434`. With Docker Desktop this reaches Windows even though Ollama listens only on localhost. With Docker Engine on plain Linux, Ollama must also listen on the Docker bridge address. The app only accepts a local Ollama address.

**Safety defaults.** Ports are published on 127.0.0.1 only. The app runs as a non-root user. `.env` is never copied into the image. Real sending stays off until Gmail is configured.

**Cookies.** The container marks the session cookie `Secure`. Chrome, Edge and Firefox accept that on http://localhost; Safari may not.

## Without Docker for the app

See the README. `npm run build`, then `STATIC_DIR=../client/dist npm run start -w server` serves everything on port 4000.

## Public hosting

**Not done and not verified.** Before putting this on the internet you would need: HTTPS in front of the app and `trust proxy` configured for correct rate limits; restricted or invite-only registration; password reset and account deletion; secrets in a secret store; backups; monitoring; and Google's OAuth verification (the restricted `gmail.metadata` scope requires a security assessment). Unverified OAuth apps are limited to test users whose tokens expire after 7 days.
