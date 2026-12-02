// Run with: node --test "tests/*.test.mjs"   (Node 22+, built-in type stripping; no network, Resend and the webhook are mocked)
import test from "node:test";
import assert from "node:assert/strict";
import {
  NOTIFY_SUBJECT, buildNotification, createLedger, createRateLimiter, deliverLead, escapeHtml, forwardWebhook,
  parseFrom, parseRecipients, readDeliveryConfig, sendResendEmail,
} from "../src/lib/notify.ts";

const payload = {
  name: "Aisha <b>Al-Test</b>", company: "Clinic & Co", website: "https://example.com", businessType: "Dental clinic",
  targetMarket: "Saudi Arabia", situation: "Working with an agency", contact: "aisha@example.com",
  message: "Hello\r\nBcc: attacker@evil.com\nسلام ‮", locale: "ar",
};
const SECRET = "re_test_SECRET_KEY_123";
const cfgBoth = () => readDeliveryConfig({ RESEND_API_KEY: SECRET, CONTACT_NOTIFY_TO: "wadhah@arabicmarket.asia", CONTACT_NOTIFY_FROM: "ArabicMarket <notifications@arabicmarket.asia>", AUDIT_WEBHOOK_URL: "https://hooks.example.com/abc" });
const cfgEmail = () => readDeliveryConfig({ RESEND_API_KEY: SECRET, CONTACT_NOTIFY_TO: "wadhah@arabicmarket.asia", CONTACT_NOTIFY_FROM: "ArabicMarket <notifications@arabicmarket.asia>" });
const cfgWebhook = () => readDeliveryConfig({ AUDIT_WEBHOOK_URL: "https://hooks.example.com/abc" });

const json = (status, body = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Routes by host: api.resend.com -> resend(), hooks.example.com -> hook(). Records calls. */
function mockFetch({ resend = () => json(200, { id: "em_1" }), hook = () => json(200) } = {}) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const h = new URL(url).host;
    return h === "api.resend.com" ? resend(init) : hook(init);
  };
  f.calls = calls;
  f.count = (host) => calls.filter((c) => new URL(c.url).host === host).length;
  return f;
}
const deliver = (over = {}) => deliverLead({ payload, submissionId: `sub-${Math.random().toString(36).slice(2)}`, config: cfgBoth(), ledger: createLedger(), timeoutMs: 200, ...over });

/** A fetch that never answers until its AbortSignal fires. (AbortSignal.timeout timers are unref'd, so keep the loop alive.) */
function hangingFetch(_url, init) {
  const keepAlive = setTimeout(() => {}, 5000);
  return new Promise((_, reject) => init.signal.addEventListener("abort", () => { clearTimeout(keepAlive); reject(init.signal.reason); }));
}

// ------------------------------------------------------------ configuration
test("config: email enabled only with key + valid TO/FROM; partial config is flagged, not skipped", () => {
  assert.equal(cfgEmail().email.from, "ArabicMarket <notifications@arabicmarket.asia>");
  assert.deepEqual(cfgEmail().email.to, ["wadhah@arabicmarket.asia"]);
  const none = readDeliveryConfig({});
  assert.deepEqual([none.email, none.emailMisconfigured, none.webhookUrl], [null, false, null]);
  assert.equal(readDeliveryConfig({ RESEND_API_KEY: SECRET }).emailMisconfigured, true);
  assert.equal(readDeliveryConfig({ RESEND_API_KEY: SECRET, CONTACT_NOTIFY_TO: "not-an-email", CONTACT_NOTIFY_FROM: "a@b.co" }).emailMisconfigured, true);
  assert.equal(parseFrom("Evil\r\nBcc: x@y.com <a@b.co>"), null);
  assert.equal(parseRecipients("a@b.co, c@d.co").length, 2);
  assert.deepEqual(parseRecipients("a@b.co,"), ["a@b.co"]); // trailing comma tolerated
  assert.equal(parseRecipients("a@b.co\r\nBcc: x@y.com"), null);
});

