import type { Metadata } from "next";
import { listApiTokens } from "@/server/usage/actions";
import { pageAccess, readFailed } from "../../_manage/access";
import { ApiTokensScreen } from "./ApiTokensScreen";

export const metadata: Metadata = { title: "API tokens" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function ApiTokensPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await pageAccess(slug, "admin");
  const loaded = await listApiTokens(slug);
  if (!loaded.ok) readFailed("API tokens", loaded.error);
  return <ApiTokensScreen slug={slug} tokens={loaded.tokens} />;
}
