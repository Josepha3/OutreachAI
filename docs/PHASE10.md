# Phase 10: release

Added demo mode ([DEMO.md](DEMO.md)), a redesigned layout, browser tests, Docker ([DEPLOYMENT.md](DEPLOYMENT.md)), CI, a security review ([SECURITY.md](SECURITY.md)) and documentation.

## Verified by automation

- Server tests, type check and production build.
- Browser tests (demo mode): sign-up to tracked reply and follow-up, dashboard filters, phone-width layout, account separation and log-out.
- CI builds the image, applies all migrations to an empty database, and starts the app and demo containers.

## Not verified: check on your computer

Automated tests use a fake Google and no model. Version 1.0.0 was tagged without results for these checks being recorded here. Mark each after trying it.

- [ ] `docker compose --profile app up -d --build --wait` under WSL2, and data survives `down` then `up`
- [ ] Your existing database upgrades cleanly (back it up first)
- [ ] Resume upload and drafting reach Windows Ollama from the container; `ollama ps` shows the GPU
- [ ] Gmail connect, then one approved email **to yourself**
- [ ] Reply to it from another account; Sync shows the reply and the dashboard counts it
- [ ] An n8n run, if you use it
- [ ] Dashboard and other pages look right in your browser

Treat these features as unverified on real services until the boxes are ticked.
