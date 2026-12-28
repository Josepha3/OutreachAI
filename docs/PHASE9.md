# Phase 9: analytics dashboard

## What it does

The Dashboard tab shows headline figures and charts for a chosen period (30 or 90 days, 12 months, all time, or custom dates). `GET /api/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Area/City` returns them, computed by PostgreSQL in one statement (`server/src/analytics/query.ts`), so all figures describe the same moment. Only counts, dates and company names are returned.

## Definitions

A **conversation** is one Gmail thread started through the app. Follow-ups and replies belong to it, so it is counted once. Only sends Gmail confirmed count as **sent**.

| Figure | Definition | Date filter applies to |
|---|---|---|
| Total contacts | Contacts in your list | Not filtered |
| Emails sent | Confirmed sends, first emails plus follow-ups | Send date |
| Follow-ups sent | Confirmed sends after the first in a thread | Send date |
| Replies received | Reply messages from people; automatic answers and bounces excluded | Receipt date |
| Reply rate | Tracked conversations with a reply ÷ tracked conversations | First send date |
| Follow-up reply rate | Followed-up tracked conversations whose first reply came after the first follow-up ÷ followed-up tracked conversations | First send date |
| Awaiting replies | Distinct people in conversations now awaiting, due or with a follow-up drafted | Not filtered |
| Bounced | Conversations with a delivery-failure message | First send date |
| Funnel | Contacts added → drafted → sent → replied; each step includes the next | Contact creation date |
| Follow-up effectiveness | For each stage, replies arriving after that email and before the next ÷ conversations that reached it | First send date |
| Reply rate by company | Per company with at least 3 tracked conversations, top 8 | First send date |

**Tracked** means Gmail was checked for the thread at least once, or a reply is already stored. Untracked conversations are left out of rate denominators and the dashboard says how many. A zero denominator shows "—", never 0%.

**Not counted:** failed sends; sends with uncertain delivery (shown separately); Phase 6 simulated sends (shown separately). Emails sent before reply tracking existed appear once they have been adopted into conversations, which happens when the dashboard loads.

**Time zones:** day boundaries use the browser's time zone; both end dates are inclusive. Activity is grouped by day up to 31 days, by week up to 182, else by month.

**Not available:** industry (the app does not store it), open or click rates (no tracking pixels, by design). Bounces are detected from delivery-failure messages in the thread, so some may be missed.

## Security

Every row is selected by the signed-in user's ID. Filters are validated (strict schema, real dates from 2000 to 2100, known time zones) and passed as query parameters. The endpoint is limited to 60 requests a minute per user.

## Performance and tests

See [BENCHMARKS.md](BENCHMARKS.md). `server/test/analytics.test.ts` covers metric correctness, parity with the Tracking tab's statuses, time-zone date filtering, empty accounts, duplicates, authentication, cross-user isolation and invalid input.

## Check it yourself

Run `npm run demo`, open http://localhost:5173, choose **Explore the demo**, and try each period. Each chart has **Show as table**.