// ------------------------------------------------------------ notification content
test("notification: fixed subject, all fields, escaped HTML, both timestamps, header-injection safe", () => {
  const n = buildNotification(payload, { submissionId: "sub-12345678", receivedAt: new Date("2026-11-07T10:30:00Z") });
  assert.equal(n.subject, NOTIFY_SUBJECT);
  for (const label of ["Name", "Company", "Website", "Business type", "Target market", "Current marketing situation", "Email / WhatsApp", "Message", "Language", "Submitted (UTC)", "Submitted (Bangkok)", "Submission ID"]) {
    assert.ok(n.text.includes(label), `text has ${label}`);
    assert.ok(n.html.includes(escapeHtml(label)), `html has ${label}`);
  }
  assert.ok(n.text.includes("2026-11-07 10:30:00 UTC"));
  assert.ok(n.text.includes("17:30:00") && n.text.includes("Asia/Bangkok"));
  assert.ok(!n.html.includes("<b>Al-Test"), "HTML-escaped");
  assert.ok(n.html.includes("&lt;b&gt;Al-Test&lt;/b&gt;") && n.html.includes("Clinic &amp; Co"));
  assert.ok(!/‮/.test(n.text + n.html), "bidi override stripped");
  assert.ok(n.text.includes("Arabic"));
  assert.ok(!n.subject.includes(payload.name));
});

test("notification: Reply-To only for a valid email, never for WhatsApp/phone or injected values", () => {
  const at = { submissionId: "sub-12345678", receivedAt: new Date() };
  assert.equal(buildNotification(payload, at).replyTo, "aisha@example.com");
  assert.equal(buildNotification({ ...payload, contact: "+66 61 484 4275" }, at).replyTo, undefined);
  assert.equal(buildNotification({ ...payload, contact: "a@b.co\r\nBcc: x@y.com" }, at).replyTo, undefined);
  assert.equal(buildNotification({ ...payload, contact: "a@b.co, c@d.co" }, at).replyTo, undefined);
});

// ------------------------------------------------------------ Resend
test("resend success: exact request, idempotency key, reply_to, accepted only on 2xx", async () => {
  const f = mockFetch();
  const out = await sendResendEmail({ email: cfgEmail().email, notification: buildNotification(payload, { submissionId: "sub-12345678", receivedAt: new Date() }), idempotencyKey: "audit-sub-12345678", fetchImpl: f });
  assert.deepEqual(out, { ok: true, id: "em_1" });
  const { url, init } = f.calls[0];
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(init.headers["Idempotency-Key"], "audit-sub-12345678");
  const body = JSON.parse(init.body);
  assert.deepEqual(body.to, ["wadhah@arabicmarket.asia"]);
  assert.equal(body.from, "ArabicMarket <notifications@arabicmarket.asia>");
  assert.equal(body.subject, NOTIFY_SUBJECT);
  assert.equal(body.reply_to, "aisha@example.com");
  assert.ok(body.text && body.html);
});

test("resend rejection: 4xx is permanent, 429/5xx retryable, reason never contains the key or visitor data", async () => {
  for (const [status, retryable] of [[401, false], [403, false], [422, false], [429, true], [500, true], [409, true]]) {
    const out = await sendResendEmail({ email: cfgEmail().email, notification: buildNotification(payload, { submissionId: "x".repeat(8), receivedAt: new Date() }), idempotencyKey: "k", fetchImpl: mockFetch({ resend: () => json(status, { name: "validation_error", message: `bad ${payload.contact} ${SECRET}` }) }) });
    assert.equal(out.ok, false); assert.equal(out.retryable, retryable); assert.equal(out.status, status);
    assert.ok(!JSON.stringify(out).includes(SECRET) && !JSON.stringify(out).includes(payload.contact));
  }
});

