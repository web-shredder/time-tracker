/**
 * The Asana logo mark (three dots), beside Asana things: a linked project, a task on an entry,
 * the connection in Settings. Drawn from Asana's mark in its brand color, which Asana's brand
 * guidelines allow for showing an integration. Decorative unless a label is given.
 */
export function AsanaMark({ size = 14, label }: { size?: number; label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      style={{ flex: "none", display: "inline-block", verticalAlign: "middle" }}
    >
      <circle cx="12" cy="6.6" r="4.4" fill="#F06A6A" />
      <circle cx="5.4" cy="16.4" r="4.4" fill="#F06A6A" />
      <circle cx="18.6" cy="16.4" r="4.4" fill="#F06A6A" />
    </svg>
  );
}
