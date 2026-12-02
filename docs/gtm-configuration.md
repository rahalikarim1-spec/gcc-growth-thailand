# GTM configuration (container GTM-KMR9H88J)

The site only loads GTM, pushes consent signals and `dataLayer` events. Everything else (GA4, Microsoft Clarity) is configured **inside the container** as below. Nothing here needs a code change. Do it in a **workspace**, test in **Preview**, then publish.

## 0. Container settings
Admin → Container settings → tick **Enable consent overview**. (Consent Mode v2 is already initialised by the site: all non-essential signals are `denied` until the visitor chooses.)

## 1. Data Layer Variables (Variables → User-defined → *Data Layer Variable*, version 2)
`DLV - page_language` → `page_language`, `DLV - page_path` → `page_path`, `DLV - page_location` → `page_location`, `DLV - page_title` → `page_title`, `DLV - form_id` → `form_id`, `DLV - lead_source` → `lead_source`, `DLV - error_type` → `error_type`, `DLV - error_fields` → `error_fields`, `DLV - link_location` → `link_location`, `DLV - cta_text` → `cta_text`, `DLV - cta_location` → `cta_location`, `DLV - cta_destination` → `cta_destination`.

## 2. Google tag (GA4) — once you have the Measurement ID (`G-XXXXXXXXXX`)
* **Tag**: type *Google tag*, Tag ID = your `G-…`. **Trigger**: *Initialization – All Pages*.
* **Configuration settings** → add parameter `send_page_view` = `false` (page views are sent by the two tags in §3, so GA4 never double counts).
* **GA4 property → Admin → Data streams → (web stream) → Enhanced measurement → ⚙** : **turn OFF "Page changes based on browser history events"** (our `virtual_page_view` replaces it; leaving it on duplicates every in-app navigation). Leave the other options as you prefer (disable "Form interactions" if you want only our `form_*` events).
* Consent: Google tags carry built-in consent checks (`analytics_storage`); no extra setup. Verify in the tag's **Consent Settings** that it shows *analytics_storage* as required.

## 3. Page views — exactly one tag fires per page
| Tag (type *GA4 Event*, configuration tag = the Google tag above) | Event name | Parameters | Trigger |
|---|---|---|---|
| `GA4 – page_view (first load)` | `page_view` | `language` = `{{DLV - page_language}}` | **Page View → All Pages** |
| `GA4 – page_view (in-app navigation)` | `page_view` | `page_location` = `{{DLV - page_location}}`, `page_title` = `{{DLV - page_title}}`, `language` = `{{DLV - page_language}}` | **Custom Event** `virtual_page_view` |

Do **not** create a *History Change* trigger. The first page view is the container's own; every later route change (including switching language) pushes `virtual_page_view` exactly once.

## 4. Conversion and interaction events
Create one *GA4 Event* tag per row (or one tag with event name `{{Event}}` and a Custom Event trigger using regex `^(form_start|form_error|click_phone|click_email|click_whatsapp|cta_click)$` for everything except `generate_lead`).

| Trigger (Custom Event) | GA4 event name | Parameters |
|---|---|---|
| `generate_lead` | `generate_lead` | `form_id`, `lead_source`, `language` |
| `form_start` | `form_start` | `form_id`, `language` |
| `form_error` | `form_error` | `form_id`, `error_type`, `error_fields`, `language` |
| `click_phone` / `click_email` / `click_whatsapp` | same name | `link_location`, `language` |
| `cta_click` | `cta_click` | `cta_text`, `cta_location`, `cta_destination`, `language` |

* `generate_lead` is pushed **only after the lead is saved in the database** (the API answers `stored: true`). Mark it as a **key event** in GA4 (Admin → Events).
* GA4 → Admin → **Custom definitions** → create *event-scoped* dimensions for the parameters you want in reports (`language`, `form_id`, `error_type`, `link_location`, `cta_location`, `cta_text`).
* No event ever contains a name, email address, phone number, message or company. Do **not** add variables that read form fields or link text/URLs.

## 5. Microsoft Clarity (Project ID `zmuxylfdm4`)
1. In Clarity → project **Settings → Overview**, confirm the project's website is **https://arabicmarket.asia** (the ID is still "pending confirmation of the associated website").
2. GTM → Tags → New → **Community Template Gallery → "Microsoft Clarity Official"**, Project ID `zmuxylfdm4`.
3. **Triggers**: *Page View → All Pages* **and** Custom Event `consent_update` (so recording starts as soon as a visitor accepts, without a reload). Firing option: **Once per page**.
4. **Consent Settings → Additional consent checks → Require additional consent for tag to fire**: `analytics_storage`.
5. The site also hands the choice to Clarity's own API (`clarity('consentv2', …)`, and `clarity('consent', false)` on full withdrawal) when that API exists. Check Clarity's current Consent API / Consent Mode documentation before launch (see "Remaining risks" in the release report).
6. Clarity masks inputs by default; in Clarity → Settings → **Masking**, keep *Strict* or at least mask the contact form so typed personal data is never recorded.

## 6. Test before publishing (GTM → Preview → https://arabicmarket.asia)
1. First visit: Tag Assistant → **Consent** tab shows `analytics_storage`, `ad_storage`, `ad_user_data`, `ad_personalization` = **Denied** (default). GA4 and Clarity tags show *Not fired / blocked by consent*.
2. Click **Accept all** in the banner: a `consent_update` event appears, signals turn **Granted**, GA4 and Clarity fire.
3. Click through pages and switch language: each navigation shows **one** `virtual_page_view` and **one** `page_view` hit (GA4 DebugView), never two.
4. Submit the contact form (test lead): `form_start`, then `generate_lead` once; no personal data in any event's parameters.
5. Reload: the banner stays hidden and consent is restored before the container initialises (Consent tab shows the stored values on *Container Loaded*).
6. Footer → **Cookie settings** → **Reject all**: signals turn Denied, `_ga*` and `_clck/_clsk` cookies are removed, no new hits are sent.
7. Publish the workspace, then repeat step 1–3 on the live site.
