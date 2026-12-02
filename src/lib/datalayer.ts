/**
 * The site's dataLayer contract. GTM is the only consumer; GA4, Clarity and any other tag are wired up inside the
 * container. Events carry NO personal data: parameter names are allow-listed and values that look like an email address
 * or phone number are dropped, so a future mistake cannot leak visitor details into GA4, GTM or Clarity.
 *
 *   virtual_page_view  client-side navigation (the first page view is the container's own)   page_path, page_location, page_title
 *   form_start         first interaction with the contact form                                  form_id
 *   form_error         validation or submission failure                                         form_id, error_type, error_fields
 *   generate_lead      lead PERSISTED in the database (server-confirmed, never before)          form_id, lead_source
 *   click_phone / click_email / click_whatsapp   contact link clicks (no number/address sent)   link_location
 *   cta_click          clicks on call-to-action buttons                                         cta_text, cta_location, cta_destination
 *   consent_update     consent choice changed (lib/consent.ts)                                  consent_analytics, consent_marketing
 *
 * Every event also carries `page_language` (en | th | ar).
 */
export type TrackingEvent =
  | "virtual_page_view" | "form_start" | "form_error" | "generate_lead"
  | "click_phone" | "click_email" | "click_whatsapp" | "cta_click";

const ALLOWED = new Set([
  "page_path", "page_location", "page_title", "form_id", "lead_source", "error_type", "error_fields",
  "link_location", "cta_text", "cta_location", "cta_destination",
]);
const LOOKS_PERSONAL = /@|\+?\d[\d\s().-]{6,}/;

export type EventParams = Record<string, string | number | boolean | undefined>;

/** Returns only allow-listed, non-personal parameters. Exported for tests. */
export function sanitizeParams(params: EventParams): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(params)) {
    if (!ALLOWED.has(k) || v === undefined) continue;
    if (typeof v === "string") {
      const s = v.trim().slice(0, 100);
      if (!s || LOOKS_PERSONAL.test(s)) continue;
      out[k] = s;
    } else out[k] = v;
  }
  return out;
}

export function pushEvent(event: TrackingEvent, params: EventParams = {}) {
  if (typeof window === "undefined") return;
  (window.dataLayer ??= []).push({ event, ...sanitizeParams(params), page_language: document.documentElement.lang });
}
