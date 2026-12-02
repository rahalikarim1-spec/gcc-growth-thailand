import { GTM_ID, buildGtmBootstrap } from "@/lib/tracking";

/** Consent Mode defaults + GTM loader as a plain inline script. Render it as the first child of <head>, ahead of the app bundles. */
export function GoogleTagManager({ lang }: { lang: string }) {
  if (!GTM_ID) return null;
  return <script id="gtm-bootstrap" dangerouslySetInnerHTML={{ __html: buildGtmBootstrap(GTM_ID, lang) }} />;
}

/** GTM's <noscript> fallback; render it as the first child of <body>. */
export function GoogleTagManagerNoScript() {
  if (!GTM_ID) return null;
  return (
    <noscript>
      <iframe src={`https://www.googletagmanager.com/ns.html?id=${GTM_ID}`} height="0" width="0" style={{ display: "none", visibility: "hidden" }} title="Google Tag Manager" />
    </noscript>
  );
}
