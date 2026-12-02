import "server-only";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { brand } from "@/brand/config";
import { createServiceSupabase } from "@/lib/supabase/service";
import { createRateLimiter } from "@/server/assistant/rate-limit";
import { LOGO_BUCKET, LOGO_PATH } from "@/server/logos/url";
import { renderDocumentPdf } from "./pdf";
import { productFooter, type DocumentPayload } from "./payload";

// Reading documents for the PDF and the public pages with the secret key. Callers check access
// first: a signed-in person through their own client (a document they can read), or the public
// pages through the document's random token (public.public_document looks it up by its hash).

const TOKEN = /^[0-9a-f]{64}$/;

/** 60 public requests a minute per address, per server instance. */
const publicLimiter = createRateLimiter(60, 60_000);

/** The visitor's address from the platform's header, hashed for the limiter. */
export async function visitorKey(): Promise<{ key: string; ip: string }> {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  return { key: createHash("sha256").update(`public-doc:${ip}`).digest("hex"), ip };
}

export async function allowPublicRequest(): Promise<boolean> {
  const { key } = await visitorKey();
  return publicLimiter.take(key);
}

/** A sent document by its public token, or null (unknown, a draft, module off, workspace being deleted). */
export async function publicDocument(kind: "invoice" | "estimate", token: string, count: boolean): Promise<DocumentPayload | null> {
  if (!TOKEN.test(token)) return null;
  const { data, error } = await createServiceSupabase().rpc("public_document", { p_kind: kind, p_token: token, p_count: count });
  if (error) {
    console.error("public_document", error.message);
    return null;
  }
  return (data as DocumentPayload | null) ?? null;
}

/** A document for someone who passed their own access check. */
export async function documentPayload(kind: "invoice" | "estimate", id: string): Promise<DocumentPayload | null> {
  const { data, error } = await createServiceSupabase().rpc("document_payload", { p_kind: kind, p_id: id });
  if (error) return null;
  return (data as DocumentPayload | null) ?? null;
}

/** The workspace logo's bytes when it is a PNG or JPEG the app stored, else null. */
export async function logoBytes(path: string | null): Promise<Uint8Array | null> {
  if (!path || !LOGO_PATH.test(path) || !/\.(png|jpg)$/.test(path)) return null;
  try {
    const { data } = await createServiceSupabase().storage.from(LOGO_BUCKET).download(path);
    return data ? new Uint8Array(await data.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export async function pdfFor(d: DocumentPayload): Promise<Uint8Array> {
  return renderDocumentPdf(d, { logo: await logoBytes(d.workspace.logo_path), footer: productFooter(process.env, brand.name) });
}
