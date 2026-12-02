import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { validateAudit, type AuditPayload } from "@/lib/audit";
import { createRateLimiter } from "@/lib/notify";
import { hashIp, processLead } from "@/lib/leads";
import { getLeadRuntime } from "@/lib/lead-runtime";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 32 * 1024;
const RATE = { max: 5, windowMs: 10 * 60_000 };
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// First line of defence, per process (cheap, no network). With Supabase configured, a database-backed limit
// (processLead) also applies and survives restarts.
const limiter = createRateLimiter(RATE);
// A visitor retrying the same submission (after an error) must not use up their allowance.
const seenSubmissions = new Set<string>();

// null when the proxy supplies no client address: then visitors cannot be told apart, so per-IP limits are skipped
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

  // Honeypot: bots fill hidden fields. Pretend success (and never claim a stored lead).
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
  const limit = ip && !seenSubmissions.has(submissionId) ? limiter.check(ip) : { allowed: true, retryAfterSec: 0 };
  if (limit.allowed) { seenSubmissions.add(submissionId); if (seenSubmissions.size > 5000) seenSubmissions.delete(seenSubmissions.values().next().value as string); }
  if (!limit.allowed) return NextResponse.json({ ok: false }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });

  const rt = getLeadRuntime();
  const ipHash = ip && rt.storeConfig?.hashSecret ? hashIp(ip, rt.storeConfig.hashSecret) : null;
  const result = await processLead({
    payload, submissionId, ipHash, delivery: rt.delivery, store: rt.store, channels: rt.channels,
    legacyDeliver: () => rt.legacyDeliver(payload, submissionId), rateLimit: ipHash ? RATE : undefined,
  });

  if (result.code === "unconfigured") {
    // No storage and no delivery channel: never report success in production, or leads would be silently lost.
    if (process.env.NODE_ENV === "production") {
      console.error("[audit] nothing configured (set SUPABASE_*, RESEND_API_KEY + CONTACT_NOTIFY_* or AUDIT_WEBHOOK_URL); request was not delivered.");
      return NextResponse.json({ ok: false }, { status: 503 });
    }
    console.info(`[audit:dev] request received, not delivered (locale=${payload.locale || "-"}, id=${submissionId})`);
    return NextResponse.json({ ok: true, stored: false });
  }

  // Delivery log: outcome codes and the random submission id only. Never keys, URLs or visitor data.
  const line = { id: submissionId, code: result.code, stored: result.stored, email: result.email ?? result.legacy?.email, webhook: result.webhook ?? result.legacy?.webhook };
  if (rt.delivery.emailMisconfigured) console.error("[audit] email notification misconfigured: CONTACT_NOTIFY_TO/CONTACT_NOTIFY_FROM missing or invalid", line);
  else if (rt.store && !result.stored && result.code !== "rate_limited") console.error("[audit] lead NOT stored (database unreachable); used direct delivery", line);
  else if (!result.ok || result.code === "stored_notification_pending") console.warn("[audit] delivery problem", line);
  else console.info("[audit] delivery", line);

  return NextResponse.json({ ok: result.ok, stored: result.stored }, { status: result.status, headers: result.status === 429 ? { "Retry-After": "600" } : undefined });
}
