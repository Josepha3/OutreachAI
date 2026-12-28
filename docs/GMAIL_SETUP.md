# Gmail setup and manual test

Real sending is optional. Without these settings the app works as before and
only simulated sending is offered. Everything here is free on Google's standard
tier: **do not add a billing account**.

Google facts below were checked on 24 December 2026. Console labels change; if
one differs, look for the nearest match.

## 1. Google Cloud (in your browser)

1. Open https://console.cloud.google.com, sign in, and create a project named `OutreachAI`.
2. Go to **APIs & Services > Library**, search **Gmail API**, and click **Enable**.
3. Open **Google Auth Platform** (search for it) and click **Get started**.
   App name `OutreachAI local`, your email for support and contact, audience **External**.
4. **Data Access > Add or remove scopes**. Add `openid`,
   `.../auth/userinfo.email` and `.../auth/gmail.send`. For optional reply tracking
   also add `.../auth/gmail.metadata` (see [PHASE8.md](PHASE8.md)). Save.
5. **Audience**: leave the publishing status as **Testing**. Under **Test users**,
   add the Gmail address you will send from.
6. **Clients > Create client**. Type **Web application**. Under **Authorized
   redirect URIs** add exactly:

   ```
   http://localhost:5173/api/gmail/callback
   ```

   Copy the client ID and client secret right away (the secret may not be shown
   again). Do not put any downloaded JSON file in the project folder.

## 2. Your `.env` (Ubuntu)

```bash
cd ~/outreachai
openssl rand -base64 32        # this is TOKEN_ENCRYPTION_KEY
code .env
```

```
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
TOKEN_ENCRYPTION_KEY=...
```

Set all three or none. Keep the key: if it changes, you must reconnect Gmail.
`.env` is ignored by Git. Restart `npm run dev` after editing it.

## 3. Testing mode and publishing

| Situation | What Google does |
|---|---|
| External, **Testing** | Only listed test users (up to 100). The refresh token **expires after 7 days**, so you must reconnect weekly. |
| **In production**, unverified | Anyone can try, after an "unverified app" warning, up to 100 users over the project's lifetime. |
| **In production**, verified | No warning or cap. |

`gmail.send` is a **sensitive** scope. Verification for other people needs a
homepage and privacy policy on a domain you own, verified in Search Console, a
demo video of the consent flow, and a justification for the scope. It does not
need the paid security assessment that applies to restricted scopes, such as
reading mail. Reply tracking uses the restricted `gmail.metadata` scope; see
[PHASE8.md](PHASE8.md) before offering it to anyone else.

Google's audience documentation also describes a personal mode, limited to the
account that created the app, without the 7-day expiry, that cannot be changed
later. If your console offers it, read that warning first.

To offer this app to others you would also need HTTPS hosting and an updated
redirect URI, neither of which this project has.

Sources:
[OAuth 2.0 overview](https://developers.google.com/identity/protocols/oauth2),
[app audience](https://support.google.com/cloud/answer/15549945),
[verification requirements](https://support.google.com/cloud/answer/13464321),
[Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes),
[Gmail quotas](https://developers.google.com/gmail/api/reference/quota).

## 4. Manual test checklist

Use only a recipient you control (a second address of yours). Add it as a
contact and select it on the Ranking tab. Use `http://localhost:5173`, not
`127.0.0.1`.

- [ ] Drafts > **Connect Gmail**. Choose your test user. The unverified-app warning is expected.
- [ ] The first consent screen offers only your email address and sending mail.
- [ ] The app shows "Connected as" with the right address.
- [ ] Generate, read and **Approve** a draft to your test recipient.
- [ ] **Send with Gmail…** shows the correct From, To, Subject and Message.
- [ ] **Cancel** sends nothing. Then send it for real.
- [ ] Exactly one email arrives. Check subject, line breaks, accents and your name.
- [ ] It is in Gmail's Sent folder, and in "Real emails" with a message id.
- [ ] Double-click **Send real email** on a new draft: still one email.
- [ ] Reload during a send: no second email.
- [ ] A second draft to the same person asks "Send to them again".
- [ ] Edit an approved draft: the send button disappears until you approve again.
- [ ] A sample contact (`.example` address) is refused.
- [ ] Simulated send still works and nothing arrives.
- [ ] Untick the send permission while connecting: not connected, with an explanation.
- [ ] Remove OutreachAI at https://myaccount.google.com/connections, wait for the
      access token to expire (about an hour) or restart after running
      `docker compose exec db psql -U outreach -d outreachai -c "UPDATE gmail_connections SET access_expires_at = now()"`,
      then send: "Reconnect", nothing sent.
- [ ] Reconnect, then Disconnect.
- [ ] Optional, uncertain delivery: turn off Wi-Fi just after clicking send. The
      result depends on timing: "Not sent" or "Delivery uncertain". For the
      latter, check your Sent folder before answering.
- [ ] `git status` shows no `.env` or credential file.
