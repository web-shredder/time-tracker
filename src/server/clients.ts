"use server";

import { refuseDemo } from "@/server/demo/guard";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refresh, revalidatePath } from "next/cache";
import { fetchSiteIcon } from "./logos/fetch-icon";
import { normalizeDomain } from "./logos/hosts";
import { logoUrl, removeLogo, storeLogo } from "./logos/store";
import { readLogoUpload } from "./logos/upload";
import { cleanName, context, dbMessage, fail, isId, NO_PERMISSION, type Result } from "./act";

export async function createClient(slug: string, name: string): Promise<Result<{ id: string }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const n = cleanName(name, "client name");
  if (!n.ok) return n;
  const { data, error } = await c.ctx.db
    .from("clients")
    .insert({ workspace_id: c.ctx.m.workspaceId, name: n.value })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, id: data.id as string };
}

export async function updateClient(slug: string, id: string, name: string): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a client.");
  const n = cleanName(name, "client name");
  if (!n.ok) return n;
  const { data, error } = await c.ctx.db
    .from("clients")
    .update({ name: n.value })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/**
 * Makes the client inactive, which archives its active projects with the same timestamp, or
 * active again, which restores exactly the projects archived with it. With children, a parent's
 * active child clients (and their projects) go inactive with it, or the children made inactive
 * with it come back. The database function public.set_client_active (0028) checks the role: owner
 * and admin always, a manager only when they manage every project it changes. Returns the number
 * of projects archived or restored and of child clients changed.
 */
export async function setClientActive(
  slug: string,
  id: string,
  active: boolean,
  children = false,
): Promise<Result<{ projects: number; clients: number }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a client.");
  if (typeof active !== "boolean") return fail("Choose active or inactive.");
  const { data, error } = await c.ctx.db.rpc("set_client_active", { p_client: id, p_active: active, p_children: children === true });
  if (error) return fail(dbMessage(error));
  refresh();
  revalidatePath(`/w/${slug}/projects`);
  const counts = (data ?? {}) as { projects?: number; clients?: number };
  return { ok: true, projects: Number(counts.projects ?? 0), clients: Number(counts.clients ?? 0) };
}

type LogoRow = { id: string; logo_path: string | null; logo_source: string | null };

/** The client row read through the person's own client, so row-level security decides. */
async function readClientLogo(db: SupabaseClient, workspaceId: string, id: string): Promise<LogoRow | null> {
  const { data } = await db
    .from("clients")
    .select("id, logo_path, logo_source")
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle<LogoRow>();
  return data ?? null;
}

/**
 * Saves a stored logo object on the client through the person's own client, then deletes the
 * previous object. Deletes the new object when the row could not be saved.
 */
async function saveClientLogo(
  db: SupabaseClient,
  workspaceId: string,
  row: LogoRow,
  path: string,
  source: "fetched" | "uploaded",
): Promise<Result> {
  const { data, error } = await db
    .from("clients")
    .update({ logo_path: path, logo_source: source, logo_updated_at: new Date().toISOString() })
    .eq("workspace_id", workspaceId)
    .eq("id", row.id)
    .select("id");
  if (error || !data?.length) {
    await removeLogo(path);
    return fail(error ? dbMessage(error) : NO_PERMISSION);
  }
  if (row.logo_path && row.logo_path !== path) await removeLogo(row.logo_path);
  return { ok: true };
}

/**
 * Sets the client's website domain ("https://www.Example.com/about" saves as "example.com") and
 * fetches the website's icon as the client's logo. An uploaded logo is kept. A failed fetch
 * still saves the domain and returns logo: false. null or "" clears the domain and a fetched logo.
 */
export async function setClientWebsite(
  slug: string,
  clientId: string,
  domain: string | null,
): Promise<Result<{ domain: string | null; logo: boolean; logoUrl: string | null }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(clientId)) return fail("Choose a client.");
  const { db, m } = c.ctx;

  const clearing = domain === null || (typeof domain === "string" && domain.trim() === "");
  const host = clearing ? null : normalizeDomain(domain);
  if (!clearing && !host) return fail("Enter a website domain, like example.com.");

  const row = await readClientLogo(db, m.workspaceId, clientId);
  if (!row) return fail("That client no longer exists. Reload the page.");

  // Saving the domain through the person's client also confirms they may write this row.
  const { data, error } = await db
    .from("clients")
    .update({ website_domain: host })
    .eq("workspace_id", m.workspaceId)
    .eq("id", clientId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);

  if (host === null) {
    if (row.logo_source === "fetched") {
      const { error: clearError } = await db
        .from("clients")
        .update({ logo_path: null, logo_source: null, logo_updated_at: new Date().toISOString() })
        .eq("workspace_id", m.workspaceId)
        .eq("id", clientId);
      if (clearError) return fail(dbMessage(clearError));
      await removeLogo(row.logo_path);
      refresh();
      return { ok: true, domain: null, logo: false, logoUrl: null };
    }
    refresh();
    return { ok: true, domain: null, logo: row.logo_path !== null, logoUrl: logoUrl(row.logo_path) };
  }

  if (row.logo_source === "uploaded") {
    refresh();
    return { ok: true, domain: host, logo: true, logoUrl: logoUrl(row.logo_path) };
  }

  const icon = await fetchSiteIcon(host);
  if (!icon) {
    refresh();
    return { ok: true, domain: host, logo: row.logo_path !== null, logoUrl: logoUrl(row.logo_path) };
  }
  let path: string;
  try {
    path = await storeLogo(m.workspaceId, icon);
  } catch (e) {
    console.error("Storing a fetched client logo failed", e instanceof Error ? e.message : e);
    refresh();
    return { ok: true, domain: host, logo: row.logo_path !== null, logoUrl: logoUrl(row.logo_path) };
  }
  const saved = await saveClientLogo(db, m.workspaceId, row, path, "fetched");
  if (!saved.ok) return saved;
  refresh();
  return { ok: true, domain: host, logo: true, logoUrl: logoUrl(path) };
}

/** Replaces the client's logo with an uploaded PNG, JPEG or WebP image up to 1 MB (form field "file"). */
export async function uploadClientLogo(
  slug: string,
  clientId: string,
  formData: FormData,
): Promise<Result<{ logoUrl: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(clientId)) return fail("Choose a client.");
  const { db, m } = c.ctx;
  const upload = await readLogoUpload(formData);
  if (!upload.ok) return upload;
  const row = await readClientLogo(db, m.workspaceId, clientId);
  if (!row) return fail("That client no longer exists. Reload the page.");

  let path: string;
  try {
    path = await storeLogo(m.workspaceId, upload.file);
  } catch (e) {
    console.error("Storing an uploaded client logo failed", e instanceof Error ? e.message : e);
    return fail("Could not save the image. Try again.");
  }
  const saved = await saveClientLogo(db, m.workspaceId, row, path, "uploaded");
  if (!saved.ok) return saved;
  refresh();
  return { ok: true, logoUrl: logoUrl(path)! };
}

/** Removes the client's logo, fetched or uploaded. The client then shows its initial. */
export async function removeClientLogo(slug: string, clientId: string): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(clientId)) return fail("Choose a client.");
  const { db, m } = c.ctx;
  const row = await readClientLogo(db, m.workspaceId, clientId);
  if (!row) return fail("That client no longer exists. Reload the page.");
  const { data, error } = await db
    .from("clients")
    .update({ logo_path: null, logo_source: null, logo_updated_at: new Date().toISOString() })
    .eq("workspace_id", m.workspaceId)
    .eq("id", clientId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  await removeLogo(row.logo_path);
  refresh();
  return { ok: true };
}
