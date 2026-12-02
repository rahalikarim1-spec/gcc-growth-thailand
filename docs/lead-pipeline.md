# Lead pipeline: Contact form → API → Supabase → Resend

```
browser form ──POST /api/audit──▶ validate ▶ spam/rate checks ▶ INSERT lead (Supabase, unique submission_id)
                                                           └▶ then: Resend email  +  optional webhook
                                                              each outcome written back to the lead row
replay job (cron) ──POST /api/internal/replay──▶ retries due notifications with backoff
```

* **Stored before notified.** The visitor sees success once the lead is saved (`stored: true`). A failed email never loses the lead; it is retried (1, 5, 15, 60, 180, 360, 720, 1440 minutes), then flagged `failed` with `next_retry_at = null` for manual follow-up.
* **`generate_lead`** (dataLayer) fires only when the API returns `stored: true`.
* **Fallback.** If Supabase is not configured or unreachable the old direct path is used (Resend/webhook, in-memory idempotency): the visitor still gets an answer, `stored` is `false`, no `generate_lead`, and the problem is logged as `lead NOT stored`.
* **Idempotency.** `submission_id` is unique (one per form page view). A retry returns the existing row and only re-sends channels that have not been accepted. Resend also receives `Idempotency-Key: audit-<submission_id>` (24 h).
* **Spam.** Honeypot, 32 KB body cap, server validation + clipping, 5 submissions / 10 min per client (in-memory, plus database-backed by HMAC'd IP when `LEAD_HASH_SECRET` is set). Retries of an already-stored lead are exempt.
* **Privacy.** The client IP is only stored as an HMAC. Logs contain outcome codes and the random submission id, never keys, URLs or visitor data. Nothing personal is sent to GA4, GTM or Clarity.
* **Never deleted.** A database trigger blocks `DELETE` on `leads`. An intentional erasure needs `select set_config('app.allow_lead_delete','on',true);` in the same transaction.

## Environment variables (server-side, never `NEXT_PUBLIC_`)
| Variable | Needed for | Secret |
|---|---|---|
| `SUPABASE_URL` | database storage (`https://<project-ref>.supabase.co`) | no |
| `SUPABASE_SERVICE_ROLE_KEY` | database storage (server only; bypasses RLS) | **yes** |
| `LEAD_HASH_SECRET` | HMAC of client IPs (any long random string) | **yes** |
| `REPLAY_SECRET` | authorises `/api/internal/replay` (404 when unset) | **yes** |
| `RESEND_API_KEY`, `CONTACT_NOTIFY_TO`, `CONTACT_NOTIFY_FROM` | email notification | key: **yes** |
| `AUDIT_WEBHOOK_URL` | optional CRM/automation webhook | treat as secret |

## One-time Supabase setup (dedicated project)
1. Create the project (region close to your visitors, e.g. Singapore), enable 2-factor authentication on the account.
2. SQL editor → run `supabase/migrations/20261202000000_leads.sql`.
3. Project settings → API: copy the **Project URL** and the **service role / secret key** into the hosting environment (never into git or the browser).
4. Leave the anon/publishable key unused: RLS is on, no policies exist, and `anon`/`authenticated` have no grants.
5. Check: `select count(*) from public.leads;` works in the SQL editor; the app can insert (submit a test lead after approval).

## One-time Resend setup
1. Add and verify the `arabicmarket.asia` domain (DKIM records; merge SPF into the existing single SPF record; add `_dmarc` with `p=none` to start).
2. Create an API key restricted to sending for that domain → `RESEND_API_KEY`.
3. `CONTACT_NOTIFY_TO=wadhah@arabicmarket.asia`, `CONTACT_NOTIFY_FROM=ArabicMarket <notifications@arabicmarket.asia>`.

## Replay job (Hostinger → Advanced → Cron jobs, every 10 minutes)
```
curl -fsS -X POST -H "Authorization: Bearer $REPLAY_SECRET" https://arabicmarket.asia/api/internal/replay/
```
Response: counts only, e.g. `{"ok":true,"claimed":1,"delivered":1,"stillPending":0,"exhausted":0}`. Check unresolved leads any time:
```sql
select created_at, submission_id, email_status, email_attempts, email_last_error, webhook_status, next_retry_at
from public.leads where email_status <> 'accepted' or webhook_status in ('pending','failed') order by created_at;
```
