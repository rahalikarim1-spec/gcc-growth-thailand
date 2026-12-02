# Wadhah Belhassen — GCC Market Entry & Growth Consultant

Next.js 16 (App Router) · TypeScript · Tailwind CSS 4 · EN + TH · deployable to Vercel.

## Run

```bash
npm install
npm run dev          # http://localhost:3000  → English at /, Thai at /th/, Arabic at /ar/
npm run lint && npm run typecheck && npm run build
```

Environment (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_CONTACT_EMAIL` / `_PHONE` / `_WHATSAPP` | Optional overrides of the built-in public contact details (build-time). |
| `NEXT_PUBLIC_GTM_ID` | Google Tag Manager container (default `GTM-KMR9H88J`; empty string disables GTM). Production builds only. |
| `NEXT_PUBLIC_SITE_URL` | Canonical origin for canonicals, hreflang, sitemap, JSON-LD. Defaults to `https://arabicmarket.asia` (or `VERCEL_PROJECT_PRODUCTION_URL` on Vercel). |
| `RESEND_API_KEY` | **Secret, server-only.** Enables the Resend email notification for form submissions. |
| `CONTACT_NOTIFY_TO` / `CONTACT_NOTIFY_FROM` | Recipient(s) (comma-separated, max 5) and sender (`Name <addr>`) of the notification. Required whenever `RESEND_API_KEY` is set; the sender domain must be verified in Resend. |
| `AUDIT_WEBHOOK_URL` | Optional webhook for leads (Zapier/Make/n8n/CRM), still forwarded when email is configured. With neither email nor webhook configured in production the form shows an error rather than silently dropping leads. |

## Architecture

```
src/
  app/
    [lang]/                 layout (html lang, fonts, header/footer), home, services, industries, contact, insights, OG image
    api/audit/route.ts      validates + forwards the audit form
    sitemap.ts robots.ts icon.svg
  components/               Header(+Client), MegaMenu, LanguageSwitcher, Hero, MarketFlow, TeamDiagram, MedicalFeature,
                            IndustryCard, ServiceCard, ProcessStep, DataInsight, Related{Services,Industries}, FAQ,
                            Breadcrumbs, CTASection, AuditForm, JsonLd, RichText, PageHero, Footer
  content/                  ALL copy. types.ts defines the Dictionary; en/ and th/ implement it.
  lib/                      i18n (locales), routes (slugs + internal-link graph), seo (metadata/hreflang), site, links, audit
```

- **Content is separate from UI.** Each locale implements `Dictionary` (`content/types.ts`); TypeScript fails the build if a locale is missing a page or field.
- **Internal links in copy** use `[anchor](service:slug)` / `[anchor](industry:slug)` / `[anchor](page:contact)` markup, resolved per-locale by `RichText`.
- **Link graph** (service ↔ industry ↔ related) lives in `lib/routes.ts`, not in components.
- **Static generation**: every page is prerendered via `generateStaticParams`; unknown locales/slugs 404.
- **Trailing slashes** are on (`trailingSlash: true`), matching the specified URLs and canonicals.

### Arabic (`/ar/`) and RTL

Arabic is a first-class locale: `locales = ["en","th","ar"]`, `localeMeta.ar.dir = "rtl"`, content in `content/ar/` (same `Dictionary` shape as EN/TH). `[lang]/layout.tsx` sets `<html lang dir>` and loads IBM Plex Sans Arabic (unicode-range, only fetched when Arabic text is present).

- Components use logical properties (`ms-/me-/ps-/pe-/start-/end-/border-s`). Directional icons are mirrored globally under `html[dir="rtl"]` in `globals.css`; the hero image and its scrims are mirrored so the face stays toward the copy.
- Latin-only inputs (URL, email, phone) use `.field-ltr`. The GCC map SVG is pinned `direction: ltr`.
- Arabic typography rules (`html[lang="ar"]`): taller line-height, no letter-spacing (it breaks Arabic joining), no mono/uppercase eyebrow.
- Hreflang (`en`, `th`, `ar`, `x-default`), sitemap alternates and the language switcher pick locales up automatically. The Open Graph image is Latin-only (no Arabic font is bundled for it).

### Contact channels and the audit form

Public contact details (email `wadhah@arabicmarket.asia`, phone `+66 61 484 4275`, WhatsApp `66614844275`) are defined once in `lib/site.ts` (`contactChannels`, `getContactLinks()`); each can be overridden at build time by `NEXT_PUBLIC_CONTACT_EMAIL` / `NEXT_PUBLIC_CONTACT_PHONE` / `NEXT_PUBLIC_CONTACT_WHATSAPP`. The footer, contact page, form error panel and the `Person` / `ProfessionalService` JSON-LD (`email`, `telephone`) all read from that one place; phone labels live in `footer.phone` per locale. The form posts to `/api/audit`, which forwards to `AUDIT_WEBHOOK_URL`. If that is unset, production returns 503 and the form shows an error with the contact channels, so leads are never silently lost. **Set `AUDIT_WEBHOOK_URL` before launch.**

### Form delivery (`/api/audit`, `lib/notify.ts`)

- **Email (Resend, plain HTTPS, no SDK):** every valid submission produces one notification with all form fields, the language, and the time in UTC and Asia/Bangkok. Subject is fixed; Reply-To is set only when the visitor's contact is a valid email; visitor text only ever appears in the body (HTML-escaped; control and bidi characters stripped).
- **Success rules:** if `RESEND_API_KEY` is set, the visitor sees success only when Resend returns 2xx; the webhook is still attempted. If email is not configured, behaviour is unchanged: success iff the webhook accepts. If email is accepted but the webhook failed, the visitor sees success and a warning is logged (the email is the record). If the email fails the visitor sees the error panel (form data is kept).
- **Retries and duplicates:** the form sends one `submissionId` per page view. The server remembers which channel accepted it (24 h, in memory) and a retry only re-sends channels that have not yet accepted; Resend also gets an `Idempotency-Key`. There are no automatic server-side retries.
- **Abuse protection:** honeypot field, 32 KB body cap, server-side validation and field clipping, and 5 accepted submissions per IP per 10 minutes (in memory; skipped if the proxy sends no client address).
- **Logging:** outcome codes and the random submission id only. Never the API key, webhook URL, or visitor data.
- **Known limits / next steps:** the idempotency ledger and rate limiter live in process memory (reset on restart; single instance). For durable lead storage add a small store (e.g. Postgres/SQLite/KV or a Google Sheet via the webhook) and write the lead *before* sending, so a failed email can be replayed.
- **Tests:** `node --test "tests/*.test.mjs"` (Node 22+, no network; Resend and the webhook are mocked).

### Structure notes

Eight services (Local SEO & Google Maps added), eleven industries (Education, Professional Services and B2B & Exporters added), a `/how-it-works/` page, and Bahrain in the six GCC markets.

### URL architecture

English is the default locale and has **no prefix** (`/`, `/services/`, `/industries/restaurants/`); Thai is `/th/...` and Arabic `/ar/...`. Internally every page still lives under `src/app/[lang]/`; `next.config.ts` rewrites unprefixed URLs to `/en/...` and 308-redirects legacy `/en/...` URLs to their unprefixed equivalent. Always build links with `localePath(locale, path)` (never hard-code `/en`). Trailing slashes stay on (`trailingSlash: true`). There is no geo/IP/browser-language redirect: the root is always English.

### Tracking (Google Tag Manager)

GTM is the only tracking code in the repo; GA4, Microsoft Clarity and any ads tags are configured inside the container, not in code. `lib/tracking.ts` holds the container ID and the Consent Mode defaults; `GoogleTagManager.tsx` renders the inline loader as the first author-controlled element of `<head>` plus the `<noscript>` iframe as the first child of `<body>` (both from `[lang]/layout.tsx`); `GtmRouteEvents.tsx` pushes a `virtual_page_view` dataLayer event on every client-side navigation, including language switches (the first page view is the container's own).

- **Consent Mode v2** defaults are pushed before the container loads: advertising signals (`ad_storage`, `ad_user_data`, `ad_personalization`) denied everywhere; `analytics_storage` denied in the EEA, UK and Switzerland and granted elsewhere. There is no consent banner yet: a future one must call `gtag("consent", "update", {...})` (or use a GTM consent template). Change the defaults in `lib/tracking.ts` only.
- **GTM setup** (inside the container): fire the Google tag on *Initialization/All Pages*, and add a *Custom Event* trigger `virtual_page_view` for SPA page views (variables available: `page_path`, `page_location`, `page_title`, `page_language`). Do not also enable GTM's *History Change* trigger for the same tag, or navigations are counted twice.

## SEO implementation

Per page: unique `<title>` + description, canonical, `hreflang` (`en`, `th`, `ar`, `x-default`), Open Graph + Twitter. JSON-LD: `Person`, `ProfessionalService`, `WebSite` (home); `Service` + `BreadcrumbList` + `FAQPage` (service pages — FAQ is visible `<details>` content); `WebPage` + `BreadcrumbList` (industries); `BreadcrumbList` on hubs. No `Organization` schema (no registered entity/address is claimed).
Pages now include `/about/` (ProfilePage + Person) and `/industries/restaurants/` (flagged HOT via `HotBadge`; per-vertical "optimises for" line comes from `IndustryPage.model`).
`/insights/` is `noindex` and excluded from the sitemap until verified research exists.

## Content rules baked in

No invented clients, logos, testimonials, awards, statistics, local offices or Thailand/Malaysia client claims. Clinic pages carry a responsibility split and no outcome guarantees. `DataInsight` renders a "Verified data pending" state unless given a `value` + `source`.

## Positioning & geography

Brand: **Wadhah Belhassen — GCC Market Entry & Growth Consultant**, helping businesses in Thailand and Malaysia (umbrella: Southeast Asia) build measurable customer acquisition channels across GCC and Arabic-speaking markets.

- Geography hierarchy in copy: Southeast Asia → Thailand & Malaysia → city examples (Bangkok, Kuala Lumpur, Phuket, Penang, Langkawi) only where they add meaning (restaurants/hotels/travel).
- Market entry means **digital** market entry. Company formation, legal, tax, licensing and regulatory work are explicitly out of scope (stated on the market-entry page, services hub and footer).
- Services (7): GCC Market Entry · Market Intelligence · Arabic Localization · Google Ads & Acquisition · Arabic SEO & AI Search Visibility · Landing Pages & CRO · Analytics, Tracking & Measurement. `customer-journey-optimization` was retired and 308-redirects to `arabic-localization` (see `next.config.ts`).
- `SEA_MARKETS` in `src/lib/routes.ts` reserves `/thailand/` and `/malaysia/` for future market pages (not routed yet; add only with real search demand). Singapore/Indonesia can be added to the same list.
