// node --test "tests/*.test.mjs"  — durable lead pipeline against an in-memory fake of Supabase PostgREST; Resend and the webhook are mocked.
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_ATTEMPTS, RETRY_MINUTES, createSupabaseStore, hashIp, processLead, readStoreConfig, replayDue } from "../src/lib/leads.ts";
import { createLedger, deliverLead, readDeliveryConfig } from "../src/lib/notify.ts";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const payload = { name: "Aisha", company: "Clinic", website: "", businessType: "Dental", targetMarket: "Qatar", situation: "", contact: "aisha@example.com", message: "مرحبا", locale: "ar" };
const KEY = "test-service-key";
const env = { SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: KEY, LEAD_HASH_SECRET: "hash-secret", RESEND_API_KEY: "re_x", CONTACT_NOTIFY_TO: "wadhah@arabicmarket.asia", CONTACT_NOTIFY_FROM: "ArabicMarket <notifications@arabicmarket.asia>", AUDIT_WEBHOOK_URL: "https://hooks.example.com/h" };
const delivery = (e = env) => readDeliveryConfig(e);

function setup({ email = "ok", hook = "ok", e = env } = {}) {
  const fake = createFakeSupabase({ serviceKey: KEY });
  const order = []; const modes = { email, hook };
  const store = createSupabaseStore({ config: readStoreConfig(e), fetchImpl: (u, i) => { order.push(`db:${(i?.method ?? "GET")}`); return fake.fetch(u, i); }, timeoutMs: 100 });
  const ok = (m, label) => async () => { order.push(label); const mode = modes[m]; return mode === "ok" ? { ok: true, id: "em_1" } : mode === "timeout" ? { ok: false, retryable: true, reason: "timeout" } : { ok: false, retryable: false, reason: "http_422" }; };
  const channels = { sendEmail: ok("email", "email"), sendWebhook: ok("hook", "webhook") };
  const legacyCalls = [];
  const run = (over = {}) => processLead({ payload, submissionId: "sub-aaaaaaaa", ipHash: hashIp("203.0.113.5", "hash-secret"), delivery: delivery(e), store, channels, legacyDeliver: async () => { legacyCalls.push(1); return { ok: false, status: 503, code: "unconfigured", email: "not_configured", webhook: "not_configured" }; }, ...over });
  return { fake, store, channels, run, order, modes, legacyCalls };
}

test("config: store needs https URL + service key (http only for localhost); IP hashing is an HMAC, not the address", () => {
  assert.equal(readStoreConfig({}), null);
  assert.equal(readStoreConfig({ SUPABASE_URL: "https://abc.supabase.co" }), null);
  assert.equal(readStoreConfig({ SUPABASE_URL: "http://evil.example.com", SUPABASE_SERVICE_ROLE_KEY: "k" }), null);
  assert.equal(readStoreConfig({ SUPABASE_URL: "not a url", SUPABASE_SERVICE_ROLE_KEY: "k" }), null);
  assert.equal(readStoreConfig({ SUPABASE_URL: "https://abc.supabase.co/rest/v1", SUPABASE_SERVICE_ROLE_KEY: "k" }).url, "https://abc.supabase.co");
  const h = hashIp("203.0.113.5", "s"); assert.match(h, /^[0-9a-f]{32}$/); assert.notEqual(h, hashIp("203.0.113.6", "s")); assert.notEqual(h, hashIp("203.0.113.5", "t")); assert.ok(!h.includes("203"));
});

test("lead is STORED BEFORE any notification is attempted; success needs only the database write", async () => {
  const t = setup(); const r = await t.run();
  assert.deepEqual([r.ok, r.stored, r.status, r.code], [true, true, 200, "stored"]);
  const firstNotify = t.order.findIndex((x) => x === "email" || x === "webhook"), firstInsert = t.order.indexOf("db:POST");
  assert.ok(firstInsert !== -1 && firstInsert < firstNotify, `insert before notify: ${t.order.join(",")}`);
  const row = t.fake.rows[0];
  assert.deepEqual([row.email_status, row.webhook_status, row.email_attempts, row.next_retry_at], ["accepted", "accepted", 1, null]);
  assert.equal(row.email_provider_id, "em_1"); assert.equal(row.business_type, "Dental"); assert.equal(row.message, "مرحبا");
  assert.ok(row.ip_hash && !JSON.stringify(row).includes("203.0.113.5"), "raw IP never stored");
});

