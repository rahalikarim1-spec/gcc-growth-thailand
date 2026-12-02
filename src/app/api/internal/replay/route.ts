import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { replayDue } from "@/lib/leads";
import { getLeadRuntime } from "@/lib/lead-runtime";

export const dynamic = "force-dynamic";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Retries due lead notifications. Meant for a scheduled job (Hostinger cron), e.g. every 10 minutes:
 *   curl -fsS -X POST -H "Authorization: Bearer $REPLAY_SECRET" https://arabicmarket.asia/api/internal/replay/
 * Disabled (404) unless REPLAY_SECRET is set. Responds with counts only, never lead data.
 */
export async function POST(req: Request) {
  const secret = process.env.REPLAY_SECRET?.trim();
  if (!secret) return NextResponse.json({ ok: false }, { status: 404 });
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!timingSafeEqual(digest(given), digest(secret))) return NextResponse.json({ ok: false }, { status: 401 });

  const rt = getLeadRuntime();
  if (!rt.store) return NextResponse.json({ ok: false, error: "storage_not_configured" }, { status: 503 });
  const result = await replayDue({ store: rt.store, delivery: rt.delivery, channels: rt.channels });
  if (result.error) console.error("[replay] could not read due leads:", result.error);
  else console.info("[replay]", result);
  return NextResponse.json({ ok: !result.error, ...result }, { status: result.error ? 502 : 200 });
}
