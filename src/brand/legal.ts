// The operator of this installation, for the public home, privacy and terms pages. Read from
// server-side environment variables. With none set, the pages name "the operator of this
// installation" and show a note that the operator must set these values and have the text
// reviewed by their own counsel. The repository never carries a real operator's details.
//
//   BRAND_LEGAL_NAME             legal name of the company or person that runs this installation
//   BRAND_POSTAL_ADDRESS         postal address for privacy and legal requests, on one line
//   BRAND_PRIVACY_EMAIL          address for privacy requests and questions about the policy
//   BRAND_POLICY_EFFECTIVE_DATE  date the privacy policy and terms took effect, YYYY-MM-DD
//   BRAND_GOVERNING_LAW          place whose law governs the terms, such as "the State of Wisconsin, United States"
//   BRAND_DATA_LOCATION          country or region where the database is hosted, such as "the United States"
//   BRAND_SOURCE_URL             source repository URL; adds an "Open source" link to the home page
//
// The product name and mark come from src/brand/config.ts.

import { AGENT_MODEL } from "@/server/assistant/models";

export type Operator = {
  legalName: string | null;
  postalAddress: string | null;
  privacyEmail: string | null;
  /** YYYY-MM-DD, or null when unset or not a valid date. */
  effectiveDate: string | null;
  governingLaw: string | null;
  dataLocation: string | null;
  sourceUrl: string | null;
  /** True when the legal name, postal address, privacy email and effective date are all set. */
  configured: boolean;
};

export type OperatorEnv = Partial<
  Record<
    | "BRAND_LEGAL_NAME"
    | "BRAND_POSTAL_ADDRESS"
    | "BRAND_PRIVACY_EMAIL"
    | "BRAND_POLICY_EFFECTIVE_DATE"
    | "BRAND_GOVERNING_LAW"
    | "BRAND_DATA_LOCATION"
    | "BRAND_SOURCE_URL",
    string
  >
>;

function value(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

function isoDate(v: string | undefined): string | null {
  const t = value(v);
  if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t ? null : t;
}

function httpsUrl(v: string | undefined): string | null {
  const t = value(v);
  if (!t) return null;
  try {
    const url = new URL(t);
    return url.protocol === "https:" ? url.toString().replace(/\/$/, "") : null;
  } catch {
    return null;
  }
}

function emailAddress(v: string | undefined): string | null {
  const t = value(v);
  return t && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(t) ? t : null;
}

/** The operator from a set of environment values. Unset, blank or malformed values are null. */
export function operatorFrom(env: OperatorEnv): Operator {
  const op = {
    legalName: value(env.BRAND_LEGAL_NAME),
    postalAddress: value(env.BRAND_POSTAL_ADDRESS),
    privacyEmail: emailAddress(env.BRAND_PRIVACY_EMAIL),
    effectiveDate: isoDate(env.BRAND_POLICY_EFFECTIVE_DATE),
    governingLaw: value(env.BRAND_GOVERNING_LAW),
    dataLocation: value(env.BRAND_DATA_LOCATION),
    sourceUrl: httpsUrl(env.BRAND_SOURCE_URL),
  };
  return {
    ...op,
    configured: Boolean(op.legalName && op.postalAddress && op.privacyEmail && op.effectiveDate),
  };
}

/** This deployment's operator. Server side only: the values are not NEXT_PUBLIC_. */
export function operator(env: Record<string, string | undefined> = process.env): Operator {
  return operatorFrom(env as OperatorEnv);
}

/** "the operator of this installation", or the legal name when set. */
export function operatorName(op: Operator): string {
  return op.legalName ?? "the operator of this installation";
}

/** A YYYY-MM-DD date as "December 1, 2026". */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

const MODEL_PROVIDERS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  mistral: "Mistral AI",
  xai: "xAI",
};

/** The company behind the assistant's model, from its gateway model id ("anthropic/…" is Anthropic). */
export function modelProvider(modelId: string = AGENT_MODEL): string {
  const prefix = modelId.split("/")[0]?.toLowerCase() ?? "";
  return MODEL_PROVIDERS[prefix] ?? "the model's provider";
}

/** The app's public origin for canonical URLs: APP_URL, else the Vercel production domain, else null. */
export function appOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const raw = value(env.APP_URL) ?? (value(env.VERCEL_PROJECT_PRODUCTION_URL) ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL!.trim()}` : null);
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** True when notice email is configured (Resend key and a sender). */
export function emailConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(value(env.RESEND_API_KEY) && (value(env.BRAND_EMAIL_FROM) ?? value(env.NOTICE_FROM)));
}
