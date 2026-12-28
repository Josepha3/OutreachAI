# Phase 8: reply tracking, follow-ups and automation

**What has and has not been verified.** Automated tests use a fake Google. The
two n8n workflows were imported and run by hand with n8n 2.49.9 (installed from
npm) against this API with Gmail switched off. **Real Gmail reply detection, the
Docker n8n image, and the timed schedules have not been run.** The checklist at
the end does that.

## 1. Setup on Windows 11 with WSL2 Ubuntu

In the Ubuntu terminal (Docker Desktop running):

```bash
cd ~/outreachai
git fetch origin
git switch phase-8
npm ci
docker compose up -d --wait
npm run db:setup          # applies 007_tracking.sql, keeps your data
npm run typecheck && npm test && npm run build
npm run dev               # http://localhost:5173
```

Your existing `.env` keeps working. The only new variable is optional
(`AUTOMATION_TOKEN`, for n8n). Ollama setup is unchanged.

### Google Cloud: one new permission

Open **Google Auth Platform > Data Access > Add or remove scopes**, add
`https://www.googleapis.com/auth/gmail.metadata`, and save. Then in the app:
Drafts > Gmail box > **Enable reply tracking**.

## 2. Permissions and privacy

| Permission | Why | Required |
|---|---|---|
| `openid email` | Know which account is connected | yes |
| `gmail.send` | Send the email you approved | yes |
| `gmail.metadata` | See whether anyone answered: headers, labels, thread ids | no |

`gmail.metadata` is the narrowest scope that can list mailbox changes and read
threads. It **cannot read message text or attachments**. Google grants it for the
whole mailbox; this app requests only:

- the profile's history id (where to resume from),
- the list of thread ids that changed since then,
- headers (From, Subject, Message-ID, automatic-reply markers) of threads **it sent**.
  Subject is read only to tell a delivery delay from a bounce, and is not stored.

Ids of unrelated threads appear briefly in the change list and are discarded.
Nothing from unrelated mail is stored. From replies it stores only the sender's
address and name, time, and kind. No mail content reaches any AI model, so text
in a reply cannot inject instructions into a follow-up.

Decline it, or choose **Switch to sending only**, and sending works as before.
Existing connections do not gain the permission by themselves.

### Google verification

