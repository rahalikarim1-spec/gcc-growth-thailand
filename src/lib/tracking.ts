/**
 * Google Tag Manager setup. Everything else (GA4, Microsoft Clarity, ads) is configured inside the GTM container,
 * never in code. The container ID is a public identifier, not a secret.
 *
 *   NEXT_PUBLIC_GTM_ID   overrides the default container; set it to an empty string to switch GTM off.
 *
 * GTM only loads in production builds, so local development and previews never pollute the analytics data.
 */
const DEFAULT_GTM_ID = "GTM-KMR9H88J";
const GTM_FORMAT = /^GTM-[A-Z0-9]{4,12}$/;

const configured = process.env.NEXT_PUBLIC_GTM_ID ?? DEFAULT_GTM_ID;

/** null when GTM is off (empty/invalid ID, or not a production build). The format check also keeps the ID safe to inline. */
export const GTM_ID: string | null = process.env.NODE_ENV === "production" && GTM_FORMAT.test(configured.trim()) ? configured.trim() : null;

/** EEA + UK + Switzerland (ISO 3166-2 region codes): consent is denied there until a consent banner grants it. */
const STRICT_REGIONS = [
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IS", "IE", "IT", "LV", "LI", "LT", "LU",
  "MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH",
];

const denied = { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "denied", personalization_storage: "denied" } as const;
const essential = { functionality_storage: "granted", security_storage: "granted" } as const;

/**
 * Consent Mode v2 defaults, pushed BEFORE the container loads. Advertising signals are denied everywhere; analytics storage
 * is denied in the strict regions and granted elsewhere. There is no consent banner yet, so a future one must call
 * `gtag("consent", "update", {...})` (or its GTM template) to change these.
 */
export const consentDefaults = [
  { ...denied, ...essential, region: STRICT_REGIONS, wait_for_update: 500 },
  { ...denied, ...essential, analytics_storage: "granted", wait_for_update: 500 },
] as const;

/** The inline bootstrap: consent defaults first, then the standard GTM loader (which pushes gtm.start / gtm.js itself). */
export function buildGtmBootstrap(id: string, lang: string): string {
  const language = JSON.stringify(lang.replace(/[^a-z-]/gi, "").slice(0, 8));
  return [
    "window.dataLayer=window.dataLayer||[];",
    "function gtag(){dataLayer.push(arguments);}",
    ...consentDefaults.map((c) => `gtag('consent','default',${JSON.stringify(c)});`),
    `dataLayer.push({page_language:${language}});`,
    `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer',${JSON.stringify(id)});`,
  ].join("");
}
