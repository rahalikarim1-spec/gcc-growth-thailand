# Release runbook: consent + tracking + durable leads

Branch: `feature/consent-tracking-leads` (contains `feature/gtm-install`, `feature/contact-notifications` and the Next.js 16.4.6 security patch). Production today is `claude/gallant-tesla-la9737` @ `39cec02`.

## A. Before deploying (owner actions, nothing here is automated)
1. **Supabase**: create a dedicated project, run `supabase/migrations/20261202000000_leads.sql`, copy Project URL + service-role key (see `docs/lead-pipeline.md`).
2. **Resend**: verify `arabicmarket.asia`, add DKIM/SPF/DMARC DNS records, create a sending API key.
3. **Hostinger environment variables** (server-side; add before the build):
   `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `LEAD_HASH_SECRET`, `REPLAY_SECRET`, `RESEND_API_KEY`, `CONTACT_NOTIFY_TO`, `CONTACT_NOTIFY_FROM`, optional `AUDIT_WEBHOOK_URL`, and `NEXT_PUBLIC_SITE_URL=https://arabicmarket.asia`. Public values (`NEXT_PUBLIC_*`) are inlined at build time, so they must exist before the build.
4. **GTM**: configure the container exactly as in `docs/gtm-configuration.md` (workspace + Preview, do not publish yet). Provide the GA4 Measurement ID; confirm the Clarity project website.
5. **Cron job** (after deploy): every 10 minutes `curl -fsS -X POST -H "Authorization: Bearer $REPLAY_SECRET" https://arabicmarket.asia/api/internal/replay/`.

## B. Deploy
1. Approve the final report, then merge `feature/consent-tracking-leads` into `claude/gallant-tesla-la9737` and push. Hostinger builds with `npm run build` (= `next build --webpack`, Next.js 16.4.6).
2. Smoke tests on https://arabicmarket.asia: `/`, `/th/`, `/ar/` load; `/en/services/` → 308 → `/services/`; `/sitemap.xml` lists 75 URLs; `/robots.txt`; consent banner appears once, Accept/Reject/Manage work in all three languages; footer "Cookie settings" reopens it.
3. GTM Preview on the live site (steps in `docs/gtm-configuration.md` §6), then **publish the GTM workspace**.
4. Submit **one approved test lead**; confirm: success message, a row in `public.leads` (statuses `accepted`), the email in `wadhah@arabicmarket.asia` with Reply-To, `generate_lead` once in GA4 DebugView. Then run the replay curl once and expect `{"ok":true,"claimed":0,...}`.
5. Watch the Hostinger Node log for `[audit] lead NOT stored`, `[audit] delivery problem` or `misconfigured` for the first day.

## C. Rollback (fastest first)
| Problem | Action | Data loss |
|---|---|---|
| Tracking/consent misbehaves | Set `NEXT_PUBLIC_GTM_ID=` (empty) and redeploy: GTM and the dataLayer events stop; or pause/rollback the GTM container version (GTM → Versions) with no deploy at all | none |
| Lead storage misbehaves | Unset `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` and redeploy: the form uses direct Resend/webhook delivery (stored=false); rows already in Supabase are kept | none |
| Email misbehaves | Unset `RESEND_API_KEY` (webhook-only), or fix the sender/DNS; pending leads are replayed automatically | none |
| Anything else | Redeploy the previous commit `39cec02` on `claude/gallant-tesla-la9737` (`git revert -m 1 <merge-commit>`); env vars can stay | leads already stored stay in Supabase |

Leads are never deleted by the application; a database trigger blocks `DELETE`.