`gmail.metadata` is a **restricted** scope. For your own use, keep the app in
**Testing** (up to 100 listed users; the refresh token expires every 7 days, so
reconnect weekly). Offering it publicly would need Google's verification and,
because this server stores restricted-scope data, an annual third-party security
assessment, which normally costs money. Check Google's current rules before
planning a public launch:
[Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes),
[restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

## 3. How syncing works

```
Sync now (or n8n)
  1. take a 2-minute lease for this user
  2. record a conversation for every sent email that lacks one (covers Phase 7)
  3. ask Gmail what changed since the saved history id; flag those conversations
     (no id, expired id or a different account: flag all)
  4. save the new history id
  5. read up to 100 flagged threads, store new replies, clear the flag
```

The flags are stored before threads are read, so an interrupted run resumes
without losing or duplicating anything. `UNIQUE (user_id, gmail_message_id)`
stops duplicate replies whatever the application does.

| Message in the thread | Treated as |
|---|---|
| Has the SENT or DRAFT label, or is from your address | yours, not a reply |
| From mailer-daemon or postmaster | bounce (a "delay" notice is ignored) |
| `Auto-Submitted`, auto `Precedence` or `X-Autoreply` headers | automatic answer, not a reply |
| Anything else | reply |

| Problem | What happens |
|---|---|
| Rate limit or Google outage | Stops as "partial"; the next sync continues |
| Access token expired | Refreshed automatically |
| Access revoked | Asks you to reconnect |
| Permission removed | Tracking turns off; sending still works |
| Thread deleted | Marked unavailable |

**Speed against real Gmail** is set by Google's quota, not by this app: reading
a thread costs 40 units. At a 6,000 units per minute per user limit (check the
figure in your Cloud console) that is about 150 threads a minute, so a first sync
of 1,000 conversations would take 7 minutes or more, across several runs.
Later syncs read only threads that changed.

## 4. Statuses and follow-ups

One function decides the status. The first rule that matches wins:

| Status | Meaning |
|---|---|
| Uncertain delivery | An email may or may not have been sent. Settle it on Drafts |
| Closed | You closed it |
| Replied | A real reply arrived |
| Bounced | The address did not accept it |
| Follow-up drafted | A follow-up is waiting for your review |
| Follow-up due | Nobody answered within your interval (default 7 days, 1 to 60) |
| Awaiting reply | None of the above |

You can postpone, dismiss, restore, close and reopen. At most **two** follow-ups
per conversation. A follow-up:

1. is written only when you click **Draft follow-up**, after a live reply check,
   and dropped if a reply arrives while the model writes;
2. uses your verified resume, your goal and the original approved text, and is
   refused if it claims a conversation that did not happen;
3. must be approved by you; simulated send and regenerate are off for it;
4. is checked against Gmail again just before sending, and stopped if they
   replied or if Gmail cannot be checked;
5. is sent in the same Gmail thread, once, with no automatic retry.

## 5. n8n (optional)

n8n only calls `POST /internal/automation/run` with a token. It gets counts back,
never mail, addresses or Gmail tokens. It cannot draft or send anything.
**Sync now** works without it.

| Workflow | When | Does |
|---|---|---|
| `n8n/sync-replies.json` | every 30 minutes | syncs every user with tracking on |
| `n8n/follow-up-check.json` | 09:00 daily (America/New_York) | counts due follow-ups, recovers abandoned sends, deletes run records older than 30 days |

Setup:

1. `openssl rand -hex 32`, then put `AUTOMATION_TOKEN=<that value>` in `.env`
   and restart `npm run dev`.
2. Docker Desktop: **Settings > Resources > Network > Enable host networking**,
   then apply and restart.
3. `docker compose --profile automation up -d`
4. Check the container can reach the API (expect `401 Unauthorized`):
   `docker compose exec n8n wget -S -O- --post-data= http://127.0.0.1:4000/internal/automation/run`
5. Open http://localhost:5678 and create the local owner account.
6. `docker compose exec n8n n8n import:workflow --separate --input=/workflows`
7. In n8n: **Credentials > Create > Header Auth**. Credential name
   `OutreachAI automation`, header Name `Authorization`, Value `Bearer <token>`.
8. Open each workflow, choose that credential in **Ask OutreachAI**, save, run it
   by hand, then **Publish** it.

Both the app (`npm run dev`) and Docker must be running for a schedule to work.

Safety: each call carries a run key, so a retry returns the first result; one run
per job at a time (database constraint); a run stuck over 15 minutes is marked
failed. Results are in the `workflow_runs` table. With no token the endpoint
answers 404.

**Licence:** n8n is source-available under its Sustainable Use License, not open
source. Self-hosting for personal or internal use is free; offering n8n to others
as a service is not allowed.

## 6. Database (migration 007)

| Table | Holds | Key constraint |
|---|---|---|
| `conversations` | one per Gmail thread you started | unique per user, account and thread |
| `replies` | sender, time, kind | unique per user and Gmail message id |
| `gmail_sync_state` | history id, lease, last result | one per user |
| `follow_up_settings` | interval in days | 1 to 60 |
| `workflow_runs` | job, run key, counts | unique run key; one running per job |

It also adds `gmail_connections.can_track`, `gmail_sends.conversation_id` and
`sent_at`, and `email_drafts.follow_up_of` with a unique index allowing one open
follow-up. Composite foreign keys include `user_id`, so rows cannot point at
another user's data.

Decisions: status is **derived, not stored**, so it cannot fall out of step; a
follow-up is an ordinary draft, so approval and send rules are reused.

## 7. Benchmark

```bash
npm run sync:bench                    # uses the test database
npm run sync:bench -- --latency 100   # pretend each Gmail request takes 100 ms
```

**Synthetic Gmail** (an in-memory fake): this measures the app's database and
parsing work only. Measured on Node 26.15.1, Linux, 2-vCPU Xeon 2.60 GHz, 8 GB,
PostgreSQL 16, no added latency, one run each.

| Conversations | First sync | 10% replied | Full resync | Follow-up check | Gmail requests (first) |
|---|---|---|---|---|---|
| 100 | 329 ms | 23 ms | 159 ms | 5 ms | 101 |
| 500 | 1127 ms | 85 ms | 707 ms | 18 ms | 505 |
| 1000 | 2074 ms | 159 ms | 1340 ms | 45 ms | 1010 |

First sync ran at 300 to 480 threads per second. Every expected reply was found
and resyncing added no duplicates. A first sync of 100, 500 and 1,000 needs 1, 5
and 10 runs. Timings vary from run to run, and real Gmail will be far slower
(section 3).

## 8. Troubleshooting

| Symptom | Check |
|---|---|
| "Enable reply tracking first" | Drafts > Gmail box; leave the permission ticked on Google's screen |
| Google refuses the new permission | Add the scope under Data Access (section 1) |
| "Reconnect your Gmail account" every week | Expected while the Google app is in Testing |
| Sync says partial | Rate limit or a large mailbox; sync again in a minute |
| A reply is not shown | A reply sent as a **new** email, not in the thread, is not detected |
| n8n cannot connect | Host networking (step 2); app running; step 4 |
| n8n gets 401 | Value must be `Bearer ` followed by the exact token |
| n8n gets 404 | `AUTOMATION_TOKEN` is not set, or the app was not restarted |

## 9. Limitations

- A reply that starts a new thread is not detected.
- An uncertain email you mark as sent yourself has no Gmail id, so cannot be tracked.
- Automatic-reply detection relies on headers some systems omit, so an
  out-of-office can count as a reply. That errs towards not following up.
- A reply arriving in the instant between the last check and Gmail accepting a
  follow-up cannot be stopped.
- Threading relies on Gmail's thread id; Gmail may rewrite our Message-ID.
- One server process is assumed. Simulated emails are not tracked.

## 10. Manual verification checklist

Use only addresses you control.

- [ ] `npm run db:setup` succeeds and old contacts, drafts and history remain.
- [ ] Before enabling: status shows "Reply tracking is off" and sending works.
- [ ] Google's consent screen for tracking mentions message metadata, not reading mail.
- [ ] Earlier Phase 7 sends appear on **Tracking** after enabling and syncing.
- [ ] Reply from the recipient, **Sync now**: status Replied, with date.
- [ ] Sync again: still one reply.
- [ ] An out-of-office answer does not mark it Replied (if you can produce one).
- [ ] Send a new email; make it due:
      `docker compose exec db psql -U outreach -d outreachai -c "UPDATE gmail_sends SET sent_at = now() - interval '8 days'"`
- [ ] **Draft follow-up** (Ollama running): read it, approve, send. It arrives in the same thread.
- [ ] Make another due, draft and approve it, reply from the recipient **without
      syncing**, then send: it is refused and nothing arrives.
- [ ] Postpone, dismiss, restore, close and reopen behave as labelled.
- [ ] Switch to sending only: sync is disabled, sending works.
- [ ] The Tracking tab is usable in a narrow window.
- [ ] n8n steps 1 to 8; then check
      `docker compose exec db psql -U outreach -d outreachai -c "SELECT job, status, summary FROM workflow_runs"`
- [ ] `git status` shows no `.env` or credential file.

## Interview questions

**How do you detect replies without reading mail?** The send returns a thread id;
headers and labels in that thread are enough to tell who wrote each message.

**Why history ids instead of polling every thread?** One cheap request says what
changed. Ids expire, so there is a full-check fallback.

**What makes sync safe to interrupt or run twice?** A lease, stored work flags
and a unique constraint on the message id.

**Why does n8n not hold the logic?** Rules stay in one tested place, manual and
scheduled runs behave identically, and n8n never holds mailbox credentials.

### Resume bullets

- Built Gmail reply tracking with the header-only `gmail.metadata` scope,
  incremental history sync and database-level duplicate protection.
- Added human-approved follow-ups with live reply checks before drafting and sending.
- Secured scheduled n8n workflows with token-authenticated, idempotent internal endpoints.
- Benchmarked sync on 1,000 synthetic conversations (about 2 s first pass with a mocked Gmail).

Claim real Gmail reply detection only after section 10 passes.
