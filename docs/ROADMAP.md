# Roadmap

Each phase ends with working, tested software and one commit or more.

| # | Phase | You can then |
|---|---|---|
| 1 | Contacts (done) | Add, list, delete; duplicates blocked |
| 2 | Accounts and security (done) | Sign up, log in, see only your data |
| 3 | CSV import (done) | Import with preview and per-row errors |
| 4 | Resume (done) | Upload a PDF, review extracted skills |
| 5 | Ranking (done) | Describe a goal, get contacts ranked with reasons |
| 6 | Drafts and demo mode (done) | Generate, edit, approve; "send" to a fake mailbox |
| 7 | Gmail (done) | Send approved mail for real |
| 8 | Replies and follow-ups (done) | Detect replies, get reminders (n8n) |
| 9 | Dashboard (done; see `PHASE9.md`) | Charts of campaign results (Recharts) |
| 10 | Release (tagged 1.0.0; manual checks in `PHASE10.md` not recorded) | One-command Docker start, browser tests, demo script |

Automated tests and CI start in Phase 1 and grow with each phase.

## Folder structure

```
outreachai/
  client/src/            React app
    pages/               login and one page per tab
    components/        server/src/
    auth/ contacts/ import/ resume/ ranking/ drafts/ gmail/ tracking/ analytics/ demo/ ai/
    db/                  migrations, pool, seed
  server/test/
  n8n/                   importable scheduled workflows
  samples/               test CSV with errors; 
  e2e/                   browser tests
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
