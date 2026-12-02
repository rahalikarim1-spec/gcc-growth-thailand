/**
 * Google Tag Manager setup. Everything else (GA4, Microsoft Clarity, ads) is configured inside the GTM container,
 * never in code. The container ID is a public identifier, not a secret.
 *
 *   NEXT_PUBLIC_GTM_ID   overrides the default container; set it to an empty string to switch GTM off.
 *
 * GTM only loads in production builds, so local development and previews never pollute the analytics data.
 */
import { CONSENT_KEY, CONSENT_MAX_AGE_MS, CONSENT_VERSION } from "./consent";

const DEFAULT_GTM_ID = "GTM-KMR9H88J";
const GTM_FORMAT = /^GTM-[A-Z0-9]{4,12}$/;

const configured = process.env.NEXT_PUBLIC_GTM_ID ?? DEFAULT_GTM_ID;

/** null when GTM is off (empty/invalid ID, or not a production build). The format check also keeps the ID safe to inline. */
export const GTM_ID: string | null = process.env.NODE_ENV === "production" && GTM_FORMAT.test(configured.trim()) ? configured.trim() : null;

const denied = { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "denied", personalization_storage: "denied" } as const;
const essential = { functionality_storage: "granted", security_storage: "granted" } as const;

/**
 * Consent Mode v2 default: every non-essential signal is denied for every visitor, everywhere, until a valid choice exists.
 * `wait_for_update` gives the stored choice (restored just below) a moment to arrive before tags evaluate consent.
 */
export const consentDefault = { ...denied, ...essential, wait_for_update: 500 } as const;

/** Re-applies the visitor's stored choice synchronously, before the container loads (same logic as parseStoredConsent). */
const restoreStoredConsent =
  `try{var c=JSON.parse(localStorage.getItem(${JSON.stringify(CONSENT_KEY)}));` +
  `if(c&&c.v===${CONSENT_VERSION}&&typeof c.ts==='number'&&typeof c.analytics==='boolean'&&typeof c.marketing==='boolean'&&Date.now()-c.ts<${CONSENT_MAX_AGE_MS}&&c.ts<=Date.now()+60000){` +
  `var g=function(b){return b?'granted':'denied'};` +
  `gtag('consent','update',{analytics_storage:g(c.analytics),ad_storage:g(c.marketing),ad_user_data:g(c.marketing),ad_personalization:g(c.marketing),personalization_storage:g(c.marketing)})}}catch(e){}`;

/** The inline bootstrap: consent defaults first, then the standard GTM loader (which pushes gtm.start / gtm.js itself). */
export function buildGtmBootstrap(id: string, lang: string): string {
  const language = JSON.stringify(lang.replace(/[^a-z-]/gi, "").slice(0, 8));
  return [
    "window.dataLayer=window.dataLayer||[];",
    "function gtag(){dataLayer.push(arguments);}",
    `gtag('consent','default',${JSON.stringify(consentDefault)});`,
    "gtag('set','ads_data_redaction',true);",
    restoreStoredConsent,
    `dataLayer.push({page_language:${language}});`,
    `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer',${JSON.stringify(id)});`,
  ].join("");
}
