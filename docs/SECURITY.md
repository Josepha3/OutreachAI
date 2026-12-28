# Security review (Phase 10)

Scope: a single-user-per-account app run on your own computer. This is a self-review plus one independent AI-assisted code review, not a professional audit or penetration test.

## Controls checked

| Area | Control |
|---|---|
| Passwords and sessions | Argon2id; random tokens stored hashed; HttpOnly, SameSite=Strict cookies; login and registration rate limits |
| Authorization | Every query filters by the signed-in user; cross-user tests |
| Injection and XSS | Parameterised SQL, strict input schemas; React escaping, no raw HTML; content security policy |
| CSRF | Writes need a custom header |
| Google OAuth | Single-use state bound to session and cookie, PKCE; AES-256-GCM tokens; `gmail.send`, optional header-only `gmail.metadata` |
| Sending | Approval required, one live attempt per draft, uncertain sends never retried, daily limit |
| Uploads | Size and row limits; PDFs parsed in a separate process with no secrets, time and memory caps |
| Prompt injection | The model has no tools; recipient addresses and incoming mail are never given to it; output is validated and needs approval. Reduced, not eliminated |
| Scheduled jobs | Token of 32+ characters, off by default; cannot send email |
| Secrets and history | `.env` and database backups ignored; `.env` excluded from images. A scan (`detect-secrets` and custom patterns) of all branches, tags, pull request refs and CI logs on 2026-12-27 found no real keys or tokens. Commit metadata contains the author's email |
| Dependencies | `npm audit`: 0 known vulnerabilities at review time; checked in CI |
| Docker | Non-root, allow-list build context, ports on 127.0.0.1 only |
| Demo mode | Separate database, no network to Google, only reserved addresses |

## Found and fixed

The review found no critical or high issues.

| Severity | Issue | Fix |
|---|---|---|
| Medium | A demo database was not migrated after an update | Migrate on every demo start |
| Low | A thread Gmail could not return counted as checked, lowering reply rates | New `failed_at` column (migration 008) |
| Low | A send finishing mid-request could be counted as a follow-up | Count unplaced sends separately |
| Low | The demo and real app on one computer overwrote each other's cookie | Separate demo cookie name |

## Open risks

- No password reset, email verification or account deletion. Registration reveals whether an address has an account.
- Contact data and resume profiles are not encrypted at rest; the token key sits beside the app.
- Not hardened for public hosting (see [DEPLOYMENT.md](DEPLOYMENT.md)). The demo password is public by design.
- Demo mode in Docker shares the PostgreSQL server (not the database) with the real app.
