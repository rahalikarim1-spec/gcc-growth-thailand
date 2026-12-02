import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { validateAudit, type AuditPayload } from "@/lib/audit";
import { createLedger, createRateLimiter, deliverLead, readDeliveryConfig } from "@/lib/notify";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 32 * 1024;
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// Process-wide state (single Node instance). Lost on restart; see README for durable options.
const ledger = createLedger();
// 5 accepted submissions per IP per 10 minutes: far above any real visitor, well below a spam run.
const limiter = createRateLimiter({ windowMs: 10 * 60_000, max: 5 });

// null when the proxy supplies no client address: then visitors cannot be told apart, so the per-IP limit is skipped
// (a shared "unknown" bucket would throttle every visitor together).
const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;

export async function POST(req: Request) {
  let raw: Record<string, unknown>;
  try {
    const body = await req.text();
    if (body.length > MAX_BODY_BYTES) return NextResponse.json({ ok: false }, { status: 413 });
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    raw = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  // Honeypot: bots fill hidden fields. Pretend success.
  if (clip(raw.hp, 100)) return NextResponse.json({ ok: true });

  const payload: AuditPayload = {
    name: clip(raw.name, 120),
    company: clip(raw.company, 160),
    website: clip(raw.website, 200),
    businessType: clip(raw.businessType, 120),
    targetMarket: clip(raw.targetMarket, 120),
    situation: clip(raw.situation, 120),
    contact: clip(raw.contact, 160),
    message: clip(raw.message, 2000),
    locale: clip(raw.locale, 5),
  };

  const errors = validateAudit(payload);
  if (Object.keys(errors).length) return NextResponse.json({ ok: false, errors }, { status: 422 });

  // The client keeps one submissionId per form, so a retry after an error is recognised as the same lead.
  const sid = clip(raw.submissionId, 64);
  const submissionId = /^[A-Za-z0-9-]{8,64}$/.test(sid) ? sid : randomUUID();

  const ip = clientIp(req);
  const limit = ip ? limiter.check(ip) : { allowed: true, retryAfterSec: 0 };
  if (!limit.allowed && !ledger.get(submissionId)) {
    return NextResponse.json({ ok: false }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });
  }

  const config = readDeliveryConfig(process.env);
  const result = await deliverLead({ payload, submissionId, config, ledger });

  if (result.code === "unconfigured") {
    // No delivery channel configured. Never report success in production, or leads would be silently lost.
    if (process.env.NODE_ENV === "production") {
      console.error("[audit] no delivery channel configured (set RESEND_API_KEY + CONTACT_NOTIFY_* or AUDIT_WEBHOOK_URL); request was not delivered.");
      return NextResponse.json({ ok: false }, { status: 503 });
    }
    console.info(`[audit:dev] request received, not delivered (locale=${payload.locale || "-"}, id=${submissionId})`);
    return NextResponse.json({ ok: true, delivered: false });
  }

  // Delivery log: outcome codes only. Never the API key, webhook URL, or any visitor data.
  const line = { id: submissionId, code: result.code, email: result.email, webhook: result.webhook, emailReason: result.emailReason, webhookReason: result.webhookReason };
  if (result.code === "misconfigured") console.error("[audit] email notification misconfigured: CONTACT_NOTIFY_TO/CONTACT_NOTIFY_FROM missing or invalid", line);
  else if (!result.ok || result.code === "delivered_webhook_failed") console.warn("[audit] delivery problem", line);
  else console.info("[audit] delivery", line);

  return NextResponse.json({ ok: result.ok }, { status: result.status });
}
