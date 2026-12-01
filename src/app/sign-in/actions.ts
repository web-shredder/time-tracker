"use server";

import { redirect } from "next/navigation";
import { afterSignIn } from "@/lib/auth/after-sign-in";
import { passwordSignInAllowed } from "@/lib/auth/password-sign-in";
import { createServerSupabase } from "@/lib/supabase/server";

export type PasswordSignInState = { error: string | null };

/** Development-only password sign-in. Refused unless passwordSignInAllowed() is true. */
export async function signInWithPassword(
  _previous: PasswordSignInState,
  formData: FormData,
): Promise<PasswordSignInState> {
  if (!passwordSignInAllowed()) {
    return { error: "Password sign-in is turned off." };
  }

  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "");
  if (!email || !password) return { error: "Enter an email and a password." };

  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) return { error: "That email and password did not match." };

  const destination = await afterSignIn(supabase, data.user.id, next);
  redirect(destination);
}
