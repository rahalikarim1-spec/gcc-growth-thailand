"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  CONSENT_OPEN_EVENT, getConsent, getConsentStatus, getServerConsentStatus, saveConsent, subscribeConsent, type ConsentChoice,
} from "@/lib/consent";
import type { Dictionary } from "@/content/types";

type Strings = Dictionary["consent"];

/** Switch built on a native checkbox, so keyboard and screen-reader behaviour come for free. */
function Switch({ id, label, hint, checked, disabled, onChange, state }: { id: string; label: string; hint: string; checked: boolean; disabled?: boolean; onChange?: (v: boolean) => void; state: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-line py-4 first:border-t-0">
      <div>
        <label htmlFor={id} className="font-semibold">{label}</label>
        <p id={`${id}-hint`} className="mt-1 text-sm text-muted">{hint}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span aria-hidden className="text-xs font-medium text-muted">{state}</span>
        <input
          id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={`${id}-hint`}
          onChange={(e) => onChange?.(e.target.checked)}
          className="size-5 shrink-0 accent-[var(--color-signal)] disabled:opacity-60"
        />
      </div>
    </div>
  );
}

export function ConsentBanner({ t }: { t: Strings }) {
  const status = useSyncExternalStore(subscribeConsent, getConsentStatus, getServerConsentStatus);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<ConsentChoice>({ analytics: false, marketing: false });
  const [announce, setAnnounce] = useState("");

  const openPreferences = () => {
    const c = getConsent();
    setDraft({ analytics: c?.analytics ?? false, marketing: c?.marketing ?? false });
    if (!dialogRef.current?.open) dialogRef.current?.showModal();
  };

  useEffect(() => {
    window.addEventListener(CONSENT_OPEN_EVENT, openPreferences);
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, openPreferences);
  });

  const decide = (choice: ConsentChoice) => {
    saveConsent(choice);
    dialogRef.current?.close();
    setAnnounce(t.saved);
    window.setTimeout(() => setAnnounce(""), 4000);
  };

  // Accept and Reject share one style and size on purpose: refusing must be exactly as easy as accepting.
  const choiceBtn = "btn btn-primary-dark";
  // Nothing is rendered on the server (or while hydrating): no consent markup in the page HTML, no flash for returning visitors.
  if (status === "unknown") return null;
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">{announce}</div>

      {status === "none" && (
        <section aria-labelledby="consent-title" className="on-dark fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto border-t border-white/15 bg-ink-900 text-white shadow-lift">
          <div className="container-x grid gap-4 py-5 lg:grid-cols-[1fr_auto] lg:items-center lg:gap-8">
            <div>
              <h2 id="consent-title" className="text-base font-semibold">{t.title}</h2>
              <p className="mt-1 max-w-3xl text-sm text-slate-300">{t.body}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3 lg:min-w-[34rem]">
              <button type="button" className={choiceBtn} onClick={() => decide({ analytics: true, marketing: true })}>{t.accept}</button>
              <button type="button" className={choiceBtn} onClick={() => decide({ analytics: false, marketing: false })}>{t.reject}</button>
              <button type="button" className="btn btn-outline-dark" onClick={openPreferences}>{t.manage}</button>
            </div>
          </div>
        </section>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="consent-prefs-title"
        onClick={(e) => { if (e.target === dialogRef.current) dialogRef.current?.close(); }}
        className="m-auto w-[min(92vw,40rem)] rounded-2xl border border-line bg-white p-0 text-ink-900 shadow-lift backdrop:bg-ink-950/60"
      >
        <div className="max-h-[85dvh] overflow-y-auto p-6 sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <h2 id="consent-prefs-title" className="text-xl font-semibold">{t.preferencesTitle}</h2>
            <button type="button" aria-label={t.close} onClick={() => dialogRef.current?.close()} className="-m-2 rounded-lg p-2 text-2xl leading-none text-muted hover:text-ink-900">×</button>
          </div>
          <p className="mt-2 text-sm text-muted">{t.preferencesIntro}</p>
          <div className="mt-4">
            <Switch id="consent-necessary" label={t.necessary.title} hint={t.necessary.body} checked disabled state={t.alwaysOn} />
            <Switch id="consent-analytics" label={t.analytics.title} hint={t.analytics.body} checked={draft.analytics} onChange={(v) => setDraft((d) => ({ ...d, analytics: v }))} state={draft.analytics ? t.on : t.off} />
            <Switch id="consent-marketing" label={t.marketing.title} hint={t.marketing.body} checked={draft.marketing} onChange={(v) => setDraft((d) => ({ ...d, marketing: v }))} state={draft.marketing ? t.on : t.off} />
          </div>
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            <button type="button" className="btn btn-primary" onClick={() => decide({ analytics: true, marketing: true })}>{t.accept}</button>
            <button type="button" className="btn btn-primary" onClick={() => decide({ analytics: false, marketing: false })}>{t.reject}</button>
            <button type="button" className="btn btn-outline" onClick={() => decide(draft)}>{t.save}</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
