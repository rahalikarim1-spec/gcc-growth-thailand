"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

declare global {
  interface Window { dataLayer?: Record<string, unknown>[] }
}

// Module-level on purpose: switching language changes the [lang] layout segment, which remounts this component but keeps
// the page (and the GTM container) alive. Per-instance state would swallow that navigation.
let lastPath: string | null = null;

/**
 * The first page view is handled by the GTM container itself. Next.js then navigates without reloading, so every later
 * route change (including switching language) pushes a `virtual_page_view` event for GTM triggers to listen to.
 */
export function GtmRouteEvents() {
  const pathname = usePathname();

  useEffect(() => {
    if (lastPath === null) { lastPath = pathname; return; }
    if (pathname === lastPath) return;
    lastPath = pathname;
    // Wait two frames so document.title already reflects the new page.
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        (window.dataLayer ??= []).push({
          event: "virtual_page_view",
          page_path: window.location.pathname,
          page_location: window.location.href,
          page_title: document.title,
          page_language: document.documentElement.lang,
        });
      });
    });
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); };
  }, [pathname]);

  return null;
}