test("email failure: lead still stored (stored:true), failure recorded with a retry time; webhook not blocked", async () => {
  const t = setup({ email: "timeout" }); const r = await t.run();
  assert.deepEqual([r.ok, r.stored, r.code, r.email, r.webhook], [true, true, "stored_notification_pending", "failed", "accepted"]);
  const row = t.fake.rows[0];
  assert.deepEqual([row.email_status, row.email_last_error, row.email_attempts], ["failed", "timeout", 1]);
  assert.ok(new Date(row.next_retry_at).getTime() > Date.now(), "retry scheduled");
});

test("replay: delivers the pending email later, never re-sends the already accepted webhook, then stops", async () => {
  const t = setup({ email: "timeout" }); await t.run(); t.order.length = 0;
  t.modes.email = "ok";
  const early = await replayDue({ store: t.store, delivery: delivery(), channels: t.channels, now: new Date() });
  assert.equal(early.claimed, 0, "not due yet");
  const later = new Date(Date.now() + 2 * 60_000);
  t.fake.state.now = () => later;
  const r = await replayDue({ store: t.store, delivery: delivery(), channels: t.channels, now: later });
  assert.deepEqual([r.claimed, r.delivered, r.stillPending, r.exhausted], [1, 1, 0, 0]);
  assert.ok(t.order.includes("email") && !t.order.includes("webhook"), `only the email was retried: ${t.order.join(",")}`);
  const row = t.fake.rows[0]; assert.deepEqual([row.email_status, row.email_attempts, row.next_retry_at], ["accepted", 2, null]);
  assert.equal(JSON.stringify(r).includes("aisha"), false, "replay result contains counts only");
});

test("replay backoff schedule and exhaustion: after the last attempt the lead stops retrying and is flagged for a human", async () => {
  const t = setup({ email: "fail" }); await t.run();
  let now = Date.now(); const waits = [];
  const row = t.fake.rows[0]; waits.push(Math.round((new Date(row.next_retry_at) - now) / 60000));
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    now = new Date(row.next_retry_at).getTime() + 1000; t.fake.state.now = () => new Date(now);
    const r = await replayDue({ store: t.store, delivery: delivery(), channels: t.channels, now: new Date(now) });
    assert.equal(r.claimed, 1);
    waits.push(row.next_retry_at ? Math.round((new Date(row.next_retry_at) - now) / 60000) : null);
  }
  assert.deepEqual(waits.slice(0, 7), RETRY_MINUTES.slice(0, 7), "1,5,15,60,180,360,720 minutes");
  assert.deepEqual([row.email_attempts, row.next_retry_at, row.email_status], [MAX_ATTEMPTS, null, "failed"], "exhausted: no more retries, status failed");
});

test("idempotency: same submission_id returns the stored lead and re-sends nothing that was accepted", async () => {
  const t = setup(); await t.run(); t.order.length = 0;
  const again = await t.run();
  assert.deepEqual([again.ok, again.stored, again.code], [true, true, "duplicate"]);
  assert.equal(t.fake.rows.length, 1);
  assert.ok(!t.order.includes("email") && !t.order.includes("webhook"));
  const other = await t.run({ submissionId: "sub-bbbbbbbb" }); assert.equal(other.code, "stored"); assert.equal(t.fake.rows.length, 2);
});

test("visitor retry after a failed email resumes only the failed channel (same row)", async () => {
  const t = setup({ email: "fail" }); await t.run(); t.order.length = 0; t.modes.email = "ok";
  const r = await t.run();
  assert.deepEqual([r.code, r.email, r.webhook], ["stored", "accepted", "accepted"]);
  assert.equal(t.fake.rows.length, 1); assert.ok(t.order.includes("email") && !t.order.includes("webhook"));
});

test("database down on insert: falls back to direct delivery, stored=false (so no generate_lead), never claims persistence", async () => {
  const t = setup(); t.fake.state.failNext = 1;
  const cfg = delivery(); const ledger = createLedger(); const sent = [];
  const fetchImpl = async (u) => { sent.push(new URL(u).host); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); };
  const r = await t.run({ legacyDeliver: () => deliverLead({ payload, submissionId: "sub-aaaaaaaa", config: cfg, ledger, fetchImpl }) });
  assert.deepEqual([r.ok, r.stored, r.code], [true, false, "fallback_delivered"]);
  assert.ok(sent.includes("api.resend.com"));
  // and when direct delivery also fails -> visitor sees an error
  const t2 = setup(); t2.fake.state.failNext = 1;
  const r2 = await t2.run({ legacyDeliver: () => deliverLead({ payload, submissionId: "sub-cccccccc", config: cfg, ledger: createLedger(), fetchImpl: async () => new Response("{}", { status: 503 }) }) });
  assert.deepEqual([r2.ok, r2.stored, r2.status, r2.code], [false, false, 502, "failed"]);
});

