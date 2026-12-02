export const siteUrl = (
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "https://arabicmarket.asia")
).replace(/\/+$/, "");

export const person = {
  name: "Wadhah Belhassen",
  mainSite: "https://www.wadhah.digital/",
  linkedin: "https://www.linkedin.com/in/belhassen-wadhah/",
};

export function absoluteUrl(path: string): string {
  return `${siteUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * Contact channels: the single source for the footer, contact page, form error fallback and structured data.
 * These are public business details (not secrets), so approved defaults live here; each can be overridden
 * at build time with the matching env var.
 *      NEXT_PUBLIC_CONTACT_EMAIL     e.g. name@example.com
 *      NEXT_PUBLIC_CONTACT_PHONE     E.164 with +, e.g. +66XXXXXXXXX
 *      NEXT_PUBLIC_CONTACT_WHATSAPP  digits only, international format, e.g. 66XXXXXXXXX
 */
const approvedContact = { email: "wadhah@arabicmarket.asia", phone: "+66614844275", whatsapp: "66614844275" };

const normalizePhone = (v: string | undefined) => {
  const digits = v?.replace(/\D/g, "");
  return digits ? `+${digits}` : undefined;
};

/** Human-readable phone, e.g. +66614844275 -> "+66 61 484 4275" (Thai numbers; other numbers are shown as given). */
export function formatPhone(e164: string): string {
  const m = e164.match(/^\+66(\d{2})(\d{3})(\d{4})$/);
  return m ? `+66 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

export const contactChannels = {
  linkedin: person.linkedin,
  website: person.mainSite,
  email: process.env.NEXT_PUBLIC_CONTACT_EMAIL || approvedContact.email,
  phone: normalizePhone(process.env.NEXT_PUBLIC_CONTACT_PHONE) || approvedContact.phone,
  whatsapp: process.env.NEXT_PUBLIC_CONTACT_WHATSAPP?.replace(/\D/g, "") || approvedContact.whatsapp,
};

/** `display` is the visible value for channels whose address should be readable (email, phone). */
export interface ContactLink { key: "linkedin" | "website" | "email" | "phone" | "whatsapp"; href: string; external: boolean; display?: string }

/** Verified/configured channels as ready-to-render links (external = open in a new tab). */
export function getContactLinks(): ContactLink[] {
  const c = contactChannels;
  const links: ContactLink[] = [];
  if (c.email) links.push({ key: "email", href: `mailto:${c.email}`, external: false, display: c.email });
  if (c.phone) links.push({ key: "phone", href: `tel:${c.phone}`, external: false, display: formatPhone(c.phone) });
  if (c.whatsapp) links.push({ key: "whatsapp", href: `https://wa.me/${c.whatsapp}`, external: true });
  links.push({ key: "linkedin", href: c.linkedin, external: true });
  links.push({ key: "website", href: c.website, external: true });
  return links;
}
