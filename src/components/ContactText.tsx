/** Visible text of a contact link: the readable value (always left-to-right, also inside RTL pages) with the channel name for screen readers, or just the label. */
export function ContactText({ label, display }: { label: string; display?: string }) {
  if (!display) return <>{label}</>;
  return (
    <>
      <span className="sr-only">{label}: </span>
      <bdi dir="ltr" className="whitespace-nowrap">{display}</bdi>
    </>
  );
}
