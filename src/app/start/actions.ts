"use server";

import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";

export type CreateWorkspaceState = { error: string | null; name: string; slug: string };

/** Creates a workspace with the signed-in person as owner, then opens its Time screen. */
export async function createWorkspace(
  _previous: CreateWorkspaceState,
  formData: FormData,
): Promise<CreateWorkspaceState> {
  const name = String(formData.get("name") ?? "").trim();
  const slug = String(formData.get("slug") ?? "").trim().toLowerCase();
  if (!name) return { error: "Enter a workspace name.", name, slug };

  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/sign-in?next=/start");

  const { error } = await supabase.rpc("create_workspace", { name, slug });
  if (error) return { error: error.message, name, slug };

  redirect(`/w/${slug}/time`);
}
