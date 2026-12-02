/**
 * Durable lead pipeline: Contact form -> API -> Supabase (PostgreSQL) -> Resend email (+ optional webhook).
 *
 *  1. The lead is written to the database FIRST (unique submission_id = idempotency).
 *  2. Only then are the email / webhook notifications attempted; each channel's outcome is stored on the row.
 *  3. A failed or timed-out notification never loses the lead: a protected replay job retries it with backoff.
 *  4. `stored: true` is returned (and the client fires `generate_lead`) only after the INSERT succeeded.
 *
 * Server-only, dependency-free (Supabase PostgREST over fetch) and testable with node:test. When Supabase is not
 * configured, or the database is unreachable, the legacy delivery path (lib/notify.ts) is used so no lead is dropped
 * silently; in that case `stored` is false and no `generate_lead` is reported.
 */
import { createHmac } from "node:crypto";
import type { AuditPayload } from "./audit";
import type { DeliveryConfig, DeliveryResult, FetchLike, Outcome } from "./notify";

export type ChannelStatus = "pending" | "accepted" | "failed" | "not_configured";

export interface LeadRow {
  id: string;
  submission_id: string;
  created_at: string;
  locale: string | null;
  name: string; company: string; website: string | null; business_type: string;
  target_market: string | null; situation: string | null; contact: string; message: string | null;
  ip_hash: string | null;
  email_status: ChannelStatus; email_attempts: number; email_last_error: string | null; email_provider_id: string | null; email_accepted_at: string | null;
  webhook_status: ChannelStatus; webhook_attempts: number; webhook_last_error: string | null; webhook_accepted_at: string | null;
  last_attempt_at: string | null; next_retry_at: string | null;
}
export type LeadInsert = Pick<LeadRow, "submission_id" | "locale" | "name" | "company" | "website" | "business_type" | "target_market" | "situation" | "contact" | "message" | "ip_hash" | "email_status" | "webhook_status">;
export type LeadPatch = Partial<Omit<LeadRow, "id" | "submission_id" | "created_at">>;

// ---------------------------------------------------------------- configuration

export interface StoreConfig { url: string; serviceKey: string; hashSecret: string | null }

/** null = durable storage not configured. Requires an https URL (plain http only for localhost, used by tests). */
export function readStoreConfig(env: Record<string, string | undefined>): StoreConfig | null {
  const raw = env.SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!raw || !serviceKey) return null;
  try {
    const u = new URL(raw);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
    return { url: u.origin, serviceKey, hashSecret: env.LEAD_HASH_SECRET?.trim() || null };
  } catch {
    return null;
  }
}

/** HMAC-SHA256 of the client address; the raw IP is never stored or logged. */
export const hashIp = (ip: string, secret: string) => createHmac("sha256", secret).update(ip).digest("hex").slice(0, 32);

// ---------------------------------------------------------------- Supabase (PostgREST) store

