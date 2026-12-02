// node --test "tests/*.test.mjs"  — pure logic of the consent store and the dataLayer contract (no browser, no network)
import test from "node:test";
import assert from "node:assert/strict";
import { CONSENT_MAX_AGE_MS, CONSENT_VERSION, parseStoredConsent, toConsentSignals } from "../src/lib/consent.ts";
import { sanitizeParams } from "../src/lib/datalayer.ts";

const NOW = 1_800_000_000_000;
const stored = (o = {}) => JSON.stringify({ v: CONSENT_VERSION, ts: NOW - 1000, analytics: true, marketing: false, ...o });

test("consent signals: analytics and marketing map to the right Consent Mode v2 keys; nothing else granted", () => {
  assert.deepEqual(toConsentSignals({ analytics: false, marketing: false }), {
    analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", personalization_storage: "denied",
  });
  const a = toConsentSignals({ analytics: true, marketing: false });
  assert.equal(a.analytics_storage, "granted"); assert.equal(a.ad_storage, "denied"); assert.equal(a.ad_user_data, "denied");
  const m = toConsentSignals({ analytics: false, marketing: true });
  assert.deepEqual([m.analytics_storage, m.ad_storage, m.ad_user_data, m.ad_personalization], ["denied", "granted", "granted", "granted"]);
});

test("stored consent: valid choices parse; wrong version, bad shape, expired or future timestamps are rejected (-> ask again)", () => {
  assert.deepEqual(parseStoredConsent(stored(), NOW), { v: CONSENT_VERSION, ts: NOW - 1000, analytics: true, marketing: false });
  assert.equal(parseStoredConsent(null, NOW), null);
  assert.equal(parseStoredConsent("not json", NOW), null);
  assert.equal(parseStoredConsent(stored({ v: 99 }), NOW), null);
  assert.equal(parseStoredConsent(stored({ analytics: "yes" }), NOW), null);
  assert.equal(parseStoredConsent(stored({ ts: NOW - CONSENT_MAX_AGE_MS - 1 }), NOW), null);
  assert.notEqual(parseStoredConsent(stored({ ts: NOW - CONSENT_MAX_AGE_MS + 1000 }), NOW), null);
  assert.equal(parseStoredConsent(stored({ ts: NOW + 3_600_000 }), NOW), null);
});

test("dataLayer params: allow-listed keys only; personal-looking values and unknown keys are dropped", () => {
  const out = sanitizeParams({
    form_id: "audit_request", error_fields: "name,company", link_location: "footer", cta_text: "Request Market Audit",
    name: "Aisha", email: "a@b.co", contact: "+66 61 484 4275", message: "hello", company: "Acme",
  });
  assert.deepEqual(out, { form_id: "audit_request", error_fields: "name,company", link_location: "footer", cta_text: "Request Market Audit" });
  assert.deepEqual(sanitizeParams({ cta_text: "a@b.co" }), {}, "email-like value dropped even under an allowed key");
  assert.deepEqual(sanitizeParams({ cta_text: "+66 61 484 4275" }), {}, "phone-like value dropped even under an allowed key");
  assert.deepEqual(sanitizeParams({ page_title: "GA4 and 90 days pilot | Wadhah" }), { page_title: "GA4 and 90 days pilot | Wadhah" });
  assert.equal(sanitizeParams({ cta_text: "x".repeat(300) }).cta_text.length, 100);
  assert.deepEqual(sanitizeParams({ form_id: undefined }), {});
});
