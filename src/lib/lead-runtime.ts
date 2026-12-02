import { buildNotification, createLedger, deliverLead, forwardWebhook, readDeliveryConfig, sendResendEmail } from "./notify";
import { createSupabaseStore, readStoreConfig, type Channels } from "./leads";

// Ledger for the legacy (no database) path only; the database row replaces it whenever Supabase is configured.
export const legacyLedger = createLedger();

/** Server-side wiring shared by /api/audit and /api/internal/replay. Reads the environment at request time. */
export function getLeadRuntime(env: Record<string, string | undefined> = process.env) {
  const delivery = readDeliveryConfig(env);
  const storeConfig = readStoreConfig(env);
  const store = storeConfig ? createSupabaseStore({ config: storeConfig }) : null;
  const notConfigured = { ok: false as const, retryable: false, reason: "not_configured" };
  const channels: Channels = {
    sendEmail: async (payload, ctx) =>
      delivery.email
        ? sendResendEmail({ email: delivery.email, notification: buildNotification(payload, ctx), idempotencyKey: `audit-${ctx.submissionId}` })
        : notConfigured,
    sendWebhook: async (payload, ctx) =>
      delivery.webhookUrl
        ? forwardWebhook({ url: delivery.webhookUrl, body: { ...payload, submissionId: ctx.submissionId, receivedAt: ctx.receivedAt.toISOString() } })
        : notConfigured,
  };
  const legacyDeliver = (payload: Parameters<typeof deliverLead>[0]["payload"], submissionId: string) =>
    deliverLead({ payload, submissionId, config: delivery, ledger: legacyLedger });
  return { delivery, storeConfig, store, channels, legacyDeliver };
}
