import type { Metadata } from "next";
import { listApiTokens, loadApiSettings } from "@/server/usage/actions";
import { pageAccess, readFailed } from "../../_manage/access";
import { ApiTokensScreen } from "./ApiTokensScreen";

export const metadata: Metadata = { title: "API tokens" };

// Reads the session, so the page renders per request.
export const instant = false;

// Every role creates tokens for themselves; a token acts as its creator (docs/api/README.md).
export default async function ApiTokensPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await pageAccess(slug, "member");
  const [loaded, settings] = await Promise.all([listApiTokens(slug), loadApiSettings(slug)]);
  if (!loaded.ok) readFailed("API tokens", loaded.error);
  if (!settings.ok) readFailed("API settings", settings.error);
  return <ApiTokensScreen slug={slug} tokens={loaded.tokens} settings={settings.settings} />;
}
