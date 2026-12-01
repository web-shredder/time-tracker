function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name}.`);
  return value;
}

/** Project URL. Read with literal names so Next.js inlines them into browser code. */
export function supabaseUrl(): string {
  return required("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL);
}

/** Publishable key: safe in the browser; row-level security decides what it can read. */
export function supabasePublishableKey(): string {
  return required(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