export type StoreResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface LeadStore {
  /** Inserts the lead, or returns the existing row when submission_id was already stored (idempotent). */
  insertLead(row: LeadInsert): Promise<StoreResult<{ lead: LeadRow; duplicate: boolean }>>;
  updateLead(id: string, patch: LeadPatch): Promise<StoreResult<true>>;
  /** Leases leads whose notifications are due (SQL function claim_due_leads). */
  claimDue(limit: number): Promise<StoreResult<LeadRow[]>>;
  /** Number of leads from this ip_hash since the given time. */
  countRecent(ipHash: string, sinceIso: string): Promise<StoreResult<number>>;
  findBySubmission(submissionId: string): Promise<StoreResult<LeadRow | null>>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBMISSION = /^[A-Za-z0-9-]{8,64}$/;

export function createSupabaseStore(o: { config: StoreConfig; fetchImpl?: FetchLike; timeoutMs?: number }): LeadStore {
  const doFetch = o.fetchImpl ?? fetch;
  const base = `${o.config.url}/rest/v1`;
  const headers = (extra: Record<string, string> = {}) => ({ apikey: o.config.serviceKey, Authorization: `Bearer ${o.config.serviceKey}`, "Content-Type": "application/json", ...extra });

  // Failure reasons are short codes only: never the response body (it can echo the row) and never the key.
  async function call(path: string, init: RequestInit): Promise<{ ok: true; res: Response } | { ok: false; reason: string }> {
    try {
      const res = await doFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(o.timeoutMs ?? 8000) });
      if (!res.ok) return { ok: false, reason: `http_${res.status}` };
      return { ok: true, res };
    } catch (e) {
      return { ok: false, reason: e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "network_error" };
    }
  }
  const json = async <T>(res: Response): Promise<T | null> => (await res.json().catch(() => null)) as T | null;

  return {
    async insertLead(row) {
      if (!SUBMISSION.test(row.submission_id)) return { ok: false, reason: "invalid_submission_id" };
      const r = await call("/leads?on_conflict=submission_id", { method: "POST", headers: headers({ Prefer: "resolution=ignore-duplicates,return=representation" }), body: JSON.stringify(row) });
      if (!r.ok) return r;
      const rows = await json<LeadRow[]>(r.res);
      if (rows && rows.length) return { ok: true, value: { lead: rows[0], duplicate: false } };
      const existing = await this.findBySubmission(row.submission_id);
      if (!existing.ok) return existing;
      return existing.value ? { ok: true, value: { lead: existing.value, duplicate: true } } : { ok: false, reason: "insert_returned_nothing" };
    },
    async findBySubmission(submissionId) {
      if (!SUBMISSION.test(submissionId)) return { ok: false, reason: "invalid_submission_id" };
      const r = await call(`/leads?submission_id=eq.${encodeURIComponent(submissionId)}&select=*&limit=1`, { method: "GET", headers: headers() });
      if (!r.ok) return r;
      const rows = await json<LeadRow[]>(r.res);
      return { ok: true, value: rows?.[0] ?? null };
    },
    async updateLead(id, patch) {
      if (!UUID.test(id)) return { ok: false, reason: "invalid_id" };
      const r = await call(`/leads?id=eq.${id}`, { method: "PATCH", headers: headers({ Prefer: "return=minimal" }), body: JSON.stringify(patch) });
      return r.ok ? { ok: true, value: true } : r;
    },
    async claimDue(limit) {
      const r = await call("/rpc/claim_due_leads", { method: "POST", headers: headers(), body: JSON.stringify({ p_limit: limit }) });
      if (!r.ok) return r;
      return { ok: true, value: (await json<LeadRow[]>(r.res)) ?? [] };
    },
    async countRecent(ipHash, sinceIso) {
      if (!/^[0-9a-f]{16,64}$/.test(ipHash)) return { ok: false, reason: "invalid_ip_hash" };
      const r = await call(`/leads?select=id&ip_hash=eq.${ipHash}&created_at=gte.${encodeURIComponent(sinceIso)}`, { method: "GET", headers: headers({ Prefer: "count=exact", Range: "0-0" }) });
      if (!r.ok) return r;
      const total = r.res.headers.get("content-range")?.split("/")[1];
      return { ok: true, value: total && /^\d+$/.test(total) ? Number(total) : 0 };
    },
  };
}

// ---------------------------------------------------------------- notification attempts

export interface Channels {
  /** Resolves to an Outcome; the implementations live in lib/notify.ts (sendResendEmail / forwardWebhook). */
  sendEmail: (payload: AuditPayload, ctx: { submissionId: string; receivedAt: Date }) => Promise<Outcome>;
  sendWebhook: (payload: AuditPayload, ctx: { submissionId: string; receivedAt: Date }) => Promise<Outcome>;
}

/** Backoff after the n-th failed attempt (minutes). After the last entry the lead stops retrying and needs a human. */
export const RETRY_MINUTES = [1, 5, 15, 60, 180, 360, 720, 1440] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length;

