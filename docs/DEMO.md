# Demo walkthrough (about five minutes)

Start: `docker compose --profile demo up -d --build --wait`, then http://localhost:8080. Without Docker for the app (needs Node 26, `.env`, `npm ci` and `docker compose up -d --wait`): `npm run demo`, then http://localhost:5173.

Everything is simulated: fictional people on `.example` addresses, a pretend Gmail inside the server, and template text in place of the AI model (the banner says so). Demo data lives in its own database, and real addresses are refused.

1. **Explore the demo** (`demo@outreachai.example` / `demo-outreachai-password`).
2. **Dashboard:** change the period, open a chart's table, read "How these numbers are calculated".
3. **Contacts:** import the downloadable sample CSV; import it again to see duplicates skipped.
4. **Resume:** review the fictional profile, or upload the sample PDF.
5. **Ranking:** rank, open "Why this score", select two people, save.
6. **Drafts:** generate, edit, approve, **Send with Gmail…** and confirm. Nothing leaves the computer.
7. **Tracking:** **Simulate a reply**, then **Sync now**. Draft a follow-up for someone else, approve and send it.
8. **Dashboard:** the new activity is there.

Reset: `npm run demo:reset`, or with Docker `docker compose --profile demo run --rm demo node --import tsx scripts/demo.ts`.

To try the demo with your real local model, set `DEMO_AI=ollama` (without Docker).
