/**
 * Cookie/consent state shared by the inline GTM bootstrap (lib/tracking.ts), the banner and the footer link.
 * Everything non-essential is denied until the visitor chooses; the choice is stored in localStorage (first-party,
 * never sent to a server) and re-applied before GTM loads on every page view. Google Consent Mode v2 signals are
 * derived from two categories: analytics and marketing.
 */
export const CONSENT_KEY = "am_consent_v1";
export const CONSENT_VERSION = 1;
/** Ask again after 6 months (the usual regulator guidance), or when CONSENT_VERSION is bumped. */
export const CONSENT_MAX_AGE_MS = 180 * 24 * 3600 * 1000;
export const CONSENT_OPEN_EVENT = "am:consent-open";

export interface ConsentChoice { analytics: boolean; marketing: boolean }
export interface StoredConsent extends ConsentChoice { v: number; ts: number }
export type ConsentSignal = "granted" | "denied";
export type ConsentSignals = Record<"ad_storage" | "ad_user_data" | "ad_personalization" | "personalization_storage" | "analytics_storage", ConsentSignal>;

const sig = (on: boolean): ConsentSignal => (on ? "granted" : "denied");

/** Consent Mode v2 signals for a choice. functionality_storage / security_storage are essential and always granted. */
export function toConsentSignals(c: ConsentChoice): ConsentSignals {
  return {
    analytics_storage: sig(c.analytics),
    ad_storage: sig(c.marketing),
    ad_user_data: sig(c.marketing),
    ad_personalization: sig(c.marketing),
    personalization_storage: sig(c.marketing),
  };
}

export function parseStoredConsent(raw: string | null, now = Date.now()): StoredConsent | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as Partial<StoredConsent> | null;
    if (!c || c.v !== CONSENT_VERSION || typeof c.ts !== "number" || typeof c.analytics !== "boolean" || typeof c.marketing !== "boolean") return null;
    if (now - c.ts > CONSENT_MAX_AGE_MS || c.ts > now + 60_000) return null;
    return { v: CONSENT_VERSION, ts: c.ts, analytics: c.analytics, marketing: c.marketing };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- browser-side store (client only)

declare global {
  interface Window {
    dataLayer?: unknown[];
    clarity?: (...args: unknown[]) => void;
  }
}

let current: StoredConsent | null | undefined; // undefined = not read yet
const listeners = new Set<() => void>();

function readStorage(): StoredConsent | null {
  try { return parseStoredConsent(window.localStorage.getItem(CONSENT_KEY)); } catch { return null; }
}

export function getConsent(): StoredConsent | null {
  if (typeof window === "undefined") return null;
  if (current === undefined) current = readStorage();
  return current;
}

const emit = () => listeners.forEach((l) => l());

export function subscribeConsent(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => { if (e.key === CONSENT_KEY) { current = readStorage(); cb(); } };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(cb); window.removeEventListener("storage", onStorage); };
}

/** "unknown" on the server / before hydration, so the banner never flashes for visitors who already chose. */
export type ConsentStatus = "unknown" | "none" | "set";
export const getConsentStatus = (): ConsentStatus => (getConsent() ? "set" : "none");
export const getServerConsentStatus = (): ConsentStatus => "unknown";

// Must push the `arguments` object (not an array): that is the format GTM's consent commands require.
function gtag(...args: unknown[]) {
  void args;
  // eslint-disable-next-line prefer-rest-params
  (window.dataLayer ??= []).push(arguments);
}

/** Best-effort removal of the analytics cookies we know about, on this host and its parent domain. */
function clearAnalyticsCookies() {
  const host = window.location.hostname;
  const parent = host.split(".").length > 2 ? host.split(".").slice(-2).join(".") : host;
  const names = document.cookie.split(";").map((c) => c.split("=")[0].trim()).filter((n) => /^(_ga(_.+)?|_gid|_gat.*|_clck|_clsk|CLID|ANONCHK|MR|MUID|SM|SRM_.+)$/.test(n));
  for (const n of names) for (const d of [host, `.${host}`, `.${parent}`]) document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=${d}`;
  for (const n of names) document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
}

/** Pushes the choice to Google Consent Mode, the dataLayer (for GTM triggers) and Microsoft Clarity. No personal data. */
export function applyConsent(choice: ConsentChoice, previous: ConsentChoice | null) {
  const signals = toConsentSignals(choice);
  gtag("consent", "update", signals);
  (window.dataLayer ??= []).push({ event: "consent_update", consent_analytics: signals.analytics_storage, consent_marketing: signals.ad_storage });
  // Clarity is loaded through GTM; if its API is present, hand it the same signals (guarded: it may not exist yet).
  if (typeof window.clarity === "function") {
    try {
      window.clarity("consentv2", { ad_storage: signals.ad_storage, analytics_storage: signals.analytics_storage });
      if (!choice.analytics && !choice.marketing) window.clarity("consent", false);
    } catch { /* never let a third-party API break the page */ }
  }
  if (previous && (previous.analytics && !choice.analytics || previous.marketing && !choice.marketing)) clearAnalyticsCookies();
}

export function saveConsent(choice: ConsentChoice): StoredConsent {
  const previous = getConsent();
  const stored: StoredConsent = { v: CONSENT_VERSION, ts: Date.now(), analytics: choice.analytics, marketing: choice.marketing };
  try { window.localStorage.setItem(CONSENT_KEY, JSON.stringify(stored)); } catch { /* storage blocked: choice lasts for this page view only */ }
  current = stored;
  applyConsent(stored, previous);
  emit();
  return stored;
}

/** Opens the preferences dialog (used by the footer "Cookie settings" link). */
export const openConsentPreferences = () => window.dispatchEvent(new Event(CONSENT_OPEN_EVENT));