export const rowToPayload = (r: LeadRow): AuditPayload => ({
  name: r.name, company: r.company, website: r.website ?? "", businessType: r.business_type, targetMarket: r.target_market ?? "",
  situation: r.situation ?? "", contact: r.contact, message: r.message ?? "", locale: r.locale ?? "",
});

/** Attempts every configured channel that has not accepted yet and returns the row patch describing what happened. */
async function attemptChannels(lead: LeadRow, cfg: { email: boolean; webhook: boolean; emailMisconfigured: boolean }, channels: Channels, now: Date): Promise<{ patch: LeadPatch; attempted: boolean }> {
  const payload = rowToPayload(lead);
  const ctx = { submissionId: lead.submission_id, receivedAt: new Date(lead.created_at) };
  const needEmail = (cfg.email || cfg.emailMisconfigured) && lead.email_status !== "accepted" && lead.email_status !== "not_configured";
  const needWebhook = cfg.webhook && lead.webhook_status !== "accepted" && lead.webhook_status !== "not_configured";
  const [e, w] = await Promise.all([
    needEmail ? (cfg.emailMisconfigured ? Promise.resolve<Outcome>({ ok: false, retryable: true, reason: "misconfigured" }) : channels.sendEmail(payload, ctx)) : Promise.resolve(null),
    needWebhook ? channels.sendWebhook(payload, ctx) : Promise.resolve(null),
  ]);
  const patch: LeadPatch = { last_attempt_at: now.toISOString() };
  let email = lead.email_status, webhook = lead.webhook_status;
  if (e) {
    patch.email_attempts = lead.email_attempts + 1;
    if (e.ok) { email = "accepted"; patch.email_status = "accepted"; patch.email_accepted_at = now.toISOString(); patch.email_last_error = null; patch.email_provider_id = e.id ?? null; }
    else { email = "failed"; patch.email_status = "failed"; patch.email_last_error = e.reason.slice(0, 80); }
  }
  if (w) {
    patch.webhook_attempts = lead.webhook_attempts + 1;
    if (w.ok) { webhook = "accepted"; patch.webhook_status = "accepted"; patch.webhook_accepted_at = now.toISOString(); patch.webhook_last_error = null; }
    else { webhook = "failed"; patch.webhook_status = "failed"; patch.webhook_last_error = w.reason.slice(0, 80); }
  }
  const stillPending = (email === "pending" || email === "failed") && (cfg.email || cfg.emailMisconfigured) || (webhook === "pending" || webhook === "failed") && cfg.webhook;
  const attemptsDone = Math.max(patch.email_attempts ?? lead.email_attempts, patch.webhook_attempts ?? lead.webhook_attempts);
  patch.next_retry_at = stillPending && attemptsDone < MAX_ATTEMPTS ? new Date(now.getTime() + RETRY_MINUTES[Math.max(0, attemptsDone - 1)] * 60_000).toISOString() : null;
  return { patch, attempted: !!(e || w) };
}

// ---------------------------------------------------------------- submission + replay

export interface ProcessResult {
  ok: boolean;
  /** True only when the lead is persisted in the database. The client reports `generate_lead` solely on this. */
  stored: boolean;
  status: 200 | 429 | 502 | 503;
  code: "stored" | "stored_notification_pending" | "duplicate" | "rate_limited" | "fallback_delivered" | "failed" | "unconfigured";
  email?: ChannelStatus | "skipped";
  webhook?: ChannelStatus | "skipped";
  legacy?: DeliveryResult;
}

export interface ProcessDeps {
  payload: AuditPayload;
  submissionId: string;
  ipHash: string | null;
  delivery: DeliveryConfig;
  store: LeadStore | null;
  channels: Channels;
  /** Legacy path (lib/notify.ts deliverLead) used when there is no store or the database is unreachable. */
  legacyDeliver: () => Promise<DeliveryResult>;
  rateLimit?: { max: number; windowMs: number };
  now?: Date;
}

