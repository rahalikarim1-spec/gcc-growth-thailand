/**
 * Lead delivery for the audit/contact form: Resend email notification (HTTPS API, no SDK) and the optional
 * webhook, with explicit success semantics. Server-only. Deliberately dependency-free (only a type import) so it can
 * be unit-tested with node:test; see tests/.
 *
 * Success rules (see deliverLead):
 *  - Email configured  -> success requires Resend to accept the notification. The webhook is still attempted.
 *  - Email not configured -> success requires the webhook to accept (the original behaviour).
 *  - Each channel's acceptance is remembered per submissionId, so a visitor retry never re-sends an accepted channel.
 */
import type { AuditPayload } from "./audit";

export const NOTIFY_SUBJECT = "New market audit request — ArabicMarket.asia";
export const RESEND_DEFAULT_URL = "https://api.resend.com/emails";

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
export const isEmail = (v: string): boolean => EMAIL_RE.test(v) && v.length <= 254;

// ---------------------------------------------------------------- configuration

export interface EmailConfig { apiKey: string; from: string; to: string[]; apiUrl: string }
export interface DeliveryConfig {
  email: EmailConfig | null;
  /** RESEND_API_KEY is set but TO/FROM are missing or invalid: fail loudly instead of silently skipping email. */
  emailMisconfigured: boolean;
  webhookUrl: string | null;
}

/** Accepts `notifications@x.com` or `Display Name <notifications@x.com>`; rejects anything with control characters. */
export function parseFrom(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  const m = v.match(/^([^<>\r\n@"]{1,80}?)\s*<([^<>\s]+)>$/);
  if (m) return isEmail(m[2]) ? `${m[1].trim()} <${m[2]}>` : null;
  return isEmail(v) ? v : null;
}

export function parseRecipients(raw: string | undefined): string[] | null {
  const list = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length || list.length > 5 || !list.every(isEmail)) return null;
  return list;
}

export function readDeliveryConfig(env: Record<string, string | undefined>): DeliveryConfig {
  const webhookUrl = env.AUDIT_WEBHOOK_URL?.trim() || null;
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) return { email: null, emailMisconfigured: false, webhookUrl };
  const from = parseFrom(env.CONTACT_NOTIFY_FROM);
  const to = parseRecipients(env.CONTACT_NOTIFY_TO);
  if (!from || !to) return { email: null, emailMisconfigured: true, webhookUrl };
  // RESEND_API_URL exists only so tests can point at a local mock; leave it unset in production.
  return { email: { apiKey, from, to, apiUrl: env.RESEND_API_URL?.trim() || RESEND_DEFAULT_URL }, emailMisconfigured: false, webhookUrl };
}

// ---------------------------------------------------------------- notification content

const LANGUAGES: Record<string, string> = { en: "English", th: "Thai (ไทย)", ar: "Arabic (العربية)" };

/** Strips control characters and bidi overrides (display spoofing) but keeps newlines. */
const clean = (s: string) =>
  s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, "");

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function formatTimestamps(d: Date): { utc: string; bangkok: string } {
  const utc = `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;
  const bangkok = `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok", weekday: "short", year: "numeric", month: "short", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(d)} (Asia/Bangkok, UTC+7)`;
  return { utc, bangkok };
}

export interface Notification { subject: string; text: string; html: string; replyTo?: string }

export function buildNotification(p: AuditPayload, meta: { submissionId: string; receivedAt: Date }): Notification {
  const ts = formatTimestamps(meta.receivedAt);
  const rows: [string, string][] = [
    ["Name", p.name],
    ["Company", p.company],
    ["Website", p.website],
    ["Business type", p.businessType],
    ["Target market", p.targetMarket],
    ["Current marketing situation", p.situation],
    ["Email / WhatsApp", p.contact],
    ["Message", p.message],
    ["Language", LANGUAGES[p.locale] ?? (p.locale || "—")],
    ["Submitted (UTC)", ts.utc],
    ["Submitted (Bangkok)", ts.bangkok],
    ["Submission ID", meta.submissionId],
  ];
  const val = (v: string) => clean(v).trim() || "—";
  const text = [
    "New market audit request from arabicmarket.asia",
    "",
    ...rows.map(([k, v]) => `${k}:${/\n/.test(val(v)) ? "\n" : " "}${val(v)}`),
  ].join("\n");
  const html =
    `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#0b1220;line-height:1.5">` +
    `<h2 style="margin:0 0 12px">New market audit request</h2>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:640px">` +
    rows.map(([k, v]) =>
      `<tr><td style="padding:8px 12px 8px 0;vertical-align:top;color:#475569;white-space:nowrap">${escapeHtml(k)}</td>` +
      `<td dir="auto" style="padding:8px 0;vertical-align:top;white-space:pre-wrap;border-bottom:1px solid #e2e8f0">${escapeHtml(val(v))}</td></tr>`,
    ).join("") +
    `</table></body></html>`;
  // Reply-To only when the visitor gave a syntactically valid email (a WhatsApp number never becomes a header).
  const contact = p.contact.trim();
  return { subject: NOTIFY_SUBJECT, text, html, replyTo: isEmail(contact) ? contact : undefined };
}

