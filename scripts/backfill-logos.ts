/**
 * Fetches website icons for the clients of one workspace that have a website domain and no logo.
 *
 *   pnpm backfill-logos <slug>            fetch, store and save each icon
 *   pnpm backfill-logos <slug> --dry-run  list the clients and domains it would fetch
 *
 * Uses the service client, so run it only for a workspace you administer. Reads .env.local.
 */
import { join } from "node:path";

function parseArgs(argv: string[]) {
  let slug: string | null = null;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (!arg.startsWith("-") && slug === null) slug = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!slug || !/^[a-z0-9-]{3,40}$/.test(slug)) throw new Error("Usage: pnpm backfill-logos <slug> [--dry-run]");
  return { slug, dryRun };
}

async function main() {
  const { slug, dryRun } = parseArgs(process.argv.slice(2));
  process.loadEnvFile(join(import.meta.dirname, "..", ".env.local"));

  // Imported after the env file is loaded. Run with --conditions=react-server so the
  // server-only guard resolves to its empty build.
  const { createServiceSupabase } = await import("../src/lib/supabase/service");
  const { fetchSiteIcon } = await import("../src/server/logos/fetch-icon");
  const { removeLogo, storeLogo } = await import("../src/server/logos/store");
  const db = createServiceSupabase();

  const { data: ws, error: wsError } = await db.from("workspaces").select("id, name").eq("slug", slug).maybeSingle();
  if (wsError) throw new Error(`Could not read the workspace: ${wsError.message}`);
  if (!ws) throw new Error(`No workspace with slug "${slug}".`);

  const { data: clients, error } = await db
    .from("clients")
    .select("id, name, website_domain")
    .eq("workspace_id", ws.id)
    .not("website_domain", "is", null)
    .is("logo_path", null)
    .order("name");
  if (error) throw new Error(`Could not read clients: ${error.message}`);

  console.log(`${clients.length} client(s) in ${slug} have a domain and no logo.`);
  let saved = 0;
  for (const c of clients) {
    if (dryRun) {
      console.log(`would fetch  ${c.website_domain}  for ${c.name}`);
      continue;
    }
    const icon = await fetchSiteIcon(c.website_domain as string);
    if (!icon) {
      console.log(`no icon      ${c.website_domain}  for ${c.name}`);
      continue;
    }
    const path = await storeLogo(ws.id as string, icon);
    const { data: updated, error: updateError } = await db
      .from("clients")
      .update({ logo_path: path, logo_source: "fetched", logo_updated_at: new Date().toISOString() })
      .eq("id", c.id)
      .eq("workspace_id", ws.id)
      .is("logo_path", null)
      .select("id");
    if (updateError || !updated?.length) {
      await removeLogo(path);
      console.log(`not saved    ${c.website_domain}  for ${c.name}${updateError ? `: ${updateError.message}` : ""}`);
      continue;
    }
    saved++;
    console.log(`saved        ${c.website_domain}  for ${c.name} (${icon.contentType}, ${icon.bytes.length} bytes)`);
  }
  console.log(dryRun ? "Dry run: nothing changed." : `Saved ${saved} logo(s).`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