export async function processLead(d: ProcessDeps): Promise<ProcessResult> {
  const now = d.now ?? new Date();
  const cfg = { email: !!d.delivery.email, webhook: !!d.delivery.webhookUrl, emailMisconfigured: d.delivery.emailMisconfigured };

  if (!d.store) {
    const legacy = await d.legacyDeliver();
    return { ok: legacy.ok, stored: false, status: legacy.status, code: legacy.code === "unconfigured" ? "unconfigured" : legacy.ok ? "fallback_delivered" : "failed", legacy };
  }

  // Abuse control backed by the database (survives restarts, works across instances). A retry of an already-stored lead is exempt.
  if (d.rateLimit && d.ipHash) {
    const since = new Date(now.getTime() - d.rateLimit.windowMs).toISOString();
    const recent = await d.store.countRecent(d.ipHash, since);
    if (recent.ok && recent.value >= d.rateLimit.max) {
      const known = await d.store.findBySubmission(d.submissionId);
      if (!(known.ok && known.value)) return { ok: false, stored: false, status: 429, code: "rate_limited" };
    }
  }

  const ins = await d.store.insertLead({
    submission_id: d.submissionId, locale: d.payload.locale || null, name: d.payload.name, company: d.payload.company,
    website: d.payload.website || null, business_type: d.payload.businessType, target_market: d.payload.targetMarket || null,
    situation: d.payload.situation || null, contact: d.payload.contact, message: d.payload.message || null, ip_hash: d.ipHash,
    email_status: cfg.email || cfg.emailMisconfigured ? "pending" : "not_configured", webhook_status: cfg.webhook ? "pending" : "not_configured",
  });
  if (!ins.ok) {
    // Database unreachable: do not lose the lead; fall back to direct delivery. `stored` stays false.
    const legacy = await d.legacyDeliver();
    return { ok: legacy.ok, stored: false, status: legacy.status, code: legacy.code === "unconfigured" ? "unconfigured" : legacy.ok ? "fallback_delivered" : "failed", legacy };
  }

  const { lead, duplicate } = ins.value;
  const { patch, attempted } = await attemptChannels(lead, cfg, d.channels, now);
  if (attempted) await d.store.updateLead(lead.id, patch); // a failed status write is repaired by the replay job (row stays "pending")
  const email = patch.email_status ?? lead.email_status;
  const webhook = patch.webhook_status ?? lead.webhook_status;
  const pending = [email, webhook].some((s) => s === "pending" || s === "failed");
  return { ok: true, stored: true, status: 200, code: duplicate && !attempted ? "duplicate" : pending ? "stored_notification_pending" : "stored", email, webhook };
}

export interface ReplayResult { claimed: number; delivered: number; stillPending: number; exhausted: number; error?: string }

/** Retries due notifications. Returns counts only (no lead data) so the endpoint response is safe to log. */
export async function replayDue(d: { store: LeadStore; delivery: DeliveryConfig; channels: Channels; limit?: number; now?: Date }): Promise<ReplayResult> {
  const now = d.now ?? new Date();
  const claimed = await d.store.claimDue(d.limit ?? 20);
  if (!claimed.ok) return { claimed: 0, delivered: 0, stillPending: 0, exhausted: 0, error: claimed.reason };
  const cfg = { email: !!d.delivery.email, webhook: !!d.delivery.webhookUrl, emailMisconfigured: d.delivery.emailMisconfigured };
  const out: ReplayResult = { claimed: claimed.value.length, delivered: 0, stillPending: 0, exhausted: 0 };
  for (const lead of claimed.value) {
    const { patch } = await attemptChannels(lead, cfg, d.channels, now);
    await d.store.updateLead(lead.id, patch);
    const email = patch.email_status ?? lead.email_status, webhook = patch.webhook_status ?? lead.webhook_status;
    const open = [email, webhook].some((s) => s === "pending" || s === "failed");
    if (!open) out.delivered++;
    else if (patch.next_retry_at === null) out.exhausted++;
    else out.stillPending++;
  }
  return out;
}