// ---------------------------------------------------------------- providers

export type Outcome = { ok: true; id?: string } | { ok: false; retryable: boolean; reason: string; status?: number };
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const isTimeout = (e: unknown) => e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");

/** Sends one notification. A 2xx from Resend is the only thing counted as accepted. Never logs or returns the body/key. */
export async function sendResendEmail(o: {
  email: EmailConfig; notification: Notification; idempotencyKey: string; fetchImpl?: FetchLike; timeoutMs?: number;
}): Promise<Outcome> {
  const { email, notification: n } = o;
  const doFetch = o.fetchImpl ?? fetch;
  try {
    const res = await doFetch(email.apiUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${email.apiKey}`,
        "Content-Type": "application/json",
        // Resend de-duplicates requests with the same key for 24h, so a retry after a timeout cannot double-send.
        "Idempotency-Key": o.idempotencyKey,
      },
      body: JSON.stringify({ from: email.from, to: email.to, subject: n.subject, text: n.text, html: n.html, ...(n.replyTo ? { reply_to: n.replyTo } : {}) }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
    });
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
      return { ok: true, id: typeof body?.id === "string" ? body.id : undefined };
    }
    const err = (await res.json().catch(() => null)) as { name?: unknown } | null;
    return { ok: false, retryable: res.status === 429 || res.status === 409 || res.status >= 500, status: res.status, reason: typeof err?.name === "string" ? err.name : `http_${res.status}` };
  } catch (e) {
    return { ok: false, retryable: true, reason: isTimeout(e) ? "timeout" : "network_error" };
  }
}

export async function forwardWebhook(o: { url: string; body: unknown; fetchImpl?: FetchLike; timeoutMs?: number }): Promise<Outcome> {
  const doFetch = o.fetchImpl ?? fetch;
  try {
    const res = await doFetch(o.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(o.body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
    });
    if (res.ok) return { ok: true };
    return { ok: false, retryable: res.status === 429 || res.status >= 500, status: res.status, reason: `http_${res.status}` };
  } catch (e) {
    return { ok: false, retryable: true, reason: isTimeout(e) ? "timeout" : "network_error" };
  }
}

// ---------------------------------------------------------------- idempotency ledger + rate limiter (in memory)

export interface Ledger {
  get(id: string): { email?: true; webhook?: true } | undefined;
  mark(id: string, channel: "email" | "webhook"): void;
}

/** Remembers which channels accepted a submission. In-memory: lost on restart (see README for durable storage options). */
export function createLedger(o: { ttlMs?: number; max?: number } = {}): Ledger {
  const ttl = o.ttlMs ?? 24 * 3600_000;
  const max = o.max ?? 5000;
  const m = new Map<string, { at: number; email?: true; webhook?: true }>();
  const prune = () => {
    const now = Date.now();
    for (const [k, v] of m) if (now - v.at > ttl) m.delete(k);
    while (m.size > max) m.delete(m.keys().next().value as string);
  };
  return {
    get(id) { const v = m.get(id); return v && Date.now() - v.at <= ttl ? v : undefined; },
    mark(id, ch) { const v = m.get(id) ?? { at: Date.now() }; v[ch] = true; m.set(id, v); if (m.size > max) prune(); },
  };
}

export function createRateLimiter(o: { windowMs: number; max: number }) {
  const hits = new Map<string, number[]>();
  return {
    check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < o.windowMs);
      if (recent.length >= o.max) {
        hits.set(key, recent);
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((recent[0] + o.windowMs - now) / 1000)) };
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < o.windowMs)) hits.delete(k);
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

// ---------------------------------------------------------------- orchestration

export type ChannelState = "accepted" | "failed" | "skipped" | "not_configured";
export interface DeliveryResult {
  ok: boolean;
  /** HTTP status the route should answer with. */
  status: 200 | 502 | 503;
  code: "delivered" | "delivered_webhook_failed" | "duplicate" | "email_failed" | "webhook_failed" | "unconfigured" | "misconfigured";
  email: ChannelState;
  webhook: ChannelState;
  emailReason?: string;
  webhookReason?: string;
}

export interface DeliverDeps {
  payload: AuditPayload;
  submissionId: string;
  config: DeliveryConfig;
  ledger: Ledger;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  now?: Date;
}

const inflight = new Map<string, Promise<DeliveryResult>>();

/**
 * Delivers one lead. Concurrent calls with the same submissionId share one attempt; sequential retries only re-send
 * channels that have not yet accepted. No automatic retries: the visitor's retry (same submissionId) is the retry.
 */
export function deliverLead(d: DeliverDeps): Promise<DeliveryResult> {
  const existing = inflight.get(d.submissionId);
  if (existing) return existing;
  const p = run(d).finally(() => inflight.delete(d.submissionId));
  inflight.set(d.submissionId, p);
  return p;
}

async function run(d: DeliverDeps): Promise<DeliveryResult> {
  const { config, ledger, submissionId } = d;
  if (config.emailMisconfigured) return { ok: false, status: 503, code: "misconfigured", email: "failed", webhook: "skipped", emailReason: "missing_or_invalid_notify_address" };
  if (!config.email && !config.webhookUrl) return { ok: false, status: 503, code: "unconfigured", email: "not_configured", webhook: "not_configured" };

  const before = ledger.get(submissionId);
  const needEmail = !!config.email && !before?.email;
  const needWebhook = !!config.webhookUrl && !before?.webhook;
  const emailRequired = !!config.email;
  if (!needEmail && !needWebhook) {
    // Everything configured already accepted this submission (visitor double-click / retry after a lost response).
    return { ok: true, status: 200, code: "duplicate", email: config.email ? "accepted" : "not_configured", webhook: config.webhookUrl ? "accepted" : "not_configured" };
  }

  const receivedAt = d.now ?? new Date();
  const [emailOut, webhookOut] = await Promise.all([
    needEmail && config.email
      ? sendResendEmail({ email: config.email, notification: buildNotification(d.payload, { submissionId, receivedAt }), idempotencyKey: `audit-${submissionId}`, fetchImpl: d.fetchImpl, timeoutMs: d.timeoutMs })
      : Promise.resolve(null),
    needWebhook && config.webhookUrl
      ? forwardWebhook({ url: config.webhookUrl, body: { ...d.payload, submissionId, receivedAt: receivedAt.toISOString() }, fetchImpl: d.fetchImpl, timeoutMs: d.timeoutMs })
      : Promise.resolve(null),
  ]);
  if (emailOut?.ok) ledger.mark(submissionId, "email");
  if (webhookOut?.ok) ledger.mark(submissionId, "webhook");

  const after = ledger.get(submissionId);
  const email: ChannelState = !config.email ? "not_configured" : after?.email ? "accepted" : emailOut ? "failed" : "skipped";
  const webhook: ChannelState = !config.webhookUrl ? "not_configured" : after?.webhook ? "accepted" : webhookOut ? "failed" : "skipped";
  const emailReason = emailOut && !emailOut.ok ? emailOut.reason : undefined;
  const webhookReason = webhookOut && !webhookOut.ok ? webhookOut.reason : undefined;

  if (emailRequired) {
    if (email !== "accepted") return { ok: false, status: 502, code: "email_failed", email, webhook, emailReason, webhookReason };
    return { ok: true, status: 200, code: webhook === "failed" ? "delivered_webhook_failed" : "delivered", email, webhook, webhookReason };
  }
  if (webhook !== "accepted") return { ok: false, status: 502, code: "webhook_failed", email, webhook, webhookReason };
  return { ok: true, status: 200, code: "delivered", email, webhook };
}
