"use client";

import { useEffect } from "react";
import { pushEvent, type TrackingEvent } from "@/lib/datalayer";

const locationOf = (el: Element) => {
  if (el.closest("header")) return "header";
  if (el.closest("footer")) return "footer";
  if (el.closest("form")) return "form_fallback";
  const section = el.closest("section[id], [id]");
  return `main${section?.id ? `:${section.id}` : ""}`.slice(0, 60);
};

/** One delegated listener for contact-link and CTA clicks. Never reads or sends the number, address or link text of contact links. */
export function ClickTracking() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a) return;
      const href = a.getAttribute("href") ?? "";
      const link_location = locationOf(a);
      let event: TrackingEvent | null = null;
      if (href.startsWith("tel:")) event = "click_phone";
      else if (href.startsWith("mailto:")) event = "click_email";
      else if (/^https:\/\/(wa\.me|api\.whatsapp\.com)\//.test(href)) event = "click_whatsapp";
      if (event) return pushEvent(event, { link_location });
      if (a.classList.contains("btn")) {
        let dest = "external";
        try { const u = new URL(href, window.location.origin); if (u.origin === window.location.origin) dest = u.pathname; } catch { /* keep "external" */ }
        pushEvent("cta_click", { cta_text: a.textContent ?? "", cta_location: link_location, cta_destination: dest });
      }
    };
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, []);
  return null;
}
