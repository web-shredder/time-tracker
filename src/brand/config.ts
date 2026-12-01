// The product's name, mark, icons and email sender, read from environment variables. With none set
// the app shows "Agency time tracker" with the default mark and icons below, and sends no email.
// The Momentic name and mark are trademarks of Momentic, not licensed under MIT (TRADEMARKS.md).
// A fork that is redistributed or offered as a service sets these variables to its own artwork.
//
//   NEXT_PUBLIC_BRAND_NAME             product name in the top bar, sign-in page and browser tab
//   NEXT_PUBLIC_BRAND_MARK_URL         square mark next to the name (SVG or PNG path or URL)
//   NEXT_PUBLIC_BRAND_ICON_URL         browser tab icon
//   NEXT_PUBLIC_BRAND_APPLE_ICON_URL   home screen icon for iOS (a 180 x 180 PNG)
//   NEXT_PUBLIC_BRAND_SUPPORT_EMAIL    support address; also the reply-to address when BRAND_REPLY_TO is not set
//   NEXT_PUBLIC_BRAND_CREDIT           "off" removes the small maker credit on the sign-in page
//   BRAND_EMAIL_FROM                   sender of notice emails, such as "Agency time tracker <notices@example.com>"
//                                      (a bare address gets the product name as its display name)
//   BRAND_REPLY_TO                     reply-to address of notice emails
//
// NEXT_PUBLIC_ values are read with literal names so Next.js inlines them into browser code.

export type Brand = {
  name: string;
  markUrl: string;
  iconUrl: string;
  appleIconUrl: string;
  supportEmail: string | null;
  /** The small maker credit on the sign-in page, or null when NEXT_PUBLIC_BRAND_CREDIT is "off". */
  credit: { label: string; url: string } | null;
};

export type BrandEnv = {
  NEXT_PUBLIC_BRAND_NAME?: string;
  NEXT_PUBLIC_BRAND_MARK_URL?: string;
  NEXT_PUBLIC_BRAND_ICON_URL?: string;
  NEXT_PUBLIC_BRAND_APPLE_ICON_URL?: string;
  NEXT_PUBLIC_BRAND_SUPPORT_EMAIL?: string;
  NEXT_PUBLIC_BRAND_CREDIT?: string;
};

export const DEFAULT_BRAND: Brand = {
  name: "Agency time tracker",
  markUrl: "/momentic-badge.svg",
  iconUrl: "/momentic-icon.png",
  appleIconUrl: "/momentic-apple-icon.png",
  supportEmail: null,
  credit: { label: "by Momentic", url: "https://momenticmarketing.com" },
};

function value(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** The brand from a set of environment values; unset or blank values fall back to the defaults. */
export function brandFrom(env: BrandEnv): Brand {
  return {
    name: value(env.NEXT_PUBLIC_BRAND_NAME) ?? DEFAULT_BRAND.name,
    markUrl: value(env.NEXT_PUBLIC_BRAND_MARK_URL) ?? DEFAULT_BRAND.markUrl,
    iconUrl: value(env.NEXT_PUBLIC_BRAND_ICON_URL) ?? DEFAULT_BRAND.iconUrl,
    appleIconUrl: value(env.NEXT_PUBLIC_BRAND_APPLE_ICON_URL) ?? DEFAULT_BRAND.appleIconUrl,
    supportEmail: value(env.NEXT_PUBLIC_BRAND_SUPPORT_EMAIL),
    credit: value(env.NEXT_PUBLIC_BRAND_CREDIT)?.toLowerCase() === "off" ? null : DEFAULT_BRAND.credit,
  };
}

/** This deployment's brand. Safe in browser code. */
export const brand: Brand = brandFrom({
  NEXT_PUBLIC_BRAND_NAME: process.env.NEXT_PUBLIC_BRAND_NAME,
  NEXT_PUBLIC_BRAND_MARK_URL: process.env.NEXT_PUBLIC_BRAND_MARK_URL,
  NEXT_PUBLIC_BRAND_ICON_URL: process.env.NEXT_PUBLIC_BRAND_ICON_URL,
  NEXT_PUBLIC_BRAND_APPLE_ICON_URL: process.env.NEXT_PUBLIC_BRAND_APPLE_ICON_URL,
  NEXT_PUBLIC_BRAND_SUPPORT_EMAIL: process.env.NEXT_PUBLIC_BRAND_SUPPORT_EMAIL,
  NEXT_PUBLIC_BRAND_CREDIT: process.env.NEXT_PUBLIC_BRAND_CREDIT,
});

/**
 * The notice email sender and reply-to address, server side. `from` is null when no sender is
 * configured, and then no email is sent. NOTICE_FROM and NOTICE_REPLY_TO are older names for the
 * same settings and are still read.
 */
export function emailSender(env: Record<string, string | undefined> = process.env): { from: string | null; replyTo: string | null } {
  const raw = value(env.BRAND_EMAIL_FROM) ?? value(env.NOTICE_FROM);
  const name = value(env.NEXT_PUBLIC_BRAND_NAME) ?? DEFAULT_BRAND.name;
  return {
    // A bare address such as notices@example.com is sent as "Agency time tracker <notices@example.com>".
    from: raw && !raw.includes("<") ? `${name} <${raw}>` : raw,
    replyTo: value(env.BRAND_REPLY_TO) ?? value(env.NOTICE_REPLY_TO) ?? value(env.NEXT_PUBLIC_BRAND_SUPPORT_EMAIL),
  };
}