test("resend timeout and network error are reported as retryable failures (not success)", async () => {
  const hang = hangingFetch;
  const t = await sendResendEmail({ email: cfgEmail().email, notification: buildNotification(payload, { submissionId: "x".repeat(8), receivedAt: new Date() }), idempotencyKey: "k", fetchImpl: hang, timeoutMs: 30 });
  assert.deepEqual([t.ok, t.retryable, t.reason], [false, true, "timeout"]);
  const n = await sendResendEmail({ email: cfgEmail().email, notification: buildNotification(payload, { submissionId: "x".repeat(8), receivedAt: new Date() }), idempotencyKey: "k", fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  assert.deepEqual([n.ok, n.reason], [false, "network_error"]);
});

// ------------------------------------------------------------ delivery semantics
test("email + webhook both accepted -> success", async () => {
  const f = mockFetch(); const r = await deliver({ fetchImpl: f });
  assert.deepEqual([r.ok, r.status, r.code, r.email, r.webhook], [true, 200, "delivered", "accepted", "accepted"]);
  assert.deepEqual([f.count("api.resend.com"), f.count("hooks.example.com")], [1, 1]);
});

test("webhook body keeps the original fields (+ submissionId, receivedAt) so existing CRM mappings keep working", async () => {
  const f = mockFetch(); await deliver({ fetchImpl: f, submissionId: "sub-webhook-1" });
  const body = JSON.parse(f.calls.find((c) => c.url.includes("hooks.example.com")).init.body);
  for (const k of Object.keys(payload)) assert.equal(body[k], payload[k]);
  assert.equal(body.submissionId, "sub-webhook-1"); assert.ok(body.receivedAt);
});

test("webhook failure while email accepted -> success (email is the required channel), flagged as partial", async () => {
  const r = await deliver({ fetchImpl: mockFetch({ hook: () => json(500) }) });
  assert.deepEqual([r.ok, r.code, r.email, r.webhook, r.webhookReason], [true, "delivered_webhook_failed", "accepted", "failed", "http_500"]);
});

test("email failure -> NOT success even if webhook accepted; retry re-sends only the email (no duplicate webhook)", async () => {
  const ledger = createLedger(); let emailUp = false;
  const f = mockFetch({ resend: () => (emailUp ? json(200, { id: "em_2" }) : json(503, { name: "application_error" })) });
  const first = await deliver({ fetchImpl: f, ledger, submissionId: "sub-retry-0001" });
  assert.deepEqual([first.ok, first.status, first.code, first.email, first.webhook], [false, 502, "email_failed", "failed", "accepted"]);
  emailUp = true;
  const second = await deliver({ fetchImpl: f, ledger, submissionId: "sub-retry-0001" });
  assert.deepEqual([second.ok, second.code, second.email, second.webhook], [true, "delivered", "accepted", "accepted"]);
  assert.equal(f.count("hooks.example.com"), 1, "webhook not re-sent");
  assert.equal(f.count("api.resend.com"), 2);
  assert.equal(f.calls.filter((c) => c.url.includes("resend")).every((c) => c.init.headers["Idempotency-Key"] === "audit-sub-retry-0001"), true);
});

test("email timeout -> failure, nothing claimed as delivered", async () => {
  const hang = hangingFetch;
  const f = async (url, init) => (new URL(url).host === "api.resend.com" ? hang(url, init) : json(200));
  const r = await deliverLead({ payload, submissionId: "sub-timeout-1", config: cfgBoth(), ledger: createLedger(), fetchImpl: f, timeoutMs: 30 });
  assert.deepEqual([r.ok, r.code, r.emailReason], [false, "email_failed", "timeout"]);
});

test("duplicate submission (same id) after success sends nothing; concurrent duplicates share one attempt", async () => {
  const ledger = createLedger(); const f = mockFetch();
  const [a, b] = await Promise.all([deliver({ fetchImpl: f, ledger, submissionId: "sub-dup-0001" }), deliver({ fetchImpl: f, ledger, submissionId: "sub-dup-0001" })]);
  assert.deepEqual([a.code, b.code], ["delivered", "delivered"]);
  assert.deepEqual([f.count("api.resend.com"), f.count("hooks.example.com")], [1, 1]);
  const c = await deliver({ fetchImpl: f, ledger, submissionId: "sub-dup-0001" });
  assert.deepEqual([c.ok, c.code], [true, "duplicate"]);
  assert.deepEqual([f.count("api.resend.com"), f.count("hooks.example.com")], [1, 1]);
  await deliver({ fetchImpl: f, ledger, submissionId: "sub-dup-0002" });
  assert.equal(f.count("api.resend.com"), 2, "different submission is delivered");
});

test("email not configured -> original webhook behaviour (success iff webhook accepts)", async () => {
  const ok = await deliver({ config: cfgWebhook(), fetchImpl: mockFetch() });
  assert.deepEqual([ok.ok, ok.code, ok.email, ok.webhook], [true, "delivered", "not_configured", "accepted"]);
  const bad = await deliver({ config: cfgWebhook(), fetchImpl: mockFetch({ hook: () => json(502) }) });
  assert.deepEqual([bad.ok, bad.status, bad.code], [false, 502, "webhook_failed"]);
  const f = mockFetch(); await deliver({ config: cfgWebhook(), fetchImpl: f }); assert.equal(f.count("api.resend.com"), 0);
});

test("email only (no webhook): success iff Resend accepts", async () => {
  assert.equal((await deliver({ config: cfgEmail(), fetchImpl: mockFetch() })).code, "delivered");
  assert.equal((await deliver({ config: cfgEmail(), fetchImpl: mockFetch({ resend: () => json(422, { name: "validation_error" }) }) })).code, "email_failed");
});

test("missing configuration is explicit: nothing configured -> unconfigured (503); partial email config -> misconfigured, no sends", async () => {
  const f = mockFetch();
  const none = await deliver({ config: readDeliveryConfig({}), fetchImpl: f });
  assert.deepEqual([none.ok, none.status, none.code], [false, 503, "unconfigured"]);
  const mis = await deliver({ config: readDeliveryConfig({ RESEND_API_KEY: SECRET, AUDIT_WEBHOOK_URL: "https://hooks.example.com/abc" }), fetchImpl: f });
  assert.deepEqual([mis.ok, mis.status, mis.code], [false, 503, "misconfigured"]);
  assert.equal(f.calls.length, 0);
});

test("results and webhook outcomes never expose the API key or visitor data", async () => {
  const r = await deliver({ fetchImpl: mockFetch({ resend: () => json(401, { name: "restricted_api_key", message: SECRET }), hook: () => json(500) }) });
  const s = JSON.stringify(r);
  assert.ok(!s.includes(SECRET) && !s.includes(payload.contact) && !s.includes("hooks.example.com"));
  const w = await forwardWebhook({ url: "https://hooks.example.com/abc?token=T0KEN", body: payload, fetchImpl: async () => { throw new Error("connect ECONNREFUSED https://hooks.example.com/abc?token=T0KEN"); } });
  assert.ok(!JSON.stringify(w).includes("T0KEN"));
});

// ------------------------------------------------------------ rate limiting
test("rate limiter: allows up to max per window, then blocks with Retry-After, then recovers; keys are independent", () => {
  const rl = createRateLimiter({ windowMs: 600_000, max: 3 }); const t0 = 1_000_000;
  assert.ok([0, 1, 2].every((i) => rl.check("1.1.1.1", t0 + i * 1000).allowed));
  const blocked = rl.check("1.1.1.1", t0 + 3000);
  assert.equal(blocked.allowed, false); assert.ok(blocked.retryAfterSec > 590 && blocked.retryAfterSec <= 600);
  assert.equal(rl.check("2.2.2.2", t0 + 3000).allowed, true);
  assert.equal(rl.check("1.1.1.1", t0 + 600_001).allowed, true);
});
