"use client";

import { openConsentPreferences } from "@/lib/consent";

/** Footer link that reopens the consent preferences, so consent can be changed or withdrawn at any time. */
export function ConsentSettingsButton({ label }: { label: string }) {
  return (
    <button type="button" onClick={openConsentPreferences} className="text-start underline underline-offset-4 hover:text-white">
      {label}
    </button>
  );
}