test("no database configured: legacy behaviour is untouched (stored=false)", async () => {
  const cfg = delivery({ ...env, SUPABASE_URL: undefined });
  const r = await processLead({ payload, submissionId: "sub-dddddddd", ipHash: null, delivery: cfg, store: null, channels: {}, legacyDeliver: () => deliverLead({ payload, submissionId: "sub-dddddddd", config: cfg, ledger: createLedger(), fetchImpl: async () => new Response("{}", { status: 200 }) }) });
  assert.deepEqual([r.ok, r.stored, r.code], [true, false, "fallback_delivered"]);
  const none = await processLead({ payload, submissionId: "sub-eeeeeeee", ipHash: null, delivery: delivery({}), store: null, channels: {}, legacyDeliver: () => deliverLead({ payload, submissionId: "sub-eeeeeeee", config: delivery({}), ledger: createLedger() }) });
  assert.deepEqual([none.ok, none.status, none.code], [false, 503, "unconfigured"]);
});

test("database-backed rate limit: blocks the 6th lead from one IP hash in the window, exempts retries of a stored lead, other IPs unaffected", async () => {
  const t = setup(); const limit = { max: 5, windowMs: 600_000 };
  for (let i = 0; i < 5; i++) assert.equal((await t.run({ submissionId: `sub-rl-0000${i}`, rateLimit: limit })).code, "stored");
  const blocked = await t.run({ submissionId: "sub-rl-99999", rateLimit: limit });
  assert.deepEqual([blocked.ok, blocked.stored, blocked.status, blocked.code], [false, false, 429, "rate_limited"]);
  assert.equal(t.fake.rows.length, 5, "blocked lead not inserted");
  assert.equal((await t.run({ submissionId: "sub-rl-00001", rateLimit: limit })).code, "duplicate", "retry of an already stored lead is not blocked");
  assert.equal((await t.run({ submissionId: "sub-rl-77777", ipHash: hashIp("198.51.100.7", "hash-secret"), rateLimit: limit })).code, "stored");
});

test("email misconfigured: lead is still stored and the failure is recorded for replay after the fix", async () => {
  const t = setup({ e: { ...env, CONTACT_NOTIFY_TO: "bad" } });
  const r = await t.run({ delivery: delivery({ ...env, CONTACT_NOTIFY_TO: "bad" }) });
  assert.deepEqual([r.ok, r.stored, r.email], [true, true, "failed"]);
  assert.equal(t.fake.rows[0].email_last_error, "misconfigured");
});

test("store requests: service key only in headers, filters URL-encoded, failure reasons are codes (no body, no key)", async () => {
  const t = setup(); await t.run();
  for (const c of t.fake.calls) { assert.equal(c.headers.apikey, KEY); assert.equal(c.headers.authorization, `Bearer ${KEY}`); assert.ok(!c.path.includes(KEY)); }
  const bad = createSupabaseStore({ config: readStoreConfig(env), fetchImpl: async () => new Response(JSON.stringify({ message: `echo ${KEY} aisha@example.com` }), { status: 401 }) });
  const out = await bad.findBySubmission("sub-aaaaaaaa");
  assert.deepEqual(out, { ok: false, reason: "http_401" });
  assert.deepEqual(await bad.insertLead({ submission_id: "x y" }), { ok: false, reason: "invalid_submission_id" });
  assert.deepEqual(await bad.updateLead("1; drop table leads", {}), { ok: false, reason: "invalid_id" });
  const timeout = createSupabaseStore({ config: readStoreConfig(env), timeoutMs: 20, fetchImpl: (u, i) => { const k = setTimeout(() => {}, 3000); return new Promise((_, rej) => i.signal.addEventListener("abort", () => { clearTimeout(k); rej(i.signal.reason); })); } });
  assert.deepEqual(await timeout.findBySubmission("sub-aaaaaaaa"), { ok: false, reason: "timeout" });
});
