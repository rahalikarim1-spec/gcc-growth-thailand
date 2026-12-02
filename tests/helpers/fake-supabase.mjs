// In-memory stand-in for the Supabase PostgREST subset the app uses (leads table + claim_due_leads RPC).
// It mirrors supabase/migrations/20261202000000_leads.sql: unique submission_id, defaults, RLS-free service access.
import http from "node:http";

export function createFakeSupabase({ serviceKey = "test-service-key" } = {}) {
  const rows = []; const calls = []; let seq = 0;
  const state = { failNext: 0, failStatus: 500, hang: false, now: () => new Date() };
  const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const j = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  async function handle(url, init = {}) {
    const u = new URL(url); const method = (init.method ?? "GET").toUpperCase(); const h = Object.fromEntries(new Headers(init.headers));
    calls.push({ method, path: u.pathname + u.search, headers: h, body: init.body ? JSON.parse(init.body) : null });
    if (state.hang) return new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(init.signal.reason)));
    if (h.apikey !== serviceKey || h.authorization !== `Bearer ${serviceKey}`) return j(401, { message: "bad key" });
    if (state.failNext > 0) { state.failNext--; return j(state.failStatus, { message: "boom" }); }
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.pathname === "/rest/v1/leads" && method === "POST") {
      if (rows.some((r) => r.submission_id === body.submission_id)) return j(201, []);   // ignore-duplicates -> empty representation
      const row = { id: uuid(), created_at: state.now().toISOString(), updated_at: state.now().toISOString(), email_attempts: 0, email_last_error: null, email_provider_id: null, email_accepted_at: null, webhook_attempts: 0, webhook_last_error: null, webhook_accepted_at: null, last_attempt_at: null, next_retry_at: null, ...body };
      rows.push(row); return j(201, [row]);
    }
    if (u.pathname === "/rest/v1/leads" && method === "GET") {
      const sid = u.searchParams.get("submission_id"), ip = u.searchParams.get("ip_hash"), since = u.searchParams.get("created_at");
      let r = rows.slice();
      if (sid) r = r.filter((x) => x.submission_id === sid.replace(/^eq\./, ""));
      if (ip) r = r.filter((x) => x.ip_hash === ip.replace(/^eq\./, ""));
      if (since) r = r.filter((x) => x.created_at >= since.replace(/^gte\./, ""));
      return j(200, r.slice(0, 1), { "content-range": `0-0/${r.length}` });
    }
    if (u.pathname === "/rest/v1/leads" && method === "PATCH") {
      const id = u.searchParams.get("id").replace(/^eq\./, ""); const row = rows.find((x) => x.id === id);
      if (!row) return j(404, {}); Object.assign(row, body, { updated_at: state.now().toISOString() }); return new Response(null, { status: 204 });
    }
    if (u.pathname === "/rest/v1/rpc/claim_due_leads" && method === "POST") {
      const now = state.now().getTime(); const open = (s) => s === "pending" || s === "failed";
      const due = rows.filter((r) => r.next_retry_at && new Date(r.next_retry_at).getTime() <= now && (open(r.email_status) || open(r.webhook_status))).slice(0, body.p_limit);
      for (const r of due) { r.next_retry_at = new Date(now + 5 * 60_000).toISOString(); r.last_attempt_at = new Date(now).toISOString(); }
      return j(200, due.map((r) => ({ ...r })));
    }
    return j(404, { message: "unknown route" });
  }
  return { rows, calls, state, serviceKey, fetch: (url, init) => handle(url, init) };
}

/** Same fake behind a real HTTP port, for end-to-end runs against `next start`. */
export function serveFakeSupabase(port, opts) {
  const fake = createFakeSupabase(opts);
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => {
      if (req.url === "/__state") { res.end(JSON.stringify({ rows: fake.rows, calls: fake.calls.length })); return; }
      if (req.url.startsWith("/__set")) { const q = new URL(req.url, "http://x").searchParams; if (q.has("fail")) fake.state.failNext = +q.get("fail"); if (q.has("failStatus")) fake.state.failStatus = +q.get("failStatus"); if (q.has("reset")) { fake.rows.length = 0; fake.calls.length = 0; } if (q.has("advance")) { const ms = +q.get("advance"); const base = Date.now(); fake.state.now = () => new Date(base + ms); } if (q.has("realtime")) fake.state.now = () => new Date(); res.end("ok"); return; }
      const r = await fake.fetch(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers, body: b || undefined });
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text());
    });
  }).listen(port, "127.0.0.1");
  return { server, fake };
}
