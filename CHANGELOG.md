# Changelog

## Unreleased

### Changed
- Documentation: personal study notes removed, benchmark methods and limits labelled, release status corrected.
- Database backup files are ignored by Git.

## 1.0.0 - 2026-12-27

### Added
- Analytics dashboard with defined metrics, date filters and table views; `GET /api/analytics`; analytics benchmark.
- Demo mode with fictional data, pretend Gmail and template text.
- Sidebar layout, responsive and dark-mode styling, "Show more" in Tracking.
- Playwright browser tests; CI jobs for browser tests, Docker build and dependency audit.
- Dockerfile; `app` and `demo` Compose profiles; graceful shutdown.
- Architecture, deployment, demo, security and benchmark documents.

### Changed
- Dashboard query runs with PostgreSQL JIT off (about 60–70% faster on synthetic data).

### Fixed
- Review findings listed in docs/SECURITY.md (includes migration 008: run `npm run db:setup`).

## Earlier phases
1 contacts · 2 accounts and security · 3 CSV import · 4 resume analysis · 5 ranking · 6 drafts and simulated mailbox · 7 Gmail sending · 8 reply tracking, follow-ups, n8n.
