"use client";

import { useId, useRef, useState } from "react";
import { CheckCircle2, AlertCircle } from "lucide-react";
import { validateAudit, type AuditPayload } from "@/lib/audit";
import type { Dictionary } from "@/content/types";
import { pushEvent } from "@/lib/datalayer";
import { ContactText } from "./ContactText";

type Status = "idle" | "sending" | "success" | "error";
type Errors = Partial<Record<keyof AuditPayload, true>>;

const FORM_ID = "audit_request";
const field = "mt-1.5 w-full rounded-lg border border-ink-600/30 bg-white px-3.5 py-3 text-base text-ink-900 placeholder:text-slate-400 focus:border-signal focus:outline-none focus:ring-2 focus:ring-signal/30 aria-[invalid=true]:border-red-600";

export interface FallbackChannel { label: string; href: string; external: boolean; display?: string }

export function AuditForm({ locale, f, channels }: { locale: string; f: Dictionary["form"]; channels: FallbackChannel[] }) {
  const uid = useId();
  const [status, setStatus] = useState<Status>("idle");
  const [errors, setErrors] = useState<Errors>({});
  const statusRef = useRef<HTMLDivElement>(null);
  // One id per form instance: a retry after an error reuses it, so the server can avoid double delivery.
  const submissionId = useRef<string | null>(null);
  const started = useRef(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const data = Object.fromEntries(fd.entries()) as Record<string, string>;
    const payload = { ...data, locale } as unknown as Partial<AuditPayload> & { hp?: string };
    const found = validateAudit(payload);
    setErrors(found);
    if (Object.keys(found).length) {
      pushEvent("form_error", { form_id: FORM_ID, error_type: "validation", error_fields: Object.keys(found).join(",") });
      const first = (["name", "company", "businessType", "contact"] as const).find((k) => found[k]);
      requestAnimationFrame(() => (form.elements.namedItem(first ?? "name") as HTMLElement | null)?.focus());
      return;
    }
    setStatus("sending");
    submissionId.current ??= typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      const res = await fetch("/api/audit/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, submissionId: submissionId.current }) });
      if (res.ok) {
        setStatus("success");
        // generate_lead only once the server confirms the lead is persisted (`stored`); it carries no personal data.
        const body = (await res.json().catch(() => null)) as { stored?: boolean } | null;
        if (body?.stored === true) pushEvent("generate_lead", { form_id: FORM_ID, lead_source: "contact_form" });
      } else {
        setStatus("error");
        pushEvent("form_error", { form_id: FORM_ID, error_type: res.status === 429 ? "rate_limit" : res.status >= 500 ? "server" : "request" });
      }
    } catch {
      setStatus("error");
      pushEvent("form_error", { form_id: FORM_ID, error_type: "network" });
    }
    requestAnimationFrame(() => statusRef.current?.focus());
  }

  if (status === "success") {
    return (
      <div ref={statusRef} tabIndex={-1} role="status" className="rounded-2xl border border-signal/40 bg-white p-8 shadow-card">
        <CheckCircle2 aria-hidden className="size-8 text-signal" />
        <h2 className="mt-4 text-2xl font-semibold">{f.successTitle}</h2>
        <p className="mt-2 text-muted">{f.successBody}</p>
      </div>
    );
  }

  const id = (n: string) => `${uid}-${n}`;
  const err = (n: keyof AuditPayload) => (errors[n] ? { "aria-invalid": true as const, "aria-describedby": id(`${n}-err`) } : {});
  const err_ = (n: keyof AuditPayload, msg: string) =>
    errors[n] ? <p id={id(`${n}-err`)} className="mt-1 text-sm text-red-700">{msg}</p> : null;

  return (
    <form onSubmit={onSubmit} onFocusCapture={() => { if (!started.current) { started.current = true; pushEvent("form_start", { form_id: FORM_ID }); } }} noValidate className="card grid gap-5 p-6 sm:p-8">
      {status === "error" && (
        <div ref={statusRef} tabIndex={-1} role="alert" className="flex gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900">
          <AlertCircle aria-hidden className="mt-0.5 size-5 shrink-0" />
          <div>
            <p className="font-semibold">{f.errorTitle}</p>
            <p className="text-sm">{f.errorBody}</p>
            <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {channels.map((c) => (
                <li key={c.href}>
                  <a className="underline" href={c.href} {...(c.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}><ContactText label={c.label} display={c.display} /></a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={id("name")} className="font-medium">{f.name}</label>
          <input id={id("name")} name="name" autoComplete="name" required className={field} {...err("name")} />
          {err_("name", f.required)}
        </div>
        <div>
          <label htmlFor={id("company")} className="font-medium">{f.company}</label>
          <input id={id("company")} name="company" autoComplete="organization" required className={field} {...err("company")} />
          {err_("company", f.required)}
        </div>
      </div>

      <div>
        <label htmlFor={id("website")} className="font-medium">{f.website} <span className="font-normal text-muted">({f.optional})</span></label>
        <input id={id("website")} name="website" type="url" inputMode="url" autoComplete="url" placeholder="https://" className={`${field} field-ltr`} />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={id("businessType")} className="font-medium">{f.businessType}</label>
          <select id={id("businessType")} name="businessType" defaultValue="" required className={field} {...err("businessType")}>
            <option value="" disabled>{f.select}</option>
            {f.businessTypes.map((o) => <option key={o}>{o}</option>)}
          </select>
          {err_("businessType", f.required)}
        </div>
        <div>
          <label htmlFor={id("targetMarket")} className="font-medium">{f.targetMarket}</label>
          <select id={id("targetMarket")} name="targetMarket" defaultValue="" className={field}>
            <option value="" disabled>{f.select}</option>
            {f.markets.map((o) => <option key={o}>{o}</option>)}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={id("situation")} className="font-medium">{f.situation}</label>
        <select id={id("situation")} name="situation" defaultValue="" className={field}>
          <option value="" disabled>{f.select}</option>
          {f.situations.map((o) => <option key={o}>{o}</option>)}
        </select>
      </div>

      <div>
        <label htmlFor={id("contact")} className="font-medium">{f.contactField}</label>
        <input id={id("contact")} name="contact" autoComplete="email" required placeholder={f.contactHint} className={`${field} field-ltr`} {...err("contact")} />
        {err_("contact", f.invalidContact)}
      </div>

      <div>
        <label htmlFor={id("message")} className="font-medium">{f.message} <span className="font-normal text-muted">({f.optional})</span></label>
        <textarea id={id("message")} name="message" rows={4} className={field} />
      </div>

      {/* Honeypot — hidden from people and assistive tech. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label aria-hidden="true">Leave empty<input name="hp" tabIndex={-1} autoComplete="off" /></label>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <button type="submit" disabled={status === "sending"} className="btn btn-primary disabled:opacity-70">
          {status === "sending" ? f.sending : f.submit}
        </button>
        <p className="text-sm text-muted">{f.privacy}</p>
      </div>
    </form>
  );
}
